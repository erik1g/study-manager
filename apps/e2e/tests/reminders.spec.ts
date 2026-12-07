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
