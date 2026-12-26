import { STATIC_IMAGES } from './media';
import { playOrderChime } from './sound';
import { callRpc } from './supabase';
import { formatMoney, formatOrderItemsSummary, formatOrderTime } from './format';

export type BrowserNotifPermission = NotificationPermission | 'unsupported';

type ExtendedNotificationOptions = NotificationOptions & {
  vibrate?: number[];
  renotify?: boolean;
};

const DEFAULT_VAPID_PUBLIC_KEY = 'BN2F4VJYa11tcYCxgYPZe_qkr0Xb3VOAUGTdjdvHntp2HXtYh6lGVRcAW5iB_DNKdysB3RSun30Go0-b-deg6e0';

function getVapidPublicKey(): string {
  const envKey = (import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined)?.trim();
  return envKey || DEFAULT_VAPID_PUBLIC_KEY;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

let swPromise: Promise<ServiceWorkerRegistration | null> | null = null;

/**
 * Registers the PWA Service Worker under Vite's BASE_URL (`/` locally, `/nectar/` on GitHub Pages).
 */
export function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return Promise.resolve(null);
  }
  if (!swPromise) {
    const swUrl = `${import.meta.env.BASE_URL}sw.js`;
    swPromise = navigator.serviceWorker
      .register(swUrl, { scope: import.meta.env.BASE_URL })
      .then(async (reg) => {
        try {
          await reg.update();
        } catch {
          // ignore offline update errors
        }
        return reg;
      })
      .catch(() => null);
  }
  return swPromise;
}

export function getBrowserNotificationPermission(): BrowserNotifPermission {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
}

export async function requestBrowserNotificationPermission(): Promise<BrowserNotifPermission> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  try {
    const res = await Notification.requestPermission();
    if (res === 'granted') {
      playOrderChime();
    }
    return res;
  } catch {
    return Notification.permission;
  }
}

/**
 * Subscribes the staff browser to W3C Web Push (VAPID) via the Service Worker
 * and saves the subscription JSON into Supabase `push_tokens` via `register_push_token`.
 */
export async function subscribeStaffPush(
  deviceId: string,
): Promise<{ ok: boolean; reason?: string }> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window)) {
    return { ok: false, reason: 'push_unsupported' };
  }
  if (!deviceId) {
    return { ok: false, reason: 'missing_device_id' };
  }
  try {
    const reg = (await registerServiceWorker()) ?? (await navigator.serviceWorker.ready);
    if (!reg || !reg.pushManager) {
      return { ok: false, reason: 'sw_unavailable' };
    }

    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      const appServerKey = urlBase64ToUint8Array(getVapidPublicKey());
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: appServerKey,
      });
    }

    const serialized = JSON.stringify(sub.toJSON());
    await callRpc('register_push_token', {
      p_target_type: 'device',
      p_fcm_token: serialized,
      p_platform: 'web',
      p_device_id: deviceId,
    });

    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Full staff activation flow: requests OS permission, plays test chime,
 * registers Web Push subscription with Supabase so background alerts work even when closed.
 */
export async function enableStaffNotifications(deviceId: string): Promise<{
  permission: BrowserNotifPermission;
  pushSubscribed: boolean;
  pushError?: string;
}> {
  const permission = await requestBrowserNotificationPermission();
  if (permission !== 'granted') {
    return { permission, pushSubscribed: false };
  }
  const res = await subscribeStaffPush(deviceId);
  return {
    permission,
    pushSubscribed: res.ok,
    pushError: res.ok ? undefined : res.reason,
  };
}

/**
 * Silently ensures an already-permitted staff browser has an active Push subscription in Supabase.
 */
export async function syncExistingStaffPush(deviceId: string): Promise<void> {
  if (getBrowserNotificationPermission() !== 'granted') return;
  await subscribeStaffPush(deviceId);
}

export interface StaffOrderNotificationInput {
  title: string;
  body?: string;
  customerName?: string;
  phone?: string | null;
  items?: unknown;
  createdAt?: string | null;
  total?: number | string | null;
  area?: string | null;
  type?: 'delivery' | 'pickup' | string;
  tag?: string;
  hashRoute?: string;
}

function buildRichOrderBody(opts: StaffOrderNotificationInput): string {
  if (opts.body && !opts.items && !opts.customerName) return opts.body;
  const lines: string[] = [];

  const headerParts = [
    opts.customerName ? opts.customerName.trim() : '',
    opts.phone ? opts.phone.trim() : '',
    opts.createdAt ? formatOrderTime(opts.createdAt) : '',
  ].filter(Boolean);
  if (headerParts.length) lines.push(headerParts.join(' • '));

  const itemsText = formatOrderItemsSummary(opts.items, 180);
  if (itemsText) lines.push(itemsText);

  const footerParts: string[] = [];
  if (opts.total !== undefined && opts.total !== null) {
    footerParts.push(`الإجمالي: ${formatMoney(opts.total)}`);
  }
  if (opts.type === 'delivery') {
    footerParts.push(opts.area ? `توصيل: ${opts.area}` : 'توصيل');
  } else if (opts.type === 'pickup') {
    footerParts.push('استلام من المحل');
  }
  if (footerParts.length) lines.push(footerParts.join(' • '));

  return lines.length > 0 ? lines.join('\n') : (opts.body || 'وصل طلب جديد — اضغط للعرض');
}

/**
 * Plays the order chime and dispatches a persistent, vibrating OS notification
 * with full order details (customer, time, items, total).
 * Stays on screen until dismissed (`requireInteraction: true`).
 */
export function notifyStaffOrder(opts: StaffOrderNotificationInput): void {
  playOrderChime();

  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;

  const body = buildRichOrderBody(opts);
  const options: ExtendedNotificationOptions = {
    body,
    icon: STATIC_IMAGES.icon,
    badge: STATIC_IMAGES.icon,
    tag: opts.tag,
    renotify: true,
    requireInteraction: true,
    vibrate: [250, 120, 250, 120, 400],
    dir: 'rtl',
    lang: 'ar',
    data: { url: opts.hashRoute || '#/' },
  };

  const showFallback = () => {
    try {
      const n = new Notification(opts.title, options);
      n.onclick = () => {
        window.focus();
        if (opts.hashRoute) {
          window.location.hash = opts.hashRoute;
        }
        n.close();
      };
    } catch {
      // Ignore environments where window.Notification constructor is disallowed
    }
  };

  if ('serviceWorker' in navigator) {
    void registerServiceWorker().then((reg) => {
      if (reg && 'showNotification' in reg) {
        void reg.showNotification(opts.title, options).catch(showFallback);
      } else {
        showFallback();
      }
    });
  } else {
    showFallback();
  }
}
