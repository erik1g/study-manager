// Once per device: an offer to turn on notifications here. It shows only
// where the browser can and has not been asked yet; "Not now" is remembered
// on this device. The permission prompt opens only after a tap on "Turn on".
import { useEffect, useState } from "react";
import { Button, Notice, toast } from "@study/ui";
import { t } from "../i18n";
import { currentSubscription, pushSupport, turnOnPush } from "../lib/push";
import { useStored } from "../lib/stored";
import { pushProblem } from "./ReminderSettings";

export function PushHint() {
  const [dismissed, setDismissed] = useStored("pushHintDismissed", false);
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (dismissed || pushSupport() !== "yes" || Notification.permission !== "default") return;
    let cancelled = false;
    void currentSubscription().then(
      (subscription) => !cancelled && setShow(!subscription),
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [dismissed]);

  if (!show || dismissed) return null;

  const turnOn = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await turnOnPush();
      toast(t.push.on, "success");
      setDismissed(true);
    } catch (e) {
      setProblem(pushProblem(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Notice
      title={t.push.hintTitle}
      action={
        <span className="notification-actions">
          <Button size="sm" variant="ghost" onClick={() => setDismissed(true)}>
            {t.push.hintLater}
          </Button>
          <Button size="sm" variant="primary" icon="bell" loading={busy} onClick={() => void turnOn()}>
            {t.push.hintOn}
          </Button>
        </span>
      }
    >
      {problem ?? t.push.hintText}
    </Notice>
  );
}
