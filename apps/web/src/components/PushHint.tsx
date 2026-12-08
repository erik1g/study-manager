// Once per device: an offer to turn on notifications here. It shows only
// where the browser can and has not been asked yet; "Not now" is remembered
// on this device. The permission prompt opens only after a tap on "Turn on".
import { useEffect, useState } from "react";
import { Button, Notice, toast } from "@study/ui";
import { t } from "../i18n";
import { currentSubscription, pushSupport, turnOnPush } from "../lib/push";
import { useStored } from "../lib/stored";
import { InstallGuide } from "./InstallGuide";
import { pushProblem } from "./ReminderSettings";

export function PushHint() {
  const [dismissed, setDismissed] = useStored("pushHintDismissed", false);
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const support = pushSupport();
  useEffect(() => {
    if (dismissed || support !== "yes" || Notification.permission !== "default") return;
    let cancelled = false;
    void currentSubscription().then(
      (subscription) => !cancelled && setShow(!subscription),
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [dismissed, support]);

  if (dismissed) return null;
  // iPhone or iPad in a browser tab: first onto the Home Screen.
  if (support === "install") {
    return (
      <InstallGuide
        actions={
          <Button size="sm" variant="ghost" onClick={() => setDismissed(true)}>
            {t.push.hintLater}
          </Button>
        }
      />
    );
  }
  if (!show) return null;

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
    <Notice title={t.push.hintTitle}>
      <p>{problem ?? t.push.hintText}</p>
      <div className="push-hint-actions">
        <Button size="sm" variant="primary" icon="bell" loading={busy} onClick={() => void turnOn()}>
          {t.push.hintOn}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setDismissed(true)}>
          {t.push.hintLater}
        </Button>
      </div>
    </Notice>
  );
}
