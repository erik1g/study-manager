// Push messages on this device: whether the browser can, the service worker,
// and the subscription the server sends to. The permission prompt is only
// ever opened by a tap of the user.
import { api, type PushDevice } from "./api";

/** What this browser can do about push messages. */
export type PushSupport =
  /** Push works here. */
  | "yes"
  /** iPhone or iPad in a browser tab: only after "Add to Home Screen". */
  | "install"
  /** iPhone or iPad with an iOS older than 16.4: no push at all. */
  | "update"
  /** The browser has no push at all (or a private window). */
  | "no";

/** iPhone, iPod or iPad (an iPad says it is a Mac, but has touch). */
export const isAppleMobile = (agent = navigator.userAgent, touchPoints = navigator.maxTouchPoints) =>
  /iPhone|iPad|iPod/.test(agent) || (/Macintosh/.test(agent) && touchPoints > 1);

/** The iOS version as [major, minor], or null when unknown (an iPad reports macOS). */
export function iosVersion(agent = navigator.userAgent): [number, number] | null {
  const match = /OS (\d+)_(\d+)/.exec(agent);
  return match && /iPhone|iPad|iPod/.test(agent) ? [Number(match[1]), Number(match[2])] : null;
}

/** Whether the app runs from the Home Screen instead of a browser tab. */
export const installed = () => window.matchMedia?.("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

/** Which iOS browser this is; Safari and the others put "Share" in different places. */
export const iosBrowser = (agent = navigator.userAgent): "safari" | "other" => (/CriOS|FxiOS|EdgiOS|OPiOS|GSA\//.test(agent) ? "other" : "safari");

/** What a browser with these features can do; split out to be testable. */
export function supportOf(can: boolean, agent: string, touchPoints: number, standalone: boolean): PushSupport {
  if (can) return "yes";
  if (!isAppleMobile(agent, touchPoints)) return "no";
  const version = iosVersion(agent);
  if (version && (version[0] < 16 || (version[0] === 16 && version[1] < 4))) return "update";
  return standalone ? "no" : "install";
}

export function pushSupport(): PushSupport {
  if (typeof window === "undefined") return "no";
  const can = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  return supportOf(can, navigator.userAgent, navigator.maxTouchPoints, installed());
}

/** Whether the user has blocked notifications for this site. */
export const pushBlocked = () => pushSupport() === "yes" && Notification.permission === "denied";

/** A name for the device list, e.g. "Firefox on Windows". */
export function deviceName(agent = navigator.userAgent): string {
  const browser = /Edg\//.test(agent)
    ? "Edge"
    : /OPR\//.test(agent)
      ? "Opera"
      : /SamsungBrowser/.test(agent)
        ? "Samsung Internet"
        : /Firefox|FxiOS/.test(agent)
          ? "Firefox"
          : /Chrome|CriOS/.test(agent)
            ? "Chrome"
            : /Safari/.test(agent)
              ? "Safari"
              : "Browser";
  const system = /iPad/.test(agent)
    ? "iPad"
    : /iPhone|iPod/.test(agent)
      ? "iPhone"
      : /Android/.test(agent)
        ? "Android"
        : /Windows/.test(agent)
          ? "Windows"
          : /Mac OS X|Macintosh/.test(agent)
            ? "macOS"
            : /Linux|CrOS/.test(agent)
              ? "Linux"
              : null;
  return system ? `${browser} · ${system}` : browser;
}

const fromBase64Url = (text: string) => {
  const raw = atob(text.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(text.length / 4) * 4, "="));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

async function registration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration("/");
  return existing ?? navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
}

/** This browser's subscription, if it has one. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  if (pushSupport() !== "yes") return null;
  const reg = await navigator.serviceWorker.getRegistration("/");
  return (await reg?.pushManager.getSubscription()) ?? null;
}

/** Asks for permission (call it from a tap) and tells the server about this device. */
export async function turnOnPush(): Promise<PushDevice> {
  if (pushSupport() !== "yes") throw new Error("push_unsupported");
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error(permission === "denied" ? "push_blocked" : "push_dismissed");
  const reg = await registration();
  await navigator.serviceWorker.ready;
  const { publicKey } = await api.pushKey();
  let subscription = await reg.pushManager.getSubscription();
  // A subscription for another key (the server's keys were renewed) cannot be used.
  const key = subscription?.options.applicationServerKey;
  if (subscription && key && btoa(String.fromCharCode(...new Uint8Array(key))) !== btoa(String.fromCharCode(...fromBase64Url(publicKey)))) {
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromBase64Url(publicKey) });
  const json = subscription.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
  return api.addPushDevice({ endpoint: json.endpoint, keys: json.keys, device: deviceName() });
}

/** Stops push on this device, here and on the server. */
export async function turnOffPush(devices: PushDevice[]): Promise<void> {
  const subscription = await currentSubscription();
  if (!subscription) return;
  const known = devices.find((d) => d.endpoint === subscription.endpoint);
  if (known) await api.removePushDevice(known.id);
  await subscription.unsubscribe();
}

/** Lets the service worker move the app to where a tapped notification leads. */
export function listenToServiceWorker(open: (url: string) => void): () => void {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return () => {};
  const onMessage = (event: MessageEvent) => {
    const data = event.data as { type?: string; url?: string } | null;
    if (data?.type === "open" && typeof data.url === "string" && data.url.startsWith("/")) open(data.url);
  };
  navigator.serviceWorker.addEventListener("message", onMessage);
  return () => navigator.serviceWorker.removeEventListener("message", onMessage);
}
