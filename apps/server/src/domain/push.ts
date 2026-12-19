// Push messages to the devices of a user (Web Push with VAPID). The browser
// hands over where its push service takes messages for the device (the
// endpoint); the server sends the encrypted message there. Only the push
// services of the common browsers are accepted, every address is checked
// again when connecting, and devices the service no longer knows are removed.
//
// `web-push` builds the encrypted message and the signed header; sending goes
// through the checked connection of `publicFetch`.
import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { request } from "node:https";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Locale } from "@study/shared";
import { generateRequestDetails, generateVAPIDKeys, type RequestDetails } from "web-push";
import type { Db } from "../db/client.ts";
import { courses, instanceSecrets, notifications, profiles, pushSubscriptions, reminderSettings } from "../db/schema.ts";
import { checkedLookup, LinkNotAllowed, publicUrl, type Resolve } from "../text/publicFetch.ts";
import { invalid, notFound } from "./errors.ts";
import type { ReminderData, ReminderKind } from "./reminders.ts";

/** The push services of the common browsers. Anything else is refused. */
const PUSH_HOSTS: (string | RegExp)[] = [
  "fcm.googleapis.com", // Chrome, Edge on Android, Opera, Brave, Samsung Internet, Vivaldi
  /^[a-z0-9-]+\.push\.services\.mozilla\.com$/, // Firefox
  "web.push.apple.com", // Safari, iPhone and iPad
  /^[a-z0-9-]+\.notify\.windows\.com$/, // Edge on Windows
];

/** Devices per user. */
export const MAX_DEVICES = 20;
/** Failed sends in a row after which a device is given up. */
const GIVE_UP_AFTER = 20;
const VAPID = "vapid";

export class PushNotAllowed extends Error {}

/** Whether a push endpoint belongs to one of the accepted push services. */
export function isPushService(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) return false;
  return PUSH_HOSTS.some((host) => (typeof host === "string" ? url.hostname === host : host.test(url.hostname)));
}

export interface DeviceView {
  id: string;
  device: string;
  endpoint: string;
  createdAt: string;
  lastSuccessAt: string | null;
}

/** What the service worker shows. */
export interface PushMessage {
  title: string;
  body: string;
  /** Where a tap leads, inside the app. */
  url: string;
  /** A newer message with the same tag replaces the older one. */
  tag: string;
}

/** Sends one prepared request; returns the push service's status. */
export type PushTransport = (details: RequestDetails) => Promise<number>;

const INTL: Record<Locale, string> = { en: "en-GB", de: "de-DE" };

const TEXTS: Record<
  Locale,
  {
    deadline: (title: string, when: string) => string;
    task: (title: string, when: string) => string;
    reminder: string;
    someDeadline: (when: string) => string;
    someTask: (when: string) => string;
    today: string;
    tomorrow: string;
    on: (date: string) => string;
    at: (day: string, time: string) => string;
    testTitle: string;
    testBody: string;
  }
> = {
  en: {
    deadline: (title, when) => `“${title}” is due ${when}`,
    task: (title, when) => `“${title}” starts ${when}`,
    reminder: "Reminder",
    someDeadline: (when) => `A deadline is due ${when}.`,
    someTask: (when) => `A task starts ${when}.`,
    today: "today",
    tomorrow: "tomorrow",
    on: (date) => `on ${date}`,
    at: (day, time) => `${day} at ${time}`,
    testTitle: "Study Manager",
    testBody: "Notifications on this device work.",
  },
  de: {
    deadline: (title, when) => `„${title}“ ist ${when} fällig`,
    task: (title, when) => `„${title}“ beginnt ${when}`,
    reminder: "Erinnerung",
    someDeadline: (when) => `Eine Deadline ist ${when} fällig.`,
    someTask: (when) => `Eine Aufgabe beginnt ${when}.`,
    today: "heute",
    tomorrow: "morgen",
    on: (date) => `am ${date}`,
    at: (day, time) => `${day} um ${time} Uhr`,
    testTitle: "Study Manager",
    testBody: "Benachrichtigungen auf diesem Gerät funktionieren.",
  },
};

const timeZone = () => process.env.TZ ?? "Europe/Berlin";
const dayOf = (date: Date) => date.toLocaleDateString("sv-SE", { timeZone: timeZone() });

/** When something is due, said from `now`: "today at 14:00", "on Mon, 15/02/2027". */
export function dueWhen(locale: Locale, at: Date, allDay: boolean, now: Date): string {
  const text = TEXTS[locale];
  const day = dayOf(at);
  const days = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${dayOf(now)}T00:00:00Z`)) / 86_400_000);
  const dayWord =
    days === 0
      ? text.today
      : days === 1
        ? text.tomorrow
        : text.on(at.toLocaleDateString(INTL[locale], { timeZone: timeZone(), weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" }));
  if (allDay) return dayWord;
  return text.at(dayWord, at.toLocaleTimeString(INTL[locale], { timeZone: timeZone(), hour: "2-digit", minute: "2-digit" }));
}

/** The push message of a reminder, in the user's language; generic if they want no details. */
export function reminderMessage(
  locale: Locale,
  reminder: { kind: ReminderKind; courseId: string | null; courseTitle: string | null; data: ReminderData },
  generic: boolean,
  now: Date,
): PushMessage {
  const text = TEXTS[locale];
  const at = new Date(reminder.data.at);
  const when = dueWhen(locale, at, reminder.data.allDay, now);
  const isDeadline = reminder.kind === "deadline_reminder";
  const url = reminder.courseId ? `/fach/${reminder.courseId}` : `/planung?datum=${dayOf(at)}`;
  const tag = `${isDeadline ? "deadline" : "task"}:${reminder.data.deadlineId ?? reminder.data.taskId}`;
  if (generic) return { title: text.reminder, body: isDeadline ? text.someDeadline(when) : text.someTask(when), url, tag };
  return {
    title: isDeadline ? text.deadline(reminder.data.title, when) : text.task(reminder.data.title, when),
    body: reminder.courseTitle ?? "",
    url,
    tag,
  };
}

/** Sends over a connection to checked public addresses only, never a pooled one. */
export function checkedTransport(resolve?: Resolve, timeoutMs = 15_000): PushTransport {
  const lookup = checkedLookup(resolve);
  return (details) =>
    new Promise((resolve, reject) => {
      if (!isPushService(details.endpoint)) return reject(new PushNotAllowed("Not a known push service."));
      const outgoing = request(
        details.endpoint,
        { method: details.method, headers: details.headers, lookup, agent: false, signal: AbortSignal.timeout(timeoutMs) },
        (response: IncomingMessage) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        },
      );
      outgoing.on("error", reject);
      outgoing.end(details.body ?? undefined);
    });
}

export function pushOf(db: Db, options: { siteUrl: string; transport?: PushTransport; resolve?: Resolve }) {
  const transport = options.transport ?? checkedTransport(options.resolve);
  let cached: { publicKey: string; privateKey: string } | null = null;

  /** The server's VAPID keys, made on first use and kept in one row, so that they always belong together. */
  const keys = async () => {
    if (cached) return cached;
    const read = () => db.query.instanceSecrets.findFirst({ where: eq(instanceSecrets.name, VAPID) });
    let row = await read();
    if (!row) {
      await db.insert(instanceSecrets).values({ name: VAPID, value: JSON.stringify(generateVAPIDKeys()) }).onConflictDoNothing();
      row = await read();
    }
    cached = JSON.parse(row!.value) as { publicKey: string; privateKey: string };
    return cached;
  };

  /** Sends one message to every device of a user; forgets devices the push service no longer knows. */
  const sendTo = async (userId: string, message: PushMessage, ttlSeconds: number, onlyDevice?: string) => {
    const devices = await db
      .select()
      .from(pushSubscriptions)
      .where(and(eq(pushSubscriptions.userId, userId), onlyDevice ? eq(pushSubscriptions.id, onlyDevice) : undefined));
    if (devices.length === 0) return { sent: 0, failed: 0 };
    const vapid = await keys();
    let sent = 0;
    let failed = 0;
    for (const device of devices) {
      let status = 0;
      try {
        const details = generateRequestDetails({ endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } }, JSON.stringify(message), {
          vapidDetails: { subject: options.siteUrl, ...vapid },
          TTL: Math.max(60, Math.round(ttlSeconds)),
          urgency: "high",
          topic: createHash("sha256").update(message.tag).digest("base64url").slice(0, 32),
        });
        status = await transport(details);
      } catch {
        status = 0;
      }
      if (status >= 200 && status < 300) {
        sent++;
        await db.update(pushSubscriptions).set({ lastSuccessAt: new Date(), failures: 0 }).where(eq(pushSubscriptions.id, device.id));
      } else if (status === 404 || status === 410 || device.failures + 1 >= GIVE_UP_AFTER) {
        // The push service no longer knows the device (or it has failed for too long).
        failed++;
        await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, device.id));
      } else {
        failed++;
        await db.update(pushSubscriptions).set({ failures: sql`${pushSubscriptions.failures} + 1` }).where(eq(pushSubscriptions.id, device.id));
      }
    }
    return { sent, failed };
  };

  return {
    /** The public key browsers need to subscribe. */
    async publicKey() {
      return (await keys()).publicKey;
    },

    async devices(userId: string): Promise<DeviceView[]> {
      const rows = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId)).orderBy(pushSubscriptions.createdAt);
      return rows.map((r) => ({
        id: r.id,
        device: r.device,
        endpoint: r.endpoint,
        createdAt: r.createdAt.toISOString(),
        lastSuccessAt: r.lastSuccessAt?.toISOString() ?? null,
      }));
    },

    /** A browser of the user wants push messages. The same browser under another account moves over. */
    async subscribe(userId: string, input: { endpoint: string; keys: { p256dh: string; auth: string }; device: string }): Promise<DeviceView> {
      if (!isPushService(input.endpoint)) throw invalid("unknown_push_service");
      try {
        await publicUrl(input.endpoint, options.resolve);
      } catch (error) {
        if (error instanceof LinkNotAllowed) throw invalid("unknown_push_service");
        throw error;
      }
      const own = await db.select({ endpoint: pushSubscriptions.endpoint }).from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId));
      if (own.length >= MAX_DEVICES && !own.some((d) => d.endpoint === input.endpoint)) throw invalid("too_many_devices");
      const values = { userId, endpoint: input.endpoint, p256dh: input.keys.p256dh, auth: input.keys.auth, device: input.device.trim().slice(0, 80) || "?" };
      const [row] = await db
        .insert(pushSubscriptions)
        .values(values)
        .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { ...values, failures: 0, createdAt: new Date() } })
        .returning();
      return { id: row!.id, device: row!.device, endpoint: row!.endpoint, createdAt: row!.createdAt.toISOString(), lastSuccessAt: null };
    },

    async remove(userId: string, deviceId: string) {
      const removed = await db
        .delete(pushSubscriptions)
        .where(and(eq(pushSubscriptions.id, deviceId), eq(pushSubscriptions.userId, userId)))
        .returning({ id: pushSubscriptions.id });
      if (removed.length === 0) throw notFound("unknown_device");
    },

    /** A test message to one device of the user. */
    async test(userId: string, deviceId: string) {
      const [device] = await db
        .select({ id: pushSubscriptions.id, locale: profiles.locale })
        .from(pushSubscriptions)
        .innerJoin(profiles, eq(profiles.id, pushSubscriptions.userId))
        .where(and(eq(pushSubscriptions.id, deviceId), eq(pushSubscriptions.userId, userId)));
      if (!device) throw notFound("unknown_device");
      const text = TEXTS[device.locale];
      const result = await sendTo(userId, { title: text.testTitle, body: text.testBody, url: "/einstellungen/erinnerungen", tag: "test" }, 600, deviceId);
      if (result.sent === 0) throw invalid("push_failed");
      return { ok: true };
    },

    /** Sends the reminders the job has just made to the users' devices. */
    async deliver(made: (typeof notifications.$inferSelect)[], now = new Date()) {
      const reminders = made.filter((n) => n.kind === "deadline_reminder" || n.kind === "task_reminder");
      if (reminders.length === 0) return { sent: 0, failed: 0 };
      const userIds = [...new Set(reminders.map((n) => n.userId))];
      const people = await db
        .select({ id: profiles.id, locale: profiles.locale, generic: reminderSettings.genericPush })
        .from(profiles)
        .leftJoin(reminderSettings, eq(reminderSettings.userId, profiles.id))
        .where(inArray(profiles.id, userIds));
      const courseIds = [...new Set(reminders.map((n) => n.courseId).filter((id): id is string => !!id))];
      const titles = new Map(
        courseIds.length ? (await db.select({ id: courses.id, title: courses.title }).from(courses).where(inArray(courses.id, courseIds))).map((c) => [c.id, c.title]) : [],
      );
      let sent = 0;
      let failed = 0;
      for (const reminder of reminders) {
        const person = people.find((p) => p.id === reminder.userId);
        if (!person) continue;
        const data = reminder.data as ReminderData;
        const message = reminderMessage(
          person.locale,
          { kind: reminder.kind as ReminderKind, courseId: reminder.courseId, courseTitle: reminder.courseId ? (titles.get(reminder.courseId) ?? null) : null, data },
          person.generic ?? false,
          now,
        );
        // Worth showing only until the item begins (and at most a day).
        const ttl = Math.min((new Date(data.at).getTime() - now.getTime()) / 1000, 86_400);
        const result = await sendTo(reminder.userId, message, ttl);
        sent += result.sent;
        failed += result.failed;
      }
      return { sent, failed };
    },

    /** New keys: every device must subscribe again. For when the private key may have leaked. */
    async rotateKeys() {
      await db.transaction(async (tx) => {
        await tx.delete(pushSubscriptions);
        await tx.delete(instanceSecrets).where(eq(instanceSecrets.name, VAPID));
        await tx.insert(instanceSecrets).values({ name: VAPID, value: JSON.stringify(generateVAPIDKeys()) });
      });
      cached = null;
      return { publicKey: (await keys()).publicKey };
    },
  };
}
