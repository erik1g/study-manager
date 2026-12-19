import { expect, openSubject, signIn, silentWav, test } from "./helpers";

// Whisper itself is not run: the transcription goes "with own key" to a
// service, and the service's answer is simulated.
test("transkribiert eine Vorlesung mit (simuliertem) Dienst", async ({ page }) => {
  // All browsers share the data: each gets its own lecture.
  const title = `Frequenzgang ${test.info().project.name}`;
  await page.addInitScript(() => {
    localStorage.setItem("study.transcription-method", "api");
    localStorage.setItem("study.transcription-provider", "groq");
    localStorage.setItem("study.transcription-key.groq", "test-key");
  });
  await page.route("https://api.groq.com/**", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ text: "Heute geht es um den Frequenzgang.", segments: [{ start: 0, end: 1, text: "Heute geht es um den Frequenzgang." }] }),
    }),
  );
  await signIn(page);
  await openSubject(page, "Regelungstechnik");
  await page.getByRole("navigation", { name: "Bereiche des Fachs" }).getByRole("button", { name: "Vorlesungen" }).click();
  await page.getByRole("button", { name: "Vorlesung transkribieren" }).first().click();
  await page.locator("input[type=file]").setInputFiles({ name: "vorlesung.wav", mimeType: "audio/wav", buffer: silentWav(2) });
  await page.getByLabel("Titel").fill(title);
  await page.getByLabel("Datum").fill("2026-11-02");
  await page.getByRole("button", { name: "Transkribieren", exact: true }).click();
  await expect(page.getByText("Heute geht es um den Frequenzgang.")).toBeVisible({ timeout: 20_000 });

  // The same lecture again: the new transcript is not thrown away, the member decides.
  await page.getByRole("button", { name: "Alle Vorlesungen" }).click();
  await page.getByRole("button", { name: "Vorlesung transkribieren" }).first().click();
  await page.locator("input[type=file]").setInputFiles({ name: "vorlesung.wav", mimeType: "audio/wav", buffer: silentWav(2) });
  await page.getByLabel("Titel").fill(title);
  await page.getByLabel("Datum").fill("2026-11-02");
  await page.getByRole("button", { name: "Transkribieren", exact: true }).click();
  const exists = page.getByRole("status").filter({ hasText: "Für diese Vorlesung gibt es schon ein Transkript" });
  await expect(exists).toBeVisible({ timeout: 20_000 });
  await exists.getByRole("button", { name: "Ersetzen" }).click();
  await expect(page.getByText("Heute geht es um den Frequenzgang.")).toBeVisible();
  await page.getByRole("button", { name: "Alle Vorlesungen" }).click();
  await expect(page.getByText(title, { exact: true })).toHaveCount(1);
});

test("lädt Transkripte hoch, die man schon hat, und ersetzt eines", async ({ page }) => {
  const project = test.info().project.name;
  await signIn(page, "jonas");
  await openSubject(page, "Regelungstechnik");
  await page.getByRole("navigation", { name: "Bereiche des Fachs" }).getByRole("button", { name: "Vorlesungen" }).click();
  await page.getByRole("button", { name: "Transkript hochladen" }).first().click();
  const panel = page.locator("form").filter({ hasText: "Transkripte hochladen" });
  // A folder of two transcripts: subtitles and plain text, the day in the name.
  await panel.locator("input[type=file]").setInputFiles([
    { name: `2026-10-20 Bode ${project}.vtt`, mimeType: "text/vtt", buffer: Buffer.from("WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nDas Bode-Diagramm zeigt Betrag und Phase.\n") },
    { name: `2026-10-27 Nyquist ${project}.txt`, mimeType: "text/plain", buffer: Buffer.from("Heute das Nyquist-Kriterium.") },
  ]);
  const files = panel.getByRole("list", { name: "Transkript-Dateien" });
  await expect(files.getByRole("listitem")).toHaveCount(2);
  await expect(files.getByLabel("Titel").first()).toHaveValue(`Bode ${project}`);
  await expect(files.getByLabel("Datum").first()).toHaveValue("2026-10-20");
  await panel.getByRole("button", { name: "2 Transkripte hochladen" }).click();
  await expect(page.getByText("2 Transkripte hochgeladen.").first()).toBeVisible();
  await expect(page.getByText(`Bode ${project}`, { exact: true })).toBeVisible();

  // The same file again, improved: it is noticed and replaces the old one.
  await page.getByRole("button", { name: "Transkript hochladen" }).first().click();
  await panel.locator("input[type=file]").setInputFiles([
    { name: `2026-10-20 Bode ${project}.vtt`, mimeType: "text/vtt", buffer: Buffer.from("WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nDas Bode-Diagramm, verbessert.\n") },
  ]);
  await expect(panel.getByLabel(`Was mit „Bode ${project}“ passieren soll, das es schon gibt`)).toHaveValue("replace");
  await panel.getByRole("button", { name: "1 Transkript hochladen" }).click();
  await expect(page.getByText("1 Transkript hochgeladen.").first()).toBeVisible();
  await expect(page.getByText(`Bode ${project}`, { exact: true })).toHaveCount(1);
  await page.getByText(`Bode ${project}`, { exact: true }).click();
  await expect(page.getByText("Das Bode-Diagramm, verbessert.")).toBeVisible();
});
