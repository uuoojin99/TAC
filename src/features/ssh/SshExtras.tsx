import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { SavedSession } from "../sessions/api";
import {
  forwardLabel,
  forwardProblem,
  targetLabel,
  type ForwardKind,
  type ForwardSpec,
} from "./api";
import { FORWARD_KIND_LABEL as KIND_LABEL } from "./labels";

import { MAX_JUMPS } from "./labels";

const PROBLEM_LABEL = {
  bindHost: "forwards.invalid.bindHost",
  bindPort: "forwards.invalid.bindPort",
  destination: "forwards.invalid.destination",
} as const;

/** Picks saved SSH sessions to go through, in order. */
export function JumpHosts({
  value,
  onChange,
  sessions,
  ownId,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  sessions: SavedSession[];
  ownId?: string;
}) {
  const { t } = useTranslation();
  const choices = sessions.filter(
    (s) => s.target.kind === "ssh" && s.id !== ownId && !value.includes(s.id),
  );
  const name = (id: string) => {
    const s = sessions.find((x) => x.id === id);
    if (!s) return t("jumps.missing");
    return s.target.kind === "ssh" ? `${s.name} (${targetLabel(s.target)})` : s.name;
  };
  return (
    <div className="ssh-field">
      <span>{t("jumps.title")}</span>
      {value.length > 0 && (
        <ol className="jump-list">
          {value.map((id, i) => (
            <li key={id}>
              {name(id)}
              <button
                type="button"
                aria-label={t("jumps.remove", { name: name(id) })}
                title={t("jumps.remove", { name: name(id) })}
                onClick={() => onChange(value.filter((_, j) => j !== i))}
              >
                ×
              </button>
            </li>
          ))}
          <li className="jump-end">{t("jumps.thenTarget")}</li>
        </ol>
      )}
      {value.length < MAX_JUMPS && (
        <select
          aria-label={t("jumps.add")}
          value=""
          onChange={(e) => e.target.value && onChange([...value, e.target.value])}
        >
          <option value="">{choices.length ? t("jumps.add") : t("jumps.none")}</option>
          {choices.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} ({s.target.kind === "ssh" ? targetLabel(s.target) : ""})
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

const EMPTY: ForwardSpec = {
  kind: "local",
  bindHost: "127.0.0.1",
  bindPort: 8080,
  host: "localhost",
  port: 80,
};

/** Adds one forward: kind, where to listen, where it goes. */
export function ForwardForm({ onAdd }: { onAdd: (spec: ForwardSpec) => void }) {
  const { t } = useTranslation();
  const [spec, setSpec] = useState<ForwardSpec>(EMPTY);
  const [problem, setProblem] = useState<keyof typeof PROBLEM_LABEL | null>(null);
  const num = (text: string) => (/^\d{1,5}$/.test(text) ? Number(text) : 0);
  const exposed = !["127.0.0.1", "localhost", "::1"].includes(spec.bindHost.trim());
  return (
    <div className="forward-form">
      <select
        aria-label={t("forwards.kind")}
        value={spec.kind}
        onChange={(e) => setSpec({ ...spec, kind: e.target.value as ForwardKind })}
      >
        {(Object.keys(KIND_LABEL) as ForwardKind[]).map((k) => (
          <option key={k} value={k}>
            {t(KIND_LABEL[k])}
          </option>
        ))}
      </select>
      <input
        aria-label={spec.kind === "remote" ? t("forwards.serverHost") : t("forwards.bindHost")}
        title={spec.kind === "remote" ? t("forwards.serverHost") : t("forwards.bindHost")}
        className="host"
        value={spec.bindHost}
        onChange={(e) => setSpec({ ...spec, bindHost: e.target.value.trim() })}
      />
      <input
        aria-label={t("forwards.bindPort")}
        title={t("forwards.bindPort")}
        className="port"
        inputMode="numeric"
        value={spec.bindPort || ""}
        onChange={(e) => setSpec({ ...spec, bindPort: num(e.target.value) })}
      />
      {spec.kind !== "dynamic" && (
        <>
          <span aria-hidden="true">{spec.kind === "local" ? "→" : "←"}</span>
          <input
            aria-label={spec.kind === "local" ? t("forwards.destHost") : t("forwards.localHost")}
            title={spec.kind === "local" ? t("forwards.destHost") : t("forwards.localHost")}
            className="host"
            value={spec.host}
            onChange={(e) => setSpec({ ...spec, host: e.target.value.trim() })}
          />
          <input
            aria-label={t("forwards.destPort")}
            title={t("forwards.destPort")}
            className="port"
            inputMode="numeric"
            value={spec.port || ""}
            onChange={(e) => setSpec({ ...spec, port: num(e.target.value) })}
          />
        </>
      )}
      <button
        type="button"
        onClick={() => {
          const p = forwardProblem(spec);
          setProblem(p);
          if (!p) onAdd(spec);
        }}
      >
        {t("forwards.add")}
      </button>
      <p className="forward-help">
        {t(`forwards.help.${spec.kind}`)}
        {exposed && spec.kind !== "remote" && ` ${t("forwards.exposed")}`}
      </p>
      {problem && (
        <p className="ssh-error" role="alert">
          {t(PROBLEM_LABEL[problem])}
        </p>
      )}
    </div>
  );
}

/** Saved forwards of a session. */
export function SavedForwards({
  value,
  onChange,
}: {
  value: ForwardSpec[];
  onChange: (next: ForwardSpec[]) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="ssh-field">
      <span>{t("forwards.saved")}</span>
      {value.length > 0 && (
        <ul className="forward-list">
          {value.map((f, i) => (
            <li key={`${forwardLabel(f)}-${i}`}>
              <span>
                {t(KIND_LABEL[f.kind])} · {forwardLabel(f)}
              </span>
              <button
                type="button"
                aria-label={t("forwards.remove", { name: forwardLabel(f) })}
                title={t("forwards.remove", { name: forwardLabel(f) })}
                onClick={() => onChange(value.filter((_, j) => j !== i))}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <ForwardForm onAdd={(spec) => onChange([...value, spec])} />
    </div>
  );
}
