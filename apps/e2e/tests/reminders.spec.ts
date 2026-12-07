import type { Page } from "@playwright/test";
import { expect, openSubject, signIn, test } from "./helpers";

test.describe("Erinnerungen", () => {
  test("zeigt die Voreinstellung, nimmt eine Erinnerung auf und entfernt sie wieder", async ({ page }) => {
    await signIn(page, "jonas");
    await page.goto("/einstellungen/erinnerungen");
    const deadlines = page.getByRole("region", { name: "Deadlines" });
    await expect(deadlines.getByText("Am Tag davor um 18:00 Uhr")).toBeVisible();
    await expect(deadlines.getByText("Am Tag selbst um 08:00 Uhr")).toBeVisible();
    await expect(page.getByRole("region", { name: "Aufgaben" }).getByText("10 Minuten vorher")).toBeVisible();

    // Two hours before every deadline.
    await deadlines.getByLabel("Wie viel").fill("2");
    await deadlines.getByLabel("Einheit").selectOption({ label: "Stunden" });
    await deadlines.getByRole("button", { name: "Erinnerung hinzufügen" }).click();
    await expect(page.getByText("Erinnerungen gespeichert").first()).toBeVisible();
    await expect(deadlines.getByText("2 Stunden vorher")).toBeVisible();

    // The evening before at 18:00 is there already.
    await deadlines.getByRole("radio", { name: "An einem Tag" }).check({ force: true });
    await deadlines.getByLabel("Tag", { exact: true }).selectOption({ label: "Am Tag davor" });
    await deadlines.getByLabel("Um", { exact: true }).fill("18:00");
    await deadlines.getByRole("button", { name: "Erinnerung hinzufügen" }).click();
    await expect(deadlines.getByText("Diese Erinnerung hast du schon.")).toBeVisible();

    // Back to how it was, also after a reload.
    const saved = page.waitForResponse((r) => r.url().endsWith("/api/me/reminders") && r.request().method() === "PUT" && r.ok());
    await deadlines.getByRole("button", { name: "Erinnerung „2 Stunden vorher“ entfernen" }).click();
    await saved;
    await expect(deadlines.getByText("2 Stunden vorher")).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("region", { name: "Deadlines" }).getByText("Am Tag davor um 18:00 Uhr")).toBeVisible();
    await expect(page.getByRole("region", { name: "Deadlines" }).getByText("2 Stunden vorher")).toHaveCount(0);
  });

  test("schaltet die Erinnerungen eines Fachs nur für sich aus und wieder ein", async ({ page }) => {
    await signIn(page, "sina");
    await openSubject(page, "Regelungstechnik");
    await page.getByRole("navigation", { name: "Bereiche des Fachs" }).getByRole("button", { name: "Mitglieder, Aktivität, Papierkorb und Erinnerungen" }).click();
    await page.getByRole("menuitem", { name: "Erinnerungen ausschalten" }).click();
    await expect(page.getByText("Erinnerungen für „Regelungstechnik“ sind aus.")).toBeVisible();

    await page.goto("/einstellungen/erinnerungen");
    const course = page.getByRole("region", { name: "Fächer" }).getByRole("switch", { name: "Regelungstechnik" });
    await expect(course).not.toBeChecked();
    const switched = page.waitForResponse((r) => /\/api\/courses\/[^/]+\/reminders$/.test(r.url()) && r.ok());
    await course.check({ force: true });
    await switched;
    await expect(course).toBeChecked();
    await page.reload();
    await expect(page.getByRole("region", { name: "Fächer" }).getByRole("switch", { name: "Regelungstechnik" })).toBeChecked();
  });

  test("zeigt Erinnerungen bei den Benachrichtigungen, mit Link zum Fach oder zur Planung", async ({ page }) => {
    await signIn(page, "mira");
    // The job runs on the server's clock, not the browser's: the list is given here.
    await page.route(/\/api\/notifications$/, (route) =>
      route.fulfill({
        json: [
          {
            id: "00000000-0000-4000-8000-000000000001",
            kind: "deadline_reminder",
            courseId: "00000000-0000-4000-8000-0000000000aa",
            courseTitle: "Regelungstechnik",
            actorId: null,
            actorName: null,
            data: { deadlineId: "00000000-0000-4000-8000-0000000000bb", title: "Klausur", at: "2026-11-03T14:00:00+01:00", allDay: false },
            createdAt: "2026-11-03T08:00:00+01:00",
            read: true,
          },
          {
            id: "00000000-0000-4000-8000-000000000002",
            kind: "task_reminder",
            courseId: null,
            courseTitle: null,
            actorId: null,
            actorName: null,
            data: { taskId: "00000000-0000-4000-8000-0000000000cc", title: "Kapitel 3 lernen", at: "2026-11-04T09:00:00+01:00", allDay: false },
            createdAt: "2026-11-03T09:50:00+01:00",
            read: true,
          },
        ],
      }),
    );
    await page.goto("/benachrichtigungen");
    await expect(page.getByText("„Klausur“ ist heute um 14:00 Uhr fällig")).toBeVisible();
    await expect(page.getByText("„Kapitel 3 lernen“ beginnt morgen um 09:00 Uhr")).toBeVisible();
    await expect(page.getByRole("link", { name: "Zum Fach" })).toHaveAttribute("href", "/fach/00000000-0000-4000-8000-0000000000aa");
    await page.getByRole("link", { name: "Zur Planung" }).click();
    await expect(page).toHaveURL("/planung?datum=2026-11-04");
  });
});

test.describe("Benachrichtigungen auf dem Gerät", () => {
  /** Whether this browser has Web Push at all. */
  const canPush = (page: Page) => page.evaluate(() => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window);

  test("bietet sie einmal an; „Nicht jetzt“ bleibt auf diesem Gerät", async ({ page }) => {
    await signIn(page, "mira");
    test.skip(!(await canPush(page)), "Dieser Browser hat kein Web Push");
    test.skip(await page.evaluate(() => Notification.permission !== "default"), "Der Browser hat schon entschieden");
    const hint = page.getByRole("status").filter({ hasText: "Auf diesem Gerät erinnert werden" });
    await expect(hint).toBeVisible();
    await hint.getByRole("button", { name: "Nicht jetzt" }).click();
    await expect(hint).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByText("Auf diesem Gerät erinnert werden")).toHaveCount(0);
  });

  test("schaltet sie auf diesem Gerät ein, listet das Gerät und schaltet sie wieder aus", async ({ page, context, browserName }) => {
    test.skip(browserName !== "chromium", "Erlaubnis und Push-Dienst lassen sich nur in Chromium nachstellen");
    await context.grantPermissions(["notifications"]);
    // Headless Chromium answers "denied" whatever was granted, and the browser's push
    // service is not reachable from the test: the permission and subscribing are replaced, nothing else.
    await page.addInitScript(() => {
      Object.defineProperty(Notification, "permission", { get: () => "granted" });
      Notification.requestPermission = async () => "granted";
      let current: PushSubscription | null = null;
      PushManager.prototype.subscribe = async function (options?: PushSubscriptionOptionsInit) {
        current = {
          endpoint: "https://fcm.googleapis.com/fcm/send/e2e",
          options: { applicationServerKey: options?.applicationServerKey ?? null, userVisibleOnly: true },
          toJSON: () => ({ endpoint: "https://fcm.googleapis.com/fcm/send/e2e", keys: { p256dh: "e2e-key", auth: "e2e-auth" } }),
          unsubscribe: async () => ((current = null), true),
        } as unknown as PushSubscription;
        return current;
      };
      PushManager.prototype.getSubscription = async () => current;
    });
    // The server would check the push service's address on the network; the device list is kept here.
    let devices: { id: string; device: string; endpoint: string; createdAt: string; lastSuccessAt: string | null }[] = [];
    await page.route(/\/api\/push\/devices(\/[^/]+)?$/, async (route) => {
      const request = route.request();
      if (request.method() === "POST") {
        const body = request.postDataJSON() as { endpoint: string; device: string };
        const device = { id: "00000000-0000-4000-8000-0000000000d1", device: body.device, endpoint: body.endpoint, createdAt: "2026-11-03T09:00:00Z", lastSuccessAt: null };
        devices = [device];
        return route.fulfill({ json: device });
      }
      if (request.method() === "DELETE") {
        devices = [];
        return route.fulfill({ json: { ok: true } });
      }
      return route.fulfill({ json: devices });
    });

    await signIn(page, "jonas");
    await page.goto("/einstellungen/erinnerungen");
    const card = page.getByRole("region", { name: "Benachrichtigungen auf diesem Gerät" });
    await expect(card.getByText("Noch kein Gerät bekommt Benachrichtigungen.")).toBeVisible();
    const keyAsked = page.waitForResponse((r) => r.url().endsWith("/api/push/key") && r.ok());
    await card.getByRole("switch", { name: "Benachrichtigungen auf diesem Gerät" }).check({ force: true });
    await keyAsked;
    await expect(page.getByText("Benachrichtigungen sind auf diesem Gerät an.")).toBeVisible();
    await expect(card.getByRole("switch", { name: "Benachrichtigungen auf diesem Gerät" })).toBeChecked();
    const list = card.getByRole("list", { name: "Deine Geräte" });
    await expect(list.getByText(/^Chrome · /)).toBeVisible();
    await expect(list.getByText("Dieses Gerät")).toBeVisible();
    // The service worker is the app's own and in charge of the whole app.
    expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistration("/"))?.active?.scriptURL)).toMatch(/\/sw\.js$/);

    await card.getByRole("switch", { name: "Benachrichtigungen auf diesem Gerät" }).uncheck({ force: true });
    await expect(page.getByText("Benachrichtigungen sind auf diesem Gerät aus.")).toBeVisible();
    await expect(card.getByText("Noch kein Gerät bekommt Benachrichtigungen.")).toBeVisible();
  });

  test("erklärt, wenn dieser Browser keine Benachrichtigungen kann", async ({ page }) => {
    await signIn(page, "sina");
    test.skip(await canPush(page), "Dieser Browser hat Web Push");
    await page.goto("/einstellungen/erinnerungen");
    const card = page.getByRole("region", { name: "Benachrichtigungen auf diesem Gerät" });
    await expect(card.getByText(/Home-Bildschirm hinzufügen|kann keine Benachrichtigungen zeigen|brauchen iOS 16.4/)).toBeVisible();
    await expect(card.getByRole("switch", { name: "Benachrichtigungen auf diesem Gerät" })).toHaveCount(0);
  });

  test.describe("auf dem iPhone im Browser-Tab", () => {
    test.use({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1" });

    test("erklärt den Weg über den Home-Bildschirm, auf der Startseite und in den Einstellungen", async ({ page }) => {
      // Safari in a tab has no push.
      await page.addInitScript(() => {
        delete (window as { PushManager?: unknown }).PushManager;
      });
      await signIn(page, "sina");
      const guide = page.getByRole("status").filter({ hasText: "Study Manager zum Home-Bildschirm hinzufügen" });
      await expect(guide).toBeVisible();
      await expect(guide.getByRole("listitem")).toHaveText([/In neueren Safari-Versionen/, /Zum Home-Bildschirm/, /Einstellungen → Erinnerungen/]);

      await page.goto("/einstellungen/erinnerungen");
      const card = page.getByRole("region", { name: "Benachrichtigungen auf diesem Gerät" });
      await expect(card.getByText("Study Manager zum Home-Bildschirm hinzufügen")).toBeVisible();
      await expect(card.getByRole("switch", { name: "Benachrichtigungen auf diesem Gerät" })).toHaveCount(0);

      // "Not now" on the start page is remembered.
      await page.goto("/");
      await page.getByRole("status").filter({ hasText: "Study Manager zum Home-Bildschirm hinzufügen" }).getByRole("button", { name: "Nicht jetzt" }).click();
      await page.reload();
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.getByText("Study Manager zum Home-Bildschirm hinzufügen")).toHaveCount(0);
    });
  });

  test("bringt Symbole mit, die iOS und Android für den Home-Bildschirm nehmen", async ({ request }) => {
    const manifest = (await (await request.get("/manifest.webmanifest")).json()) as { icons: { src: string; purpose: string }[] };
    expect(manifest.icons.map((i) => `${i.src} ${i.purpose}`)).toEqual(expect.arrayContaining(["/icon-192.png any", "/icon-512.png any", "/icon-maskable-512.png maskable"]));
    for (const path of ["/apple-touch-icon.png", "/icon-192.png", "/icon-512.png", "/icon-maskable-512.png"]) {
      const response = await request.get(path);
      expect(response.status(), path).toBe(200);
      expect(response.headers()["content-type"], path).toBe("image/png");
    }
  });

  test("blendet Details aus und wieder ein", async ({ page }) => {
    await signIn(page, "mira");
    await page.goto("/einstellungen/erinnerungen");
    const saved = () => page.waitForResponse((r) => r.url().endsWith("/api/me/reminders") && r.request().method() === "PUT" && r.ok());
    let done = saved();
    await page.getByRole("switch", { name: "Details in Benachrichtigungen ausblenden" }).check({ force: true });
    await done;
    await page.reload();
    await expect(page.getByRole("switch", { name: "Details in Benachrichtigungen ausblenden" })).toBeChecked();
    done = saved();
    await page.getByRole("switch", { name: "Details in Benachrichtigungen ausblenden" }).uncheck({ force: true });
    await done;
  });
});
