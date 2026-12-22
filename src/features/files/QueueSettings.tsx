import { useId } from "react";
import { useTranslation } from "react-i18next";
import { MAX_CONCURRENCY, setQueueSettings, useQueue, type Policy } from "./queue";

const POLICIES = ["ask", "overwrite", "resume", "skip"] as const satisfies readonly Policy[];
const POLICY_LABEL = {
  ask: "files.policies.ask",
  overwrite: "files.policies.overwrite",
  resume: "files.policies.resume",
  skip: "files.policies.skip",
} as const;

/** How many transfers run at once, and what to do with existing files. */
export function QueueSettings() {
  const { t } = useTranslation();
  const { settings } = useQueue();
  const id = useId();
  return (
    <>
      <div className="field">
        <label htmlFor={`${id}-n`}>{t("files.concurrency")}</label>
        <select
          id={`${id}-n`}
          value={settings.concurrency}
          onChange={(e) => setQueueSettings({ ...settings, concurrency: Number(e.target.value) })}
        >
          {Array.from({ length: MAX_CONCURRENCY }, (_, i) => i + 1).map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor={`${id}-p`}>{t("files.policy")}</label>
        <select
          id={`${id}-p`}
          value={settings.policy}
          onChange={(e) => setQueueSettings({ ...settings, policy: e.target.value as Policy })}
        >
          {POLICIES.map((p) => (
            <option key={p} value={p}>
              {t(POLICY_LABEL[p])}
            </option>
          ))}
        </select>
      </div>
    </>
  );
}
