// Transcripts the member has already, one file per lecture; several at once,
// e.g. a whole folder. Each gets its day from the file name (or when the file
// was saved) and its title from the timetable's session of that day.
import { useEffect, useState, type FormEvent } from "react";
import { Button, Card, FileDrop, IconButton, List, ListRow, Notice, ProgressBar, SectionHeader, Select, TextField } from "@study/ui";
import { t, errorMessage } from "../i18n";
import { api, type Course, type Recording, type Session } from "../lib/api";
import { dayOf, sameLecture, sessionOn, sessionTitle } from "../lib/lectures";
import { dayInName, titleFromName, transcriptFromFile, TRANSCRIPT_FILES } from "../lib/transcribe";

type Upload = { key: string; file: File; title: string; date: string; choice: "replace" | "keep" | "skip" };

export function UploadPanel({ course, recordings, onClose, onDone }: { course: Course; recordings: Recording[]; onClose: () => void; onDone: (count: number) => void }) {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [items, setItems] = useState<Upload[]>([]);
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.sessions(course.id).then(setSessions, () => {});
  }, [course.id]);

  const add = (files: File[]) =>
    setItems((current) => [
      ...current,
      ...files
        .filter((file) => !current.some((item) => item.file.name === file.name && item.file.size === file.size))
        .map((file) => {
          const date = dayInName(file.name) ?? dayOf(file.lastModified);
          const session = sessionOn(sessions, date);
          return {
            key: `${file.name}:${file.size}:${file.lastModified}`,
            file,
            date,
            title: session ? sessionTitle(session) : titleFromName(file.name) || file.name,
            choice: "replace" as const,
          };
        }),
    ]);
  const change = (key: string, next: Partial<Upload>) => setItems((current) => current.map((item) => (item.key === key ? { ...item, ...next } : item)));

  const upload = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    let sent = 0;
    let done = 0;
    try {
      for (const item of items) {
        setBusy(sent);
        const existing = sameLecture(recordings, item.title, item.date);
        if (!existing || item.choice !== "skip") {
          const { markdown, durationSeconds } = transcriptFromFile(await item.file.text(), item.title.trim(), course, item.date, null);
          const draft = { title: item.title.trim(), date: item.date, language: null, durationSeconds, transcript: markdown };
          if (existing && item.choice === "replace") await api.replaceRecording(existing.id, draft);
          else await api.createRecording(course.id, draft);
          done++;
        }
        sent++;
      }
      onDone(done);
    } catch (e) {
      // What is up already stays; the rest can be sent again.
      setItems((current) => current.slice(sent));
      setError(errorMessage(e));
      setBusy(null);
    }
  };

  const working = busy !== null;
  const ready = items.length > 0 && items.every((item) => item.title.trim() && /^\d{4}-\d{2}-\d{2}$/.test(item.date));
  return (
    <Card as="form" tone="violett" className="ui-stack" onSubmit={upload}>
      <SectionHeader title={t.lectures.uploadTitle} description={t.lectures.uploadText} />
      <FileDrop label={t.lectures.uploadFiles} hint={t.lectures.uploadHint} accept={TRANSCRIPT_FILES} disabled={working} onFiles={add} />
      {items.length > 0 && (
        <List aria-label={t.lectures.uploadFiles}>
          {items.map((item) => {
            const exists = !!sameLecture(recordings, item.title, item.date);
            return (
              <ListRow
                key={item.key}
                title={item.file.name}
                meta={
                  <span className="form-grid three upload-row">
                    <TextField label={t.lectures.title} value={item.title} disabled={working} onChange={(e) => change(item.key, { title: e.target.value })} />
                    <TextField label={t.lectures.date} type="date" value={item.date} disabled={working} onChange={(e) => change(item.key, { date: e.target.value })} required />
                    {exists && (
                      <Select
                        label={t.lectures.exists}
                        aria-label={t.lectures.ifExists(item.title)}
                        value={item.choice}
                        disabled={working}
                        onChange={(e) => change(item.key, { choice: e.target.value as Upload["choice"] })}
                      >
                        <option value="replace">{t.lectures.replace}</option>
                        <option value="keep">{t.lectures.keepBoth}</option>
                        <option value="skip">{t.lectures.skip}</option>
                      </Select>
                    )}
                  </span>
                }
                trailing={
                  <IconButton
                    icon="trash"
                    size="sm"
                    variant="ghost"
                    label={t.lectures.remove(item.file.name)}
                    disabled={working}
                    onClick={() => setItems((current) => current.filter((i) => i.key !== item.key))}
                  />
                }
              />
            );
          })}
        </List>
      )}
      {working && <ProgressBar value={busy / Math.max(items.length, 1)} label={t.lectures.phases.uploading} tone="violett" />}
      {error && <Notice tone="danger">{error}</Notice>}
      <div className="form-actions">
        <Button onClick={onClose} disabled={working}>
          {t.common.cancel}
        </Button>
        <Button type="submit" variant="primary" icon="upload" disabled={!ready} loading={working}>
          {t.lectures.uploadStart(items.length)}
        </Button>
      </div>
    </Card>
  );
}
