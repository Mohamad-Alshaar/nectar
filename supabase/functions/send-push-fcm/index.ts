// Supabase Edge Function: send-push-fcm (Hardened Phase 11)
// - Strict Bearer Authorization header (`^Bearer\s+(.+)$`) matching CRON_SECRET or SUPABASE_SERVICE_ROLE_KEY
// - Constant-time token comparison
// - Recovers stale rows stuck in 'processing' > 5 minutes
// - Safe JSON.parse & mintFcmAccessToken inside try/catch (only minted when claimed.length > 0)
// - AbortSignal.timeout(8000) on OAuth & FCM HTTP calls
// - Strict target guard (never broadcasts unfiltered push_tokens!)
// - Deactivates push_tokens (active = false) on FCM 404 / UNREGISTERED
//
// Required Supabase Secrets:
//   SUPABASE_URL
//   SUPABASE_SERVICE_ROLE_KEY
//   CRON_SECRET
//   FCM_SERVICE_ACCOUNT_JSON

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const cronSecret = Deno.env.get("CRON_SECRET");
const saJsonRaw = Deno.env.get("FCM_SERVICE_ACCOUNT_JSON");

function timingSafeEqualStr(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const clean = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  const raw = atob(clean);
  const buf = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) buf[i] = raw.charCodeAt(i);
  return buf.buffer;
}

async function mintFcmAccessToken(sa: {
  client_email: string;
  private_key: string;
  token_uri?: string;
}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: sa.client_email,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: sa.token_uri || "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    }),
  );
  const signingInput = `${header}.${payload}`;
  const cryptoKey = await crypto.subtle.importKey(
    "pkcs8",
    pemToArrayBuffer(sa.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign("RSASSA-PKCS1-v1_5", cryptoKey, new TextEncoder().encode(signingInput)),
  );
  const assertion = `${signingInput}.${base64UrlEncode(sig)}`;

  const tokenResp = await fetch(sa.token_uri || "https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!tokenResp.ok) {
    throw new Error(`oauth_token_failed: ${tokenResp.status}`);
  }
  const tokenJson = await tokenResp.json();
  return tokenJson.access_token as string;
}

Deno.serve(async (req) => {
  // 1. Strict Bearer header validation (rejects missing scheme / blank tokens!)
  const authHeader = req.headers.get("authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  const token = match ? match[1].trim() : "";

  const isAuthorized =
    token.length > 0 &&
    ((cronSecret ? timingSafeEqualStr(token, cronSecret) : false) ||
      (serviceRoleKey ? timingSafeEqualStr(token, serviceRoleKey) : false));

  if (!isAuthorized) {
    return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (!saJsonRaw) {
    return new Response(JSON.stringify({ ok: false, error: "Missing FCM_SERVICE_ACCOUNT_JSON secret" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  let sa: {
    project_id: string;
    client_email: string;
    private_key: string;
    token_uri?: string;
  };
  try {
    sa = JSON.parse(saJsonRaw);
    if (!sa.project_id || !sa.client_email || !sa.private_key) {
      throw new Error("incomplete_service_account_json");
    }
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: `invalid_fcm_secret: ${String(err)}` }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey);

  // 2. Recover stale rows stuck in 'processing' for > 5 minutes after a crash
  const staleBefore = new Date(Date.now() - 5 * 60_000).toISOString();
  await supabase
    .from("notifications_queue")
    .update({ status: "pending", claimed_at: null })
    .eq("status", "processing")
    .lt("claimed_at", staleBefore);

  // 3. Fetch pending IDs and atomically claim them ('pending' -> 'processing')
  const { data: candidates, error: fetchErr } = await supabase
    .from("notifications_queue")
    .select("id")
    .eq("status", "pending")
    .order("created_at", { ascending: true })
    .limit(50);

  if (fetchErr) {
    return new Response(JSON.stringify({ ok: false, error: fetchErr.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  const ids = (candidates ?? []).map((r) => r.id);
  if (!ids.length) {
    return new Response(JSON.stringify({ ok: true, processed: 0, results: [] }), {
      headers: { "Content-Type": "application/json" },
    });
  }

  const { data: claimed, error: claimErr } = await supabase
    .from("notifications_queue")
    .update({ status: "processing", claimed_at: new Date().toISOString() })
    .in("id", ids)
    .eq("status", "pending")
    .select("*");

  if (claimErr) {
    return new Response(JSON.stringify({ ok: false, error: claimErr.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (!claimed?.length) {
    return new Response(JSON.stringify({ ok: true, processed: 0, results: [] }), {
      headers: { "Content-Type": "application/json" },
    });
  }

  // 4. Mint OAuth2 token only when work exists; revert claimed rows to pending on failure
  let fcmAccessToken: string;
  try {
    fcmAccessToken = await mintFcmAccessToken(sa);
  } catch (err) {
    await supabase
      .from("notifications_queue")
      .update({ status: "pending", claimed_at: null, error_message: String(err) })
      .in("id", claimed.map((c) => c.id));
    return new Response(JSON.stringify({ ok: false, error: `oauth_error: ${String(err)}` }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  const results = [];
  for (const note of claimed) {
    try {
      let tokensQuery = supabase.from("push_tokens").select("fcm_token").eq("active", true);

      if (note.target_type === "customer" && note.customer_id) {
        tokensQuery = tokensQuery.eq("customer_id", note.customer_id);
      } else if (note.target_type === "device" && note.device_id) {
        tokensQuery = tokensQuery.eq("device_id", note.device_id);
      } else if (note.target_type === "role" && note.target_role) {
        const { data: devs } = await supabase
          .from("devices_roles")
          .select("device_id")
          .eq("role", note.target_role);
        const devIds = (devs ?? []).map((d) => d.device_id);
        if (!devIds.length) {
          await supabase
            .from("notifications_queue")
            .update({ status: "failed", error_message: "no_devices_for_role" })
            .eq("id", note.id);
          continue;
        }
        tokensQuery = tokensQuery.in("device_id", devIds);
      } else {
        // NEVER run an unfiltered push_tokens query when target is missing/deleted!
        await supabase
          .from("notifications_queue")
          .update({ status: "failed", error_message: "invalid_or_missing_target" })
          .eq("id", note.id);
        results.push({ id: note.id, sent: 0, error: "invalid_or_missing_target" });
        continue;
      }

      const { data: tokenRows } = await tokensQuery;
      const tokens = (tokenRows ?? []).map((t) => t.fcm_token);

      if (!tokens.length) {
        await supabase
          .from("notifications_queue")
          .update({ status: "failed", error_message: "no_active_fcm_tokens" })
          .eq("id", note.id);
        results.push({ id: note.id, sent: 0 });
        continue;
      }

      let sentCount = 0;
      let deactivatedCount = 0;
      for (const fcmToken of tokens) {
        const resp = await fetch(
          `https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${fcmAccessToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              message: {
                token: fcmToken,
                notification: { title: note.title, body: note.body },
                data: Object.fromEntries(
                  Object.entries(note.data ?? {}).map(([k, v]) => [k, String(v)]),
                ),
              },
            }),
            signal: AbortSignal.timeout(8000),
          },
        );
        if (resp.ok) {
          sentCount += 1;
        } else {
          const errText = await resp.text().catch(() => "");
          if (resp.status === 404 || errText.includes("UNREGISTERED")) {
            await supabase
              .from("push_tokens")
              .update({ active: false })
              .eq("fcm_token", fcmToken);
            deactivatedCount += 1;
          }
        }
      }

      await supabase
        .from("notifications_queue")
        .update({
          status: sentCount > 0 ? "sent" : "failed",
          sent_at: sentCount > 0 ? new Date().toISOString() : null,
          error_message: sentCount > 0 ? null : `fcm_send_failed (deactivated=${deactivatedCount})`,
        })
        .eq("id", note.id);

      results.push({ id: note.id, sent: sentCount, deactivated: deactivatedCount });
    } catch (err) {
      await supabase
        .from("notifications_queue")
        .update({ status: "failed", error_message: String(err) })
        .eq("id", note.id);
      results.push({ id: note.id, error: String(err) });
    }
  }

  return new Response(JSON.stringify({ ok: true, processed: results.length, results }), {
    headers: { "Content-Type": "application/json" },
  });
});
