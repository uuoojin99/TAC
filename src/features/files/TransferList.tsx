import { useState } from "react";
import { useTranslation } from "react-i18next";
import { describeError } from "../terminal/errors";
import { formatSize } from "./api";
import { queue, useQueue, type Job, type JobState } from "./queue";

const STATE_LABEL = {
  queued: "files.state.queued",
  running: "files.state.running",
  asking: "files.state.asking",
  paused: "files.state.paused",
  done: "files.state.done",
  failed: "files.state.failed",
  cancelled: "files.state.cancelled",
  skipped: "files.state.skipped",
} as const satisfies Record<JobState, string>;

/** The shared transfer queue, shown under each file browser. */
export function TransferList() {
  const { t } = useTranslation();
  const { jobs } = useQueue();
  if (jobs.length === 0) return null;
  const active = jobs.filter((j) => ["queued", "running", "asking"].includes(j.state)).length;
  return (
    <div className="file-transfers" aria-label={t("files.transfers")}>
      <div className="file-transfers-head">
        <span>
          {t("files.transfers")}
          {active > 0 && ` (${active})`}
        </span>
        <button type="button" className="link-button" onClick={queue.clearFinished}>
          {t("files.clearDone")}
        </button>
      </div>
      {jobs.map((job) => (
        <JobRow key={job.id} job={job} />
      ))}
    </div>
  );
}

function JobRow({ job }: { job: Job }) {
  const { t } = useTranslation();
  const message = job.state === "failed" ? describeError(t, job.error) : undefined;
  const sizes =
    job.state === "running" || job.state === "paused"
      ? `${formatSize(job.done)}${job.total ? ` / ${formatSize(job.total)}` : ""}`
      : null;
  return (
    <div className={`file-transfer ${job.state}`}>
      <span
        className="file-transfer-name"
        title={`${job.name} → ${job.where}${message ? `\n${message}` : ""}`}
      >
        {job.direction === "up" ? "↑" : "↓"} {job.name}
      </span>
      <progress max={job.total || 1} value={job.state === "done" ? job.total || 1 : job.done} />
      <span className="file-transfer-state">
        {sizes ? `${t(STATE_LABEL[job.state])} ${sizes}` : t(STATE_LABEL[job.state])}
      </span>
      <span className="file-transfer-actions">
        {(job.state === "running" || job.state === "queued") && (
          <button type="button" className="link-button" onClick={() => queue.pause(job.id)}>
            {t("files.pause")}
          </button>
        )}
        {job.state === "paused" && (
          <button type="button" className="link-button" onClick={() => queue.resume(job.id)}>
            {t("files.continue")}
          </button>
        )}
        {(job.state === "failed" || job.state === "cancelled") && (
          <button type="button" className="link-button" onClick={() => queue.resume(job.id)}>
            {t("files.retry")}
          </button>
        )}
        {["queued", "running", "paused", "asking"].includes(job.state) && (
          <button type="button" className="link-button" onClick={() => queue.cancel(job.id)}>
            {t("files.cancel")}
          </button>
        )}
      </span>
    </div>
  );
}

const CHOICES = ["skip", "resume", "overwrite"] as const;
const CHOICE_LABEL = {
  skip: "files.exists.skip",
  resume: "files.exists.resume",
  overwrite: "files.exists.overwrite",
} as const;

/** Asks what to do when a transfer's target exists. Rendered once in the window. */
export function TransferConflict() {
  const { t } = useTranslation();
  const { asking, jobs } = useQueue();
  const [forRest, setForRest] = useState(false);
  if (!asking) return null;
  const waiting = jobs.filter((j) => j.state === "asking").length;
  return (
    <div className="dialog-backdrop">
      <div
        className="dialog"
        role="alertdialog"
        aria-modal="true"
        aria-label={t("files.existsTitle")}
      >
        <h2>{t("files.existsTitle")}</h2>
        <p>{t("files.existsMessage", { name: asking.name })}</p>
        <p className="file-hint">{asking.where}</p>
        {waiting > 1 && (
          <label className="vault-check">
            <input
              type="checkbox"
              checked={forRest}
              onChange={(e) => setForRest(e.target.checked)}
            />
            {t("files.forRest", { count: waiting - 1 })}
          </label>
        )}
        <div className="dialog-buttons">
          {CHOICES.filter((c) => c !== "resume" || asking.canResume).map((c) => (
            <button
              key={c}
              type="button"
              className={c === "overwrite" ? "primary" : undefined}
              onClick={() => {
                queue.answer(asking.id, c, forRest && waiting > 1);
                setForRest(false);
              }}
            >
              {t(CHOICE_LABEL[c])}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
