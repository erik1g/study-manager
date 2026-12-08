// Push messages: which push services are accepted, devices, the server's
// keys, and how reminders reach the devices. Nothing goes over the network:
// a fake transport takes the prepared requests.
import { createECDH, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import type { RequestDetails } from "web-push";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_REMINDERS } from "@study/shared";
import { profiles, pushSubscriptions } from "../src/db/schema.ts";
import { checkedTransport, dueWhen, isPushService, pushOf } from "../src/domain/push.ts";
import { LinkNotAllowed } from "../src/text/publicFetch.ts";
import { world } from "./support.ts";

type World = Awaited<ReturnType<typeof world>>;
let w: World;
beforeAll(async () => {
  w = await world();
});
afterAll(() => w.close());

/** Every push host answers with a public address, except where a test says otherwise. */
const publicDns = (async () => [{ address: "142.250.185.106", family: 4 }]) as never;

/** A browser's subscription with real keys, so that the message can be encrypted for it. */
const browser = (endpoint = `https://fcm.googleapis.com/fcm/send/${randomBytes(8).toString("hex")}`) => {
  const ecdh = createECDH("prime256v1");
  return { endpoint, keys: { p256dh: ecdh.generateKeys().toString("base64url"), auth: randomBytes(16).toString("base64url") }, device: "Chrome on Android" };
};

/** A push service that records what it gets and answers with the next status. */
const fakeService = (statuses: number[] = []) => {
  const got: RequestDetails[] = [];
  return { got, transport: async (details: RequestDetails) => (got.push(details), statuses.shift() ?? 201) };
};

const day = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const at = (date: string, time: string) => new Date(`${date}T${time}:00`);

describe("push services", () => {
  it("accepts only the push services of the common browsers", () => {
    for (const endpoint of [
      "https://fcm.googleapis.com/fcm/send/abc",
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://web.push.apple.com/abc",
      "https://wns2-par02p.notify.windows.com/w/?token=abc",
    ]) {
      expect(isPushService(endpoint), endpoint).toBe(true);
    }
    for (const endpoint of [
      "http://fcm.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com:8443/fcm/send/abc",
      "https://user@fcm.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com.example.org/abc",
      "https://evil.example.org/fcm.googleapis.com",
      "https://push.services.mozilla.com.example.org/",
      "https://127.0.0.1/",
      "not a link",
    ]) {
      expect(isPushService(endpoint), endpoint).toBe(false);
    }
  });

  it("does not connect anywhere but a checked public address of a push service", async () => {
    const send = checkedTransport((async () => [{ address: "10.0.0.5", family: 4 }]) as never);
    const details = { method: "POST", headers: {}, body: null };
    await expect(send({ ...details, endpoint: "https://fcm.googleapis.com/fcm/send/x" })).rejects.toBeInstanceOf(LinkNotAllowed);
    await expect(send({ ...details, endpoint: "https://evil.example.org/" })).rejects.toThrow("Not a known push service");
  });
});

describe("devices", () => {
  it("are kept per user and move with the browser to another account", async () => {
    const jonas = await w.user("Jonas");
    const sina = await w.user("Sina");
    const push = pushOf(w.db, { siteUrl: "https://study.example.org", transport: fakeService().transport, resolve: publicDns });
    const phone = browser();
    const added = await push.subscribe(jonas, phone);
    expect(await push.devices(jonas)).toMatchObject([{ id: added.id, device: "Chrome on Android" }]);

    // Sina signs in on the same phone.
    await push.subscribe(sina, phone);
    expect(await push.devices(jonas)).toEqual([]);
    expect(await push.devices(sina)).toHaveLength(1);

    // Only the owner may remove it.
    await expect(push.remove(jonas, added.id)).rejects.toMatchObject({ code: "unknown_device" });
    await push.remove(sina, added.id);
    expect(await push.devices(sina)).toEqual([]);
  });

  it("refuses unknown push services and push hosts that point into the local network", async () => {
    const mira = await w.user("Mira");
    const push = pushOf(w.db, { siteUrl: "https://study.example.org", resolve: (async () => [{ address: "192.168.1.20", family: 4 }]) as never });
    await expect(push.subscribe(mira, browser("https://evil.example.org/push"))).rejects.toMatchObject({ code: "unknown_push_service" });
    await expect(push.subscribe(mira, browser())).rejects.toMatchObject({ code: "unknown_push_service" });
  });
});

describe("the server's push keys", () => {
  it("are made once and stay, until they are rotated; then every device must subscribe again", async () => {
    const pia = await w.user("Pia");
    const first = pushOf(w.db, { siteUrl: "https://study.example.org", resolve: publicDns });
    const key = await first.publicKey();
    expect(key).toMatch(/^[A-Za-z0-9_-]{80,}$/);
    expect(await pushOf(w.db, { siteUrl: "https://study.example.org" }).publicKey()).toBe(key);

    await first.subscribe(pia, browser());
    const { publicKey } = await first.rotateKeys();
    expect(publicKey).not.toBe(key);
    expect(await first.publicKey()).toBe(publicKey);
    expect(await first.devices(pia)).toEqual([]);
  });
});

describe("reminders as push messages", () => {
  it("go to every device of the user, in their language, encrypted and signed", async () => {
    const lena = await w.user("Lena");
    await w.db.update(profiles).set({ locale: "de" }).where(eq(profiles.id, lena));
    const course = await w.services.courses.create(lena, { title: "Regelungstechnik", semester: "WiSe26-27" });
    const date = day(5);
    await w.services.planning.createDeadline(lena, { courseId: course.id, title: "Klausur", allDay: false, startsAt: at(date, "14:00").toISOString() });

    const service = fakeService();
    const push = pushOf(w.db, { siteUrl: "https://study.example.org", transport: service.transport, resolve: publicDns });
    await push.subscribe(lena, browser());
    await push.subscribe(lena, { ...browser("https://updates.push.services.mozilla.com/wpush/v2/lena"), device: "Firefox on Windows" });

    const now = at(date, "08:00");
    const made = await w.services.reminders.run(now);
    expect(await push.deliver(made, now)).toEqual({ sent: 2, failed: 0 });
    expect(service.got.map((d) => new URL(d.endpoint).hostname).sort()).toEqual(["fcm.googleapis.com", "updates.push.services.mozilla.com"]);
    const [request] = service.got;
    expect(request!.method).toBe("POST");
    expect(request!.headers).toMatchObject({ "Content-Encoding": "aes128gcm", Urgency: "high" });
    expect(String(request!.headers.Authorization)).toMatch(/^vapid t=.+, k=.+$/);
    expect(Number(request!.headers.TTL)).toBeLessThanOrEqual(6 * 3600);
    // The text itself is encrypted for the device.
    expect(request!.body!.toString()).not.toContain("Klausur");
    expect((await push.devices(lena)).every((d) => d.lastSuccessAt)).toBe(true);
  });

  it("say what is due, or only that something is due when the user wants no details", async () => {
    const { reminderMessage } = await import("../src/domain/push.ts");
    const now = new Date(2027, 1, 15, 8, 0);
    const reminder = {
      kind: "deadline_reminder" as const,
      courseId: "c1",
      courseTitle: "Regelungstechnik",
      data: { deadlineId: "d1", title: "Klausur", at: new Date(2027, 1, 15, 14, 0).toISOString(), allDay: false },
    };
    expect(reminderMessage("de", reminder, false, now)).toEqual({ title: "„Klausur“ ist heute um 14:00 Uhr fällig", body: "Regelungstechnik", url: "/fach/c1", tag: "deadline:d1" });
    expect(reminderMessage("en", reminder, true, now)).toEqual({ title: "Reminder", body: "A deadline is due today at 14:00.", url: "/fach/c1", tag: "deadline:d1" });
    const task = { kind: "task_reminder" as const, courseId: null, courseTitle: null, data: { taskId: "t1", title: "Kapitel 3", at: new Date(2027, 1, 16, 9, 0).toISOString(), allDay: false } };
    expect(reminderMessage("en", task, false, now)).toMatchObject({ title: "“Kapitel 3” starts tomorrow at 09:00", url: "/planung?datum=2027-02-16" });
    expect(dueWhen("en", new Date(2027, 1, 20, 23, 59), true, now)).toMatch(/^on Sat.*20\/02\/2027$/);
  });

  it("forget devices the push service no longer knows, and count other failures", async () => {
    const tom = await w.user("Tom");
    const service = fakeService([410, 500]);
    const push = pushOf(w.db, { siteUrl: "https://study.example.org", transport: service.transport, resolve: publicDns });
    const gone = await push.subscribe(tom, browser());
    const flaky = await push.subscribe(tom, browser());
    await w.services.reminders.saveSettings(tom, { ...DEFAULT_REMINDERS, genericPush: true });
    await w.services.planning.createTask(tom, { courseId: null, title: "Lernen", plannedDate: day(6), startTime: "10:00" });
    const now = at(day(6), "09:50");
    const made = await w.services.reminders.run(now);
    expect(await push.deliver(made, now)).toEqual({ sent: 0, failed: 2 });
    const left = await w.db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, tom));
    expect(left.map((d) => d.id)).toEqual([flaky.id]);
    expect(left[0]!.failures).toBe(1);
    expect(gone.id).not.toBe(flaky.id);
  });

  it("send a test message to one device of the user only", async () => {
    const jana = await w.user("Jana");
    const other = await w.user("Other");
    const service = fakeService([201, 500]);
    const push = pushOf(w.db, { siteUrl: "https://study.example.org", transport: service.transport, resolve: publicDns });
    const device = await push.subscribe(jana, browser());
    await push.subscribe(jana, browser());
    await expect(push.test(jana, device.id)).resolves.toEqual({ ok: true });
    expect(service.got.map((d) => d.endpoint)).toEqual([device.endpoint]);
    await expect(push.test(other, device.id)).rejects.toMatchObject({ code: "unknown_device" });
    await expect(push.test(jana, device.id)).rejects.toMatchObject({ code: "push_failed" });
  });
});
