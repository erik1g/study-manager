// Reminders of deadlines and tasks, invitations into subjects, answered right
// here, and what became of the invitations one sent.
import { useCallback, useEffect, useState } from "react";
import { Button, Card, Chip, EmptyState, Icon, LinkButton, List, ListRow, Notice, SectionHeader, toast } from "@study/ui";
import { Link } from "react-router";
import { Avatar } from "../components/Avatar";
import { t, daysUntil, errorMessage, formatDate, formatDateTime, formatTime } from "../i18n";
import { api, type AppNotification } from "../lib/api";

const isReminder = (item: AppNotification) => item.kind === "deadline_reminder" || item.kind === "task_reminder";

const localDay = (date: Date) => date.toLocaleDateString("sv-SE");

/** When the item is due, e.g. "today at 10:00" or "on Mon, 15/02/2027". */
function dueWhen(at: string, allDay: boolean): string {
  const date = new Date(at);
  const day = localDay(date);
  const until = daysUntil(day);
  const dayWord = until === 0 ? t.notifications.dueToday : until === 1 ? t.notifications.dueTomorrow : t.notifications.dueOn(formatDate(day));
  return allDay ? dayWord : t.notifications.dueAt(dayWord, t.time.clock(formatTime(date)));
}

function reminderTitle(item: AppNotification): string {
  const title = item.data.title ?? "";
  const when = item.data.at ? dueWhen(item.data.at, !!item.data.allDay) : "";
  return item.kind === "deadline_reminder" ? t.notifications.deadlineDue(title, when) : t.notifications.taskStarts(title, when);
}

/** A course's deadline or task opens the course, anything else planning at its day. */
function reminderLink(item: AppNotification): string {
  if (item.courseId) return `/fach/${item.courseId}`;
  return item.data.at ? `/planung?datum=${localDay(new Date(item.data.at))}` : "/planung";
}
import { emitChanged } from "../lib/events";
import { useSession } from "../lib/session";

export function NotificationsView() {
  const { reloadCourses } = useSession();
  const [items, setItems] = useState<AppNotification[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const list = await api.notifications();
      setItems(list);
      // Seen now: only open invitations keep the bell counting.
      if (list.some((n) => !n.read)) {
        await api.markNotificationsRead();
        emitChanged();
      }
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function answer(item: AppNotification, accept: boolean) {
    setBusy(item.id);
    setError(null);
    try {
      await api.answerInvitation(item.courseId!, accept);
      if (accept) {
        await reloadCourses();
        toast(t.notifications.joinedToast(item.courseTitle ?? ""), "success");
      }
      emitChanged();
      await load();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  const who = (item: AppNotification) => item.actorName ?? t.notifications.someone;
  const course = (item: AppNotification) => item.courseTitle ?? "";

  return (
    <div className="page narrow-page">
      <SectionHeader level={1} size="xl" title={t.notifications.title} description={t.notifications.subtitle} />
      {error && <Notice tone="danger">{error}</Notice>}
      {items && items.length === 0 && (
        <EmptyState illustration="tasse" title={t.notifications.empty}>
          {t.notifications.emptyText}
        </EmptyState>
      )}
      {items && items.length > 0 && (
        <Card padding="sm">
          <List aria-label={t.notifications.title}>
            {items.map((item) => {
              if (isReminder(item)) {
                const link = reminderLink(item);
                return (
                  <ListRow
                    key={item.id}
                    leading={
                      <span className="notification-icon" aria-hidden="true">
                        <Icon name={item.kind === "deadline_reminder" ? "calendar" : "clock"} size={22} />
                      </span>
                    }
                    title={reminderTitle(item)}
                    meta={[item.courseTitle, formatDateTime(item.createdAt)].filter(Boolean).join(" · ")}
                    trailing={
                      <LinkButton as={Link} to={link} size="sm" variant="ghost" iconEnd="arrow-right">
                        {link.startsWith("/planung") ? t.notifications.openPlanning : t.notifications.open}
                      </LinkButton>
                    }
                  />
                );
              }
              const open = item.kind === "course_invitation" && item.data.status === "open";
              return (
                <ListRow
                  key={item.id}
                  rowClassName={open ? "notification-open" : undefined}
                  leading={<Avatar userId={item.actorId} name={item.actorName} size={40} decorative />}
                  title={
                    item.kind === "course_invitation"
                      ? t.notifications.invited(who(item), course(item), t.roles[item.data.role ?? "editor"])
                      : item.kind === "invitation_accepted"
                        ? t.notifications.accepted(who(item), course(item))
                        : t.notifications.declined(who(item), course(item))
                  }
                  meta={formatDateTime(item.createdAt)}
                  trailing={
                    open ? (
                      <span className="notification-actions">
                        <Button size="sm" variant="ghost" disabled={busy === item.id} onClick={() => void answer(item, false)}>
                          {t.notifications.decline}
                        </Button>
                        <Button size="sm" variant="primary" icon="check" loading={busy === item.id} onClick={() => void answer(item, true)}>
                          {t.notifications.accept}
                        </Button>
                      </span>
                    ) : item.kind === "course_invitation" ? (
                      item.data.status === "accepted" && item.courseId ? (
                        <LinkButton as={Link} to={`/fach/${item.courseId}`} size="sm" iconEnd="arrow-right">
                          {t.notifications.open}
                        </LinkButton>
                      ) : (
                        <Chip size="sm" tone={item.data.status === "declined" ? "grau" : "gelb"}>
                          {item.data.status === "declined" ? t.notifications.refused : t.notifications.withdrawn}
                        </Chip>
                      )
                    ) : item.kind === "invitation_accepted" && item.courseId ? (
                      <LinkButton as={Link} to={`/fach/${item.courseId}?tab=mitglieder`} size="sm" variant="ghost" iconEnd="arrow-right">
                        {t.notifications.open}
                      </LinkButton>
                    ) : undefined
                  }
                />
              );
            })}
          </List>
        </Card>
      )}
    </div>
  );
}
