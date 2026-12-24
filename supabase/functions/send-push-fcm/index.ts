// Supabase Edge Function: send-push-fcm
// Reads pending notifications from public.notifications_queue, resolves active
// FCM tokens from public.push_tokens, sends via Firebase Cloud Messaging HTTP v1,
// and updates queue status ('sent' / 'failed').
//
// Required Supabase Secrets (set via Dashboard -> Edge Functions -> Secrets):
//   SUPABASE_URL
//   SUPABASE_SERVICE_ROLE_KEY
//   FCM_PROJECT_ID
//   FCM_ACCESS_TOKEN   (or mint an OAuth2 access token from a Firebase service account JSON)

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const fcmProjectId = Deno.env.get("FCM_PROJECT_ID");
const fcmAccessToken = Deno.env.get("FCM_ACCESS_TOKEN");

Deno.serve(async () => {
  if (!fcmProjectId || !fcmAccessToken) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "Missing FCM_PROJECT_ID or FCM_ACCESS_TOKEN secrets",
      }),
      { status: 500, headers: { "Content-Type": "application/json" } },
    );
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey);

  const { data: pending, error: fetchErr } = await supabase
    .from("notifications_queue")
    .select("*")
    .eq("status", "pending")
    .order("created_at", { ascending: true })
    .limit(50);

  if (fetchErr) {
    return new Response(JSON.stringify({ ok: false, error: fetchErr.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  const results = [];

  for (const note of pending ?? []) {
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
        const ids = (devs ?? []).map((d) => d.device_id);
        if (!ids.length) {
          await supabase
            .from("notifications_queue")
            .update({ status: "failed", error_message: "no_devices_for_role" })
            .eq("id", note.id);
          continue;
        }
        tokensQuery = tokensQuery.in("device_id", ids);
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
      for (const token of tokens) {
        const resp = await fetch(
          `https://fcm.googleapis.com/v1/projects/${fcmProjectId}/messages:send`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${fcmAccessToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              message: {
                token,
                notification: { title: note.title, body: note.body },
                data: Object.fromEntries(
                  Object.entries(note.data ?? {}).map(([k, v]) => [k, String(v)]),
                ),
              },
            }),
          },
        );
        if (resp.ok) sentCount += 1;
      }

      await supabase
        .from("notifications_queue")
        .update({
          status: sentCount > 0 ? "sent" : "failed",
          sent_at: sentCount > 0 ? new Date().toISOString() : null,
          error_message: sentCount > 0 ? null : "fcm_send_failed",
        })
        .eq("id", note.id);

      results.push({ id: note.id, sent: sentCount });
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
