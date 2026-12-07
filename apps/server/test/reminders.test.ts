// Reminders of deadlines and tasks: when they fire, who gets them, and that
// each one comes only once. The job is run with a chosen "now" a few days
// ahead, so that everything made during the test lies before it. Local times
// are Berlin time (vitest.config.ts).

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_REMINDERS } from "@study/shared";
import { courseMembers, deadlines, notifications, reminderSettings } from "../src/db/schema.ts";
import { dueReminder, endOfDay, fireTime } from "../src/domain/reminders.ts";
import { world } from "./support.ts";

type World = Awaited<ReturnType<typeof world>>;
let w: World;
beforeAll(async () => {
  w = await world();
});
afterAll(() => w.close());

/** The local date `days` from today. */
const day = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
/** A local moment on such a date. */
const at = (date: string, time: string) => new Date(`${date}T${time}:00`);

const remindersOf = async (userId: string) =>
  (await w.db.select().from(notifications).where(eq(notifications.userId, userId))).filter((n) => n.kind.endsWith("_reminder"));

describe("when a reminder fires", () => {
  it("counts an all-day deadline as ending at 23:59", () => {
    expect(endOfDay("2027-02-15")).toEqual(new Date(2027, 1, 15, 23, 59));
    expect(fireTime({ type: "before", minutes: 120 }, endOfDay("2027-02-15"))).toEqual(new Date(2027, 1, 15, 21, 59));
  });

  it("puts 'N days before at HH:MM' on the local day, also across a change to summer time", () => {
    const exam = new Date(2027, 2, 29, 10, 0); // the Monday after the clocks change
    expect(fireTime({ type: "day", days: 1, time: "18:00" }, exam)).toEqual(new Date(2027, 2, 28, 18, 0));
    expect(fireTime({ type: "day", days: 3, time: "08:00" }, exam)).toEqual(new Date(2027, 2, 26, 8, 0));
  });

  it("sends only the latest due reminder, never after the item and never before `since`", () => {
    const exam = new Date(2027, 1, 15, 7, 0);
    const entries = DEFAULT_REMINDERS.deadlines; // 1 day before at 18:00, on the day at 08:00
    const long_ago = new Date(2027, 0, 1);
    // The 08:00 reminder would come after the exam at 07:00: only the evening before counts.
    expect(dueReminder(entries, exam, long_ago, new Date(2027, 1, 15, 6, 0))?.fires).toEqual(new Date(2027, 1, 14, 18, 0));
    // Once the exam has begun, nothing more.
    expect(dueReminder(entries, exam, long_ago, new Date(2027, 1, 15, 7, 30))).toBeNull();
    // Due before `since` (e.g. the user joined later): not sent late.
    expect(dueReminder(entries, exam, new Date(2027, 1, 14, 19, 0), new Date(2027, 1, 15, 6, 0))).toBeNull();
  });
});

describe("the reminder job", () => {
  it("reminds every member of a subject who has not ticked the deadline off, once", async () => {
    const alex = await w.user("Alex");
    const lena = await w.user("Lena");
    const tom = await w.user("Tom");
    const course = await w.services.courses.create(alex, { title: "Regelungstechnik", semester: "WiSe26-27" });
    await w.services.courses.acceptInvite(lena, (await w.services.courses.createInvite(alex, course.id)).token);
    await w.services.courses.acceptInvite(tom, (await w.services.courses.createInvite(alex, course.id, "viewer")).token);
    const date = day(5);
    const sheet = await w.services.planning.createDeadline(lena, { courseId: course.id, title: "Übungsblatt 3", allDay: true, date });

    expect(await w.services.reminders.run(at(day(4), "17:59"))).toEqual([]);
    const evening = await w.services.reminders.run(at(day(4), "18:00"));
    expect(evening.map((n) => n.userId).sort()).toEqual([alex, lena, tom].sort());
    expect(evening[0]).toMatchObject({ kind: "deadline_reminder", courseId: course.id, data: { deadlineId: sheet.id, title: "Übungsblatt 3", allDay: true } });
    // The next minute brings nothing new.
    expect(await w.services.reminders.run(at(day(4), "18:01"))).toEqual([]);

    await w.services.planning.setDeadlineDone(tom, sheet.id, true);
    const morning = await w.services.reminders.run(at(date, "08:00"));
    expect(morning.map((n) => n.userId).sort()).toEqual([alex, lena].sort());

    // It shows in the bell list, with the subject.
    const [latest] = await w.services.invitations.notifications(alex);
    expect(latest).toMatchObject({ kind: "deadline_reminder", courseTitle: "Regelungstechnik", read: false });
  });

  it("sends one late reminder per deadline, but not to whoever just moved it", async () => {
    const alex = await w.user("Alex");
    const lena = await w.user("Lena");
    const course = await w.services.courses.create(alex, { title: "Mechanik", semester: "WiSe26-27" });
    await w.services.courses.acceptInvite(lena, (await w.services.courses.createInvite(alex, course.id)).token);
    const date = day(6);
    const exam = await w.services.planning.createDeadline(alex, { courseId: course.id, title: "Klausur", allDay: false, startsAt: at(date, "14:00").toISOString() });

    // The server was down the evening before and in the morning: only the latest reminder is sent.
    const late = await w.services.reminders.run(at(date, "09:30"));
    expect(late).toHaveLength(2);
    expect(late.every((n) => n.dedupeKey!.endsWith(":d0@08:00"))).toBe(true);

    // At 10:00 Lena moves the exam to 12:00: its reminders for the new time are already past.
    await w.services.planning.updateDeadline(lena, exam.id, { courseId: course.id, title: "Klausur", allDay: false, startsAt: at(date, "12:00").toISOString() });
    await w.db.update(deadlines).set({ updatedAt: at(date, "10:00") }).where(eq(deadlines.id, exam.id));
    const moved = await w.services.reminders.run(at(date, "10:01"));
    // Alex is told late, about the new time; Lena made the change herself.
    expect(moved.map((n) => n.userId)).toEqual([alex]);
    expect(moved[0]!.data).toMatchObject({ at: at(date, "12:00").toISOString() });
  });

  it("leaves out subjects a member muted, and starts again when switched back on", async () => {
    const alex = await w.user("Alex");
    const course = await w.services.courses.create(alex, { title: "Thermodynamik", semester: "WiSe26-27" });
    const date = day(8);
    await w.services.planning.createDeadline(alex, { courseId: course.id, title: "Testat", allDay: true, date });

    await w.services.reminders.setCourseReminders(alex, course.id, false);
    expect((await w.services.courses.get(alex, course.id)).reminders).toBe(false);
    expect(await w.services.reminders.run(at(day(7), "18:00"))).toEqual([]);

    await w.services.reminders.setCourseReminders(alex, course.id, true);
    expect(await w.services.reminders.run(at(date, "08:00"))).toHaveLength(1);
  });

  it("does not let strangers switch a subject's reminders", async () => {
    const alex = await w.user("Alex");
    const mallory = await w.user("Mallory");
    const course = await w.services.courses.create(alex, { title: "Werkstoffkunde", semester: "WiSe26-27" });
    await expect(w.services.reminders.setCourseReminders(mallory, course.id, false)).rejects.toMatchObject({ code: "unknown_course" });
    const [row] = await w.db.select().from(courseMembers).where(eq(courseMembers.courseId, course.id));
    expect(row!.reminders).toBe(true);
  });

  it("reminds of private deadlines only their owner, and of tasks planned at a time", async () => {
    const sina = await w.user("Sina");
    const date = day(9);
    await w.services.planning.createDeadline(sina, { courseId: null, title: "Bewerbung Praktikum", allDay: true, date });
    const task = await w.services.planning.createTask(sina, { courseId: null, title: "Kapitel 3 lernen", plannedDate: date, startTime: "14:00" });
    await w.services.planning.createTask(sina, { courseId: null, title: "Ohne Uhrzeit", plannedDate: date });

    const made = await w.services.reminders.run(at(date, "13:50"));
    expect(made.map((n) => [n.userId, n.kind, (n.data as { title: string }).title]).sort()).toEqual([
      [sina, "deadline_reminder", "Bewerbung Praktikum"],
      [sina, "task_reminder", "Kapitel 3 lernen"],
    ]);

    // Done or switched off: no more.
    await w.services.planning.updateTask(sina, task.id, { done: true });
    await w.services.reminders.saveSettings(sina, { ...DEFAULT_REMINDERS, deadlinesOn: false });
    expect(await w.services.reminders.run(at(date, "20:00"))).toEqual([]);
  });

  it("does not send late what was due before the settings changed", async () => {
    const jonas = await w.user("Jonas");
    const date = day(10);
    await w.services.planning.createDeadline(jonas, { courseId: null, title: "Abgabe", allDay: true, date });
    await w.services.reminders.run(at(day(1), "12:00")); // gives Jonas his settings
    await w.services.reminders.saveSettings(jonas, { ...DEFAULT_REMINDERS, deadlines: [{ type: "day", days: 7, time: "09:00" }] });
    await w.db.update(reminderSettings).set({ updatedAt: at(day(3), "12:00") }).where(eq(reminderSettings.userId, jonas));
    // "7 days before at 09:00" was due at day 3, 09:00 – before he added it.
    expect(await remindersOf(jonas)).toEqual([]);
    expect(await w.services.reminders.run(at(day(3), "12:01"))).toEqual([]);
  });

  it("checks the settings and removes duplicates", async () => {
    const mira = await w.user("Mira");
    await expect(w.services.reminders.saveSettings(mira, { ...DEFAULT_REMINDERS, tasks: [{ type: "day", days: 1, time: "18:00" }] })).rejects.toThrow();
    await expect(w.services.reminders.saveSettings(mira, { ...DEFAULT_REMINDERS, deadlines: [{ type: "before", minutes: 60 * 24 * 40 }] })).rejects.toThrow();
    const saved = await w.services.reminders.saveSettings(mira, {
      ...DEFAULT_REMINDERS,
      deadlines: [
        { type: "before", minutes: 60 },
        { type: "day", days: 1, time: "18:00" },
        { type: "before", minutes: 60 },
      ],
    });
    expect(saved.deadlines).toEqual([
      { type: "day", days: 1, time: "18:00" },
      { type: "before", minutes: 60 },
    ]);
    expect(await w.services.reminders.settings(mira)).toEqual(saved);
  });

  it("forgets reminders after 30 days", async () => {
    const pia = await w.user("Pia");
    await w.db.insert(notifications).values([
      { userId: pia, kind: "task_reminder", dedupeKey: "old", data: {}, createdAt: new Date(Date.now() - 31 * 24 * 3600_000) },
      { userId: pia, kind: "task_reminder", dedupeKey: "new", data: {} },
    ]);
    expect(await w.services.reminders.prune()).toBeGreaterThanOrEqual(1);
    expect((await remindersOf(pia)).map((n) => n.dedupeKey)).toEqual(["new"]);
  });
});
