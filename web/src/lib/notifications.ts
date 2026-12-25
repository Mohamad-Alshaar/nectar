import { STATIC_IMAGES } from './media';
import { playOrderChime } from './sound';

export type BrowserNotifPermission = NotificationPermission | 'unsupported';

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
 * Plays the order chime and dispatches a native Browser/OS notification when permitted.
 * Works on desktop browsers and falls back to ServiceWorkerRegistration.showNotification on Android PWA.
 */
export function notifyStaffOrder(opts: {
  title: string;
  body: string;
  tag?: string;
  hashRoute?: string;
}): void {
  playOrderChime();

  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;

  const options: NotificationOptions = {
    body: opts.body,
    icon: STATIC_IMAGES.icon,
    badge: STATIC_IMAGES.icon,
    tag: opts.tag,
    dir: 'rtl',
    lang: 'ar',
  };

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
    // Mobile Chrome / PWA requires ServiceWorkerRegistration.showNotification
    if ('serviceWorker' in navigator) {
      void navigator.serviceWorker.getRegistration().then((reg) => {
        if (reg) {
          void reg.showNotification(opts.title, options);
        }
      });
    }
  }
}
