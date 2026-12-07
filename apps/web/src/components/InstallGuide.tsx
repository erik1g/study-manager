// On iPhone and iPad, push only works from the Home Screen: the steps to get
// Study Manager there, for Safari and for the other iOS browsers.
import type { ReactNode } from "react";
import { Notice } from "@study/ui";
import { t } from "../i18n";
import { iosBrowser } from "../lib/push";

/** `actions` go below the steps, so they do not squeeze them on a phone. */
export function InstallGuide({ actions }: { actions?: ReactNode }) {
  return (
    <Notice title={t.push.installTitle}>
      <p>{t.push.installText}</p>
      <ol className="connect-steps install-steps">
        <li>{iosBrowser() === "safari" ? t.push.installShareSafari : t.push.installShareOther}</li>
        <li>{t.push.installAdd}</li>
        <li>{t.push.installOpen}</li>
      </ol>
      <p className="small">{t.push.installNote}</p>
      {actions && <div className="push-hint-actions">{actions}</div>}
    </Notice>
  );
}
