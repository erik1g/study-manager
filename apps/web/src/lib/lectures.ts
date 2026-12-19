// Small helpers for lectures: which session of the timetable a recording
// belongs to, its title, and whether the course has that lecture already.
import { t } from "../i18n";
import type { Recording, Session } from "./api";

/** A session's title for its lecture, e.g. "Regelungstechnik VO · Session 3". */
export function sessionTitle(session: Session): string {
  return t.lectures.sessionTitle(session.title.split(",")[0]!.trim(), session.number);
}

/** The day of a moment, as YYYY-MM-DD in local time. */
export const dayOf = (moment: string | number) => new Date(moment).toLocaleDateString("sv-SE");

/** The held session of the timetable on that day, if there is exactly one. */
export function sessionOn(sessions: Session[], day: string): Session | null {
  const that = sessions.filter((s) => !s.cancelled && dayOf(s.start) === day);
  return that.length === 1 ? that[0]! : null;
}

/** A lecture of the course with this title on this day. */
export const sameLecture = (recordings: Recording[], title: string, date: string) =>
  recordings.find((r) => r.date === date && r.title.trim().toLowerCase() === title.trim().toLowerCase()) ?? null;

export type Draft = { title: string; date: string; language: string | null; durationSeconds: number | null; transcript: string };
