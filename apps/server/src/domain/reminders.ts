// Reminders of deadlines and planned tasks. Each user says when they want to
// be reminded; a job asks every minute what is due and writes it into the
// user's notifications, once per reminder.
//
// Times are local times of the instance (`TZ`): an all-day deadline ends at
// 23:59 of its date, "1 day before at 18:00" is 18:00 on the day before.
// A reminder that was missed (server down, deadline added or moved late) is
// sent late while the item is still ahead, but only the latest one per item,
// and never if it was due before the user could have wanted it: before they
// joined the subject, changed their settings, or made the change themselves.
import { and, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, or } from "drizzle-orm";
import {
  DEFAULT_REMINDERS,
  REMINDER_MAX_DAYS,
  reminderKey,
  reminderSettingsSchema,
  type ReminderEntry,
  type ReminderSettings,
} from "@study/shared";
import type { Db } from "../db/client.ts";
import { courseMembers, courses, deadlineDone, deadlines, notifications, profiles, reminderSettings, tasks } from "../db/schema.ts";
import { requireRole } from "./access.ts";

export type ReminderKind = "deadline_reminder" | "task_reminder";
export const REMINDER_KINDS: ReminderKind[] = ["deadline_reminder", "task_reminder"];

/** What a reminder in the notifications carries. */
export interface ReminderData {
  deadlineId?: string;
  taskId?: string;
  title: string;
  /** When the item is due (an all-day deadline: 23:59 local time). */
  at: string;
  allDay: boolean;
}

/** Days sent reminders are kept; longer than the furthest reminder, so none is sent twice. */
export const KEEP_REMINDER_DAYS = 30;

const MINUTE = 60_000;

const localDate = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

/** The moment an all-day deadline ends: 23:59 local time of its date. */
export function endOfDay(date: string): Date {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d, 23, 59);
}

/** When one reminder fires for an item due `at`. */
export function fireTime(entry: ReminderEntry, at: Date): Date {
  if (entry.type === "before") return new Date(at.getTime() - entry.minutes * MINUTE);
  const [hours, minutes] = entry.time.split(":").map(Number) as [number, number];
  return new Date(at.getFullYear(), at.getMonth(), at.getDate() - entry.days, hours, minutes);
}

/**
 * The reminder to send now for an item due `at`, if any: the latest one that
 * is due, not after the item, and not due before `since`.
 */
export function dueReminder(entries: ReminderEntry[], at: Date, since: Date, now: Date): { entry: ReminderEntry; fires: Date } | null {
  if (at <= now) return null;
  let best: { entry: ReminderEntry; fires: Date } | null = null;
  for (const entry of entries) {
    const fires = fireTime(entry, at);
    if (fires >= at || fires > now || fires < since) continue;
    if (!best || fires > best.fires) best = { entry, fires };
  }
  return best;
}

const latest = (...dates: (Date | null | undefined)[]) => new Date(Math.max(...dates.filter((d): d is Date => !!d).map((d) => d.getTime())));

interface Candidate {
  userId: string;
  kind: ReminderKind;
  courseId: string | null;
  dedupeKey: string;
  data: ReminderData;
}

export function remindersOf(db: Db) {
  /** Gives every profile without settings the defaults, from now on. */
  const settleNewUsers = async () => {
    const missing = await db
      .select({ id: profiles.id })
      .from(profiles)
      .leftJoin(reminderSettings, eq(reminderSettings.userId, profiles.id))
      .where(isNull(reminderSettings.userId));
    if (missing.length === 0) return;
    await db
      .insert(reminderSettings)
      .values(missing.map(({ id }) => ({ userId: id, ...DEFAULT_REMINDERS })))
      .onConflictDoNothing();
  };

  return {
    async settings(userId: string): Promise<ReminderSettings> {
      const row = await db.query.reminderSettings.findFirst({ where: eq(reminderSettings.userId, userId) });
      if (!row) return DEFAULT_REMINDERS;
      return { deadlinesOn: row.deadlinesOn, deadlines: row.deadlines, tasksOn: row.tasksOn, tasks: row.tasks, genericPush: row.genericPush };
    },

    async saveSettings(userId: string, input: unknown): Promise<ReminderSettings> {
      const settings = reminderSettingsSchema.parse(input);
      await db
        .insert(reminderSettings)
        .values({ userId, ...settings })
        .onConflictDoUpdate({ target: reminderSettings.userId, set: { ...settings, updatedAt: new Date() } });
      return settings;
    },

    /** A member turns the reminders of one subject on or off, for themselves. */
    async setCourseReminders(userId: string, courseId: string, on: boolean) {
      await requireRole(db, userId, courseId, "viewer");
      await db
        .update(courseMembers)
        .set({ reminders: on, remindersChangedAt: new Date() })
        .where(and(eq(courseMembers.courseId, courseId), eq(courseMembers.userId, userId)));
    },

    /**
     * Writes every reminder due at `now` into the notifications and returns
     * the new ones. Safe to run twice: a reminder is only made once.
     */
    async run(now = new Date()) {
      await settleNewUsers();
      const horizon = new Date(now.getTime() + (REMINDER_MAX_DAYS + 1) * 24 * 60 * MINUTE);
      const candidates: Candidate[] = [];

      const settingsRows = await db
        .select()
        .from(reminderSettings)
        .innerJoin(profiles, eq(profiles.id, reminderSettings.userId))
        .where(eq(profiles.disabled, false));
      const settings = new Map(settingsRows.map((r) => [r.reminder_settings.userId, r.reminder_settings]));

      // Deadlines still ahead, all-day ones by their date.
      const ahead = await db
        .select()
        .from(deadlines)
        .leftJoin(courses, eq(courses.id, deadlines.courseId))
        .where(
          and(
            isNull(deadlines.deletedAt),
            isNull(courses.deletedAt),
            or(
              and(eq(deadlines.allDay, true), gte(deadlines.date, localDate(now)), lte(deadlines.date, localDate(horizon))),
              and(eq(deadlines.allDay, false), gt(deadlines.startsAt, now), lte(deadlines.startsAt, horizon)),
            ),
          ),
        );
      if (ahead.length > 0) {
        const ids = ahead.map((r) => r.deadlines.id);
        const courseIds = [...new Set(ahead.map((r) => r.deadlines.courseId).filter((id): id is string => !!id))];
        const members = courseIds.length
          ? await db.select().from(courseMembers).where(and(inArray(courseMembers.courseId, courseIds), eq(courseMembers.reminders, true)))
          : [];
        const done = new Set(
          (await db.select().from(deadlineDone).where(inArray(deadlineDone.deadlineId, ids))).map((d) => `${d.deadlineId}:${d.userId}`),
        );
        for (const { deadlines: deadline } of ahead) {
          const at = deadline.allDay ? endOfDay(deadline.date!) : deadline.startsAt!;
          const actor = deadline.updatedBy ?? deadline.createdBy;
          const recipients = deadline.courseId
            ? members.filter((m) => m.courseId === deadline.courseId).map((m) => ({ userId: m.userId, since: [m.joinedAt, m.remindersChangedAt] }))
            : deadline.ownerId
              ? [{ userId: deadline.ownerId, since: [] as (Date | null)[] }]
              : [];
          for (const { userId, since } of recipients) {
            const own = settings.get(userId);
            if (!own?.deadlinesOn || done.has(`${deadline.id}:${userId}`)) continue;
            const due = dueReminder(own.deadlines, at, latest(own.updatedAt, ...since, userId === actor ? deadline.updatedAt : null), now);
            if (!due) continue;
            candidates.push({
              userId,
              kind: "deadline_reminder",
              courseId: deadline.courseId,
              dedupeKey: `deadline:${deadline.id}:${at.getTime()}:${reminderKey(due.entry)}`,
              data: { deadlineId: deadline.id, title: deadline.title, at: at.toISOString(), allDay: deadline.allDay },
            });
          }
        }
      }

      // Tasks planned at a time; only their owner ever changes them.
      const planned = await db
        .select()
        .from(tasks)
        .where(
          and(
            eq(tasks.done, false),
            isNotNull(tasks.startTime),
            gte(tasks.plannedDate, localDate(new Date(now.getTime() - 24 * 60 * MINUTE))),
            lte(tasks.plannedDate, localDate(horizon)),
          ),
        );
      for (const task of planned) {
        const own = settings.get(task.userId);
        if (!own?.tasksOn) continue;
        const at = new Date(`${task.plannedDate}T${task.startTime}:00`);
        const due = dueReminder(own.tasks, at, latest(own.updatedAt, task.updatedAt), now);
        if (!due) continue;
        candidates.push({
          userId: task.userId,
          kind: "task_reminder",
          courseId: task.courseId,
          dedupeKey: `task:${task.id}:${at.getTime()}:${reminderKey(due.entry)}`,
          data: { taskId: task.id, title: task.title, at: at.toISOString(), allDay: false },
        });
      }

      if (candidates.length === 0) return [];
      // Most of them were made in an earlier minute; only the new ones go in.
      const made = new Set(
        (
          await db
            .select({ userId: notifications.userId, key: notifications.dedupeKey })
            .from(notifications)
            .where(inArray(notifications.dedupeKey, [...new Set(candidates.map((c) => c.dedupeKey))]))
        ).map((n) => `${n.userId}|${n.key}`),
      );
      const fresh = candidates.filter((c) => !made.has(`${c.userId}|${c.dedupeKey}`));
      if (fresh.length === 0) return [];
      return db
        .insert(notifications)
        .values(fresh.map((c) => ({ userId: c.userId, kind: c.kind, courseId: c.courseId, dedupeKey: c.dedupeKey, data: c.data })))
        .onConflictDoNothing({ target: [notifications.userId, notifications.dedupeKey] })
        .returning();
    },

    /** Removes reminders older than a month. */
    async prune(now = new Date()) {
      const removed = await db
        .delete(notifications)
        .where(
          and(
            inArray(notifications.kind, REMINDER_KINDS),
            lt(notifications.createdAt, new Date(now.getTime() - KEEP_REMINDER_DAYS * 24 * 60 * MINUTE)),
          ),
        )
        .returning({ id: notifications.id });
      return removed.length;
    },
  };
}
