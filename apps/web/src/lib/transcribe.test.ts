import { describe, expect, it } from "vitest";
import { t } from "../i18n";
import { sessionOn, sessionTitle } from "./lectures";
import { dayInName, parseSubtitles, titleFromName, toMarkdown, transcriptFromFile } from "./transcribe";

const course = { title: "Regelungstechnik", locale: "de" as const };

describe("uploaded transcripts", () => {
  it("turn subtitles into paragraphs with time stamps and a duration", () => {
    const vtt = "WEBVTT\n\n00:00:01.000 --> 00:00:04.500\nGuten Morgen.\n\n00:01:05.000 --> 00:01:09.000\n<v Prof>Heute: Bode-Diagramme.</v>\n";
    expect(parseSubtitles(vtt)).toEqual([
      { start: 1, end: 4.5, text: "Guten Morgen." },
      { start: 65, end: 69, text: "Heute: Bode-Diagramme." },
    ]);
    const srt = "1\r\n00:00:01,000 --> 00:00:04,000\r\nGuten Morgen.\r\n\r\n2\r\n01:30:00,000 --> 01:30:02,000\r\nBis nächste Woche.\r\n";
    const { markdown, durationSeconds } = transcriptFromFile(srt, "VO · Sitzung 2", course, "2026-10-19", null);
    expect(durationSeconds).toBe(5402);
    expect(markdown).toContain("# VO · Sitzung 2");
    expect(markdown).toContain("Dauer 01:30:02");
    expect(markdown).toContain("**[00:00:01]** Guten Morgen.");
    expect(markdown).toContain("**[01:30:00]** Bis nächste Woche.");
  });

  it("keep Markdown as it is and give plain text the header, without a made-up duration", () => {
    expect(transcriptFromFile("# Eigene Mitschrift\n\nText", "x", course, "2026-10-19", null)).toEqual({ markdown: "# Eigene Mitschrift\n\nText\n", durationSeconds: null });
    const plain = transcriptFromFile("Nur Text.", "VO", course, "2026-10-19", null).markdown;
    expect(plain).toContain("# VO\n\nRegelungstechnik · Mo., 19.10.2026 · Sprache: automatisch erkannt");
    expect(plain).not.toContain("Dauer");
    expect(plain.trim().endsWith("Nur Text.")).toBe(true);
  });

  it("take the day and the title from the file name", () => {
    expect(dayInName("2026-10-19 VO Regelungstechnik.md")).toBe("2026-10-19");
    expect(dayInName("VO 9.11.2026.txt")).toBe("2026-11-09");
    expect(dayInName("vo1.vtt")).toBeNull();
    expect(titleFromName("2026-10-19 - VO Regelungstechnik.md")).toBe("VO Regelungstechnik");
    expect(titleFromName("vo1.vtt")).toBe("vo1");
  });
});

describe("the session of a recording", () => {
  const session = (id: string, start: string, number: number | null, cancelled = false) => ({
    id,
    title: "Regelungstechnik VO, Standardgruppe",
    start,
    end: start,
    location: null,
    notes: null,
    url: null,
    cancelled,
    number,
    total: 14,
  });

  it("is the one held on that day, named with its number", () => {
    const sessions = [session("a", "2026-10-12T08:15:00", 1), session("b", "2026-10-19T08:15:00", 2), session("c", "2026-10-26T08:15:00", null, true)];
    expect(sessionOn(sessions, "2026-10-19")?.id).toBe("b");
    expect(sessionOn(sessions, "2026-10-26")).toBeNull();
    // The series without its group, with the number, in the interface language.
    expect(sessionTitle(sessions[1]!)).toBe(t.lectures.sessionTitle("Regelungstechnik VO", 2));
    expect(sessionTitle(sessions[1]!)).toMatch(/^Regelungstechnik VO · \S+ 2$/);
  });

  it("is not guessed when two sessions share the day", () => {
    expect(sessionOn([session("a", "2026-10-19T08:15:00", 1), session("b", "2026-10-19T14:00:00", 2)], "2026-10-19")).toBeNull();
  });
});

const segments = [{ start: 0, end: 4, text: "Guten Morgen." }];

describe("a transcript's header", () => {
  it("is in the course's language, whatever language was spoken", () => {
    const german = toMarkdown("VO 3", { title: "Regelungstechnik", locale: "de" }, "2026-11-03", "en", 5400, segments);
    expect(german).toContain("Regelungstechnik · Di., 03.11.2026 · Dauer 01:30:00 · Sprache: Englisch");
    expect(german).toContain("*Automatisch transkribiert;");

    const english = toMarkdown("Lecture 3", { title: "Control Engineering", locale: "en" }, "2026-11-03", null, 5400, segments);
    expect(english).toContain("Control Engineering · Tue, 03/11/2026 · Duration 01:30:00 · Language: detected automatically");
    expect(english).toContain("**[00:00:00]** Guten Morgen.");
  });
});
