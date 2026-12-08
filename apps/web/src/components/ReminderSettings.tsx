// When the user wants to be reminded: one list for all deadlines, one for
// tasks planned at a time, and a switch for each course. Every change is
// saved at once.
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { Button, Card, Chip, IconButton, List, ListRow, Notice, SectionHeader, SegmentedControl, Select, Switch, TextField, toast } from "@study/ui";
import {
  REMINDER_MAX_DAYS,
  REMINDER_MAX_ENTRIES,
  reminderKey,
  type ReminderBefore,
  type ReminderEntry,
  type ReminderSettings as Settings,
} from "@study/shared";
import { t, errorMessage, formatDateTime } from "../i18n";
import { api, type PushDevice } from "../lib/api";
import { currentSubscription, pushBlocked, pushSupport, turnOffPush, turnOnPush } from "../lib/push";
import { InstallGuide } from "./InstallGuide";
import { useSession } from "../lib/session";

const DAY = 24 * 60;

/** A reminder in words, e.g. "2 hours before" or "The day before at 18:00". */
export function describeReminder(entry: ReminderEntry): string {
  if (entry.type === "day") {
    const time = t.time.clock(entry.time);
    if (entry.days === 0) return t.reminders.onDayAt(time);
    if (entry.days === 1) return t.reminders.dayBeforeAt(time);
    return t.reminders.daysBeforeAt(entry.days, time);
  }
  const { minutes } = entry;
  const span = minutes % DAY === 0 ? t.reminders.days(minutes / DAY) : minutes % 60 === 0 ? t.reminders.hours(minutes / 60) : t.reminders.minutes(minutes);
  return t.reminders.before(span);
}

type Unit = "minutes" | "hours" | "days";
const UNIT_MINUTES: Record<Unit, number> = { minutes: 1, hours: 60, days: DAY };

export function ReminderSettings() {
  const { courses, reloadCourses } = useSession();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.reminderSettings().then(setSettings, (e) => setError(errorMessage(e)));
  }, []);

  const save = async (next: Settings) => {
    const before = settings;
    setSettings(next);
    setError(null);
    try {
      setSettings(await api.saveReminderSettings(next));
      toast(t.reminders.saved, "success");
    } catch (e) {
      setSettings(before);
      setError(errorMessage(e));
    }
  };

  // The switch moves at once; the course list catches up after saving.
  const [switched, setSwitched] = useState<Record<string, boolean>>({});
  const switchCourse = async (courseId: string, on: boolean) => {
    setError(null);
    setSwitched((s) => ({ ...s, [courseId]: on }));
    try {
      await api.setCourseReminders(courseId, on);
      await reloadCourses();
    } catch (e) {
      setSwitched((s) => ({ ...s, [courseId]: !on }));
      setError(errorMessage(e));
    }
  };

  return (
    <>
      <Card as="section" className="settings-section">
        <SectionHeader title={t.reminders.page} description={t.reminders.pageText} />
        {error && <Notice tone="danger">{error}</Notice>}
      </Card>
      {settings && (
        <>
          <PushSettings generic={settings.genericPush} onGeneric={(genericPush) => void save({ ...settings, genericPush })} />
          <Part title={t.reminders.deadlines} text={t.reminders.deadlinesText}>
              <Switch label={t.reminders.deadlinesOn} checked={settings.deadlinesOn} onChange={(e) => void save({ ...settings, deadlinesOn: e.target.checked })} />
              {settings.deadlinesOn && (
                <ReminderList
                  entries={settings.deadlines}
                  allowDay
                  onChange={(deadlines) => void save({ ...settings, deadlines })}
                />
              )}
          </Part>
          <Part title={t.reminders.tasks} text={t.reminders.tasksText}>
              <Switch label={t.reminders.tasksOn} checked={settings.tasksOn} onChange={(e) => void save({ ...settings, tasksOn: e.target.checked })} />
              {settings.tasksOn && (
                <ReminderList
                  entries={settings.tasks}
                  allowDay={false}
                  onChange={(tasks) => void save({ ...settings, tasks: tasks as ReminderBefore[] })}
                />
              )}
          </Part>
        </>
      )}
      <Part title={t.reminders.courses} text={t.reminders.coursesText}>
          {courses.length === 0 && <p className="quiet">{t.reminders.noCourses}</p>}
          {courses.map((course) => (
            <Switch
              key={course.id}
              label={course.title}
              checked={switched[course.id] ?? course.reminders}
              onChange={(e) => void switchCourse(course.id, e.target.checked)}
            />
          ))}
      </Part>
    </>
  );
}

/** What went wrong turning push on, in words. */
export function pushProblem(error: unknown): string {
  const code = error instanceof Error ? error.message : "";
  if (code === "push_blocked") return t.push.blocked;
  if (code === "push_dismissed") return t.push.dismissed;
  if (code === "push_unsupported") return t.push.unsupported;
  return errorMessage(error);
}

/** Push on this device, the user's devices, and whether messages show details. */
function PushSettings({ generic, onGeneric }: { generic: boolean; onGeneric: (on: boolean) => void }) {
  const support = pushSupport();
  const [devices, setDevices] = useState<PushDevice[]>([]);
  const [mine, setMine] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const load = async () => {
    const [list, subscription] = await Promise.all([api.pushDevices(), currentSubscription()]);
    setDevices(list);
    setMine(subscription?.endpoint ?? null);
  };
  useEffect(() => {
    load().catch((e) => setProblem(errorMessage(e)));
  }, []);

  // While turning on or off, the switch already shows where it is going.
  const [wanted, setWanted] = useState<boolean | null>(null);
  const on = wanted ?? (!!mine && devices.some((d) => d.endpoint === mine));
  const toggle = async (next: boolean) => {
    setWanted(next);
    setBusy(true);
    setProblem(null);
    try {
      if (next) await turnOnPush();
      else await turnOffPush(devices);
      await load();
      toast(next ? t.push.on : t.push.off, "success");
    } catch (e) {
      setProblem(pushProblem(e));
    } finally {
      setWanted(null);
      setBusy(false);
    }
  };
  const act =async (work: () => Promise<unknown>, done: string) => {
    setProblem(null);
    try {
      await work();
      await load();
      toast(done, "success");
    } catch (e) {
      setProblem(errorMessage(e));
    }
  };

  return (
    <Part title={t.push.title} text={t.push.text}>
      {support === "install" && <InstallGuide />}
      {support === "update" && <Notice>{t.push.update}</Notice>}
      {support === "no" && <Notice>{t.push.unsupported}</Notice>}
      {support === "yes" &&
        (pushBlocked() ? (
          <Notice tone="warning">{t.push.blocked}</Notice>
        ) : (
          <Switch label={t.push.switch} checked={on} disabled={busy} onChange={(e) => void toggle(e.target.checked)} />
        ))}
      {problem && <Notice tone="warning">{problem}</Notice>}
      <Switch label={t.push.generic} description={t.push.genericText} checked={generic} onChange={(e) => onGeneric(e.target.checked)} />
      <div className="settings-sub">
        <h3>{t.push.devices}</h3>
      </div>
      {devices.length === 0 ? (
        <p className="quiet">{t.push.noDevices}</p>
      ) : (
        <List aria-label={t.push.devices}>
          {devices.map((device) => (
            <ListRow
              key={device.id}
              title={
                <>
                  {device.device} {device.endpoint === mine && <Chip size="sm">{t.push.thisDevice}</Chip>}
                </>
              }
              meta={device.lastSuccessAt ? t.push.lastSent(formatDateTime(device.lastSuccessAt)) : t.push.never}
              trailing={
                <span className="notification-actions">
                  <IconButton icon="bell" size="sm" variant="ghost" label={t.push.test(device.device)} onClick={() => void act(() => api.testPushDevice(device.id), t.push.testSent)} />
                  <IconButton icon="trash" size="sm" variant="ghost" label={t.push.remove(device.device)} onClick={() => void act(() => api.removePushDevice(device.id), t.push.removed)} />
                </span>
              }
            />
          ))}
        </List>
      )}
    </Part>
  );
}

/** A labelled part of the page, like the other settings pages. */
function Part({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  const id = useId();
  return (
    <Card as="section" className="settings-section" aria-labelledby={id}>
      <SectionHeader id={id} title={title} description={text} />
      <div className="ui-stack settings-section-body">{children}</div>
    </Card>
  );
}

function ReminderList({ entries, allowDay, onChange }: { entries: ReminderEntry[]; allowDay: boolean; onChange: (entries: ReminderEntry[]) => void }) {
  return (
    <>
      {entries.length === 0 ? (
        <p className="quiet">{t.reminders.none}</p>
      ) : (
        <List>
          {entries.map((entry) => {
            const words = describeReminder(entry);
            return (
              <ListRow
                key={reminderKey(entry)}
                title={words}
                trailing={
                  <IconButton
                    icon="trash"
                    size="sm"
                    variant="ghost"
                    label={t.reminders.remove(words)}
                    onClick={() => onChange(entries.filter((e) => reminderKey(e) !== reminderKey(entry)))}
                  />
                }
              />
            );
          })}
        </List>
      )}
      {entries.length < REMINDER_MAX_ENTRIES ? (
        <AddReminder allowDay={allowDay} existing={entries} onAdd={(entry) => onChange([...entries, entry])} />
      ) : (
        <p className="quiet small">{t.reminders.full(REMINDER_MAX_ENTRIES)}</p>
      )}
    </>
  );
}

function AddReminder({ allowDay, existing, onAdd }: { allowDay: boolean; existing: ReminderEntry[]; onAdd: (entry: ReminderEntry) => void }) {
  const [kind, setKind] = useState<ReminderEntry["type"]>("before");
  const [amount, setAmount] = useState("1");
  const [unit, setUnit] = useState<Unit>("hours");
  const [days, setDays] = useState("1");
  const [time, setTime] = useState("18:00");
  const [problem, setProblem] = useState<string | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const entry: ReminderEntry =
      kind === "day" && allowDay
        ? { type: "day", days: Number(days), time }
        : { type: "before", minutes: Math.round(Number(amount)) * UNIT_MINUTES[unit] };
    if (entry.type === "before" && (!(entry.minutes > 0) || entry.minutes > REMINDER_MAX_DAYS * DAY)) return setProblem(t.reminders.tooFar(REMINDER_MAX_DAYS));
    if (existing.some((e) => reminderKey(e) === reminderKey(entry))) return setProblem(t.reminders.duplicate);
    setProblem(null);
    onAdd(entry);
  };

  const dayChoices = [0, 1, 2, 3, 7, 14];
  return (
    <form className="ui-stack" onSubmit={submit} aria-label={t.reminders.add}>
      {allowDay && (
        <SegmentedControl
          label={t.reminders.kind}
          size="sm"
          value={kind}
          onChange={setKind}
          options={[
            { value: "before", label: t.reminders.kindBefore },
            { value: "day", label: t.reminders.kindDay },
          ]}
        />
      )}
      <div className="reminder-add">
        {kind === "day" && allowDay ? (
          <>
            <Select label={t.reminders.daysBefore} value={days} onChange={(e) => setDays(e.target.value)}>
              {dayChoices.map((n) => (
                <option key={n} value={n}>
                  {n === 0 ? t.reminders.onTheDay : n === 1 ? t.reminders.dayBefore : t.reminders.daysBeforeOption(n)}
                </option>
              ))}
            </Select>
            <TextField label={t.reminders.at} type="time" value={time} onChange={(e) => setTime(e.target.value)} required />
          </>
        ) : (
          <>
            <TextField label={t.reminders.amount} type="number" inputMode="numeric" min={1} value={amount} onChange={(e) => setAmount(e.target.value)} required />
            <Select label={t.reminders.unit} value={unit} onChange={(e) => setUnit(e.target.value as Unit)}>
              {(Object.keys(UNIT_MINUTES) as Unit[]).map((u) => (
                <option key={u} value={u}>
                  {t.reminders.units[u]}
                </option>
              ))}
            </Select>
          </>
        )}
        <Button type="submit" icon="plus">
          {t.reminders.add}
        </Button>
      </div>
      {problem && <Notice tone="warning">{problem}</Notice>}
    </form>
  );
}
