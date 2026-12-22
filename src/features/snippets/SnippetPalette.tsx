import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { describeError } from "../terminal/errors";
import {
  MAX_WAIT_MS,
  snippetText,
  snippetsApi,
  snippetsFor,
  useSnippets,
  variablesOf,
  type Snippet,
  type Step,
} from "./api";
import "./snippets.css";

interface Props {
  /** The saved session of the active pane, for session snippets. */
  savedId?: string;
  savedName?: string;
  /** How many panes it will run in (more than one while broadcasting). */
  targets: number;
  onRun: (snippet: Snippet, values: Record<string, string>) => void;
  onClose: () => void;
}

type View =
  | { kind: "list" }
  | { kind: "vars"; snippet: Snippet; names: string[] }
  | { kind: "edit"; snippet: Partial<Snippet> };

/** Search, run and edit snippets and macros. */
export function SnippetPalette({ savedId, savedName, targets, onRun, onClose }: Props) {
  const { t } = useTranslation();
  const all = useSnippets();
  const [view, setView] = useState<View>({ kind: "list" });
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const titleId = useId();

  const list = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return snippetsFor(all, savedId).filter((s) => {
      const text = `${s.name} ${snippetText(s)}`.toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }, [all, savedId, query]);
  const selected = list[Math.min(index, list.length - 1)];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (view.kind === "list") onClose();
        else setView({ kind: "list" });
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, view.kind]);

  const run = (s: Snippet) => {
    const names = variablesOf(s.steps);
    if (names.length) setView({ kind: "vars", snippet: s, names });
    else onRun(s, {});
  };

  return (
    <div
      className="dialog-backdrop"
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="dialog palette" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <h2 id={titleId}>{t("snippets.title")}</h2>
        {targets > 1 && (
          <p className="palette-note">{t("snippets.broadcastNote", { count: targets })}</p>
        )}
        {view.kind === "list" && (
          <>
            <input
              className="palette-search"
              autoFocus
              value={query}
              placeholder={t("snippets.search")}
              aria-label={t("snippets.search")}
              onChange={(e) => {
                setQuery(e.target.value);
                setIndex(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setIndex((i) => Math.min(i + 1, list.length - 1));
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setIndex((i) => Math.max(i - 1, 0));
                } else if (e.key === "Enter" && selected) {
                  e.preventDefault();
                  run(selected);
                }
              }}
            />
            <ul className="palette-list" role="listbox" aria-label={t("snippets.title")}>
              {list.length === 0 && <li className="palette-empty">{t("snippets.empty")}</li>}
              {list.map((s) => (
                <li
                  key={s.id}
                  role="option"
                  aria-selected={s === selected}
                  className={s === selected ? "selected" : undefined}
                  onPointerEnter={() => setIndex(list.indexOf(s))}
                  onDoubleClick={() => run(s)}
                >
                  <span className="palette-name">
                    {s.name}
                    {s.steps.length > 1 && <em>{t("snippets.macro")}</em>}
                    {s.session && <em>{t("snippets.sessionOnly")}</em>}
                  </span>
                  <span className="palette-detail">{snippetText(s)}</span>
                  <span className="palette-actions">
                    <button type="button" onClick={() => run(s)}>
                      {t("snippets.run")}
                    </button>
                    <button type="button" onClick={() => setView({ kind: "edit", snippet: s })}>
                      {t("snippets.edit")}
                    </button>
                  </span>
                </li>
              ))}
            </ul>
            <div className="dialog-buttons">
              <button
                type="button"
                onClick={() =>
                  setView({
                    kind: "edit",
                    snippet: {
                      name: "",
                      session: null,
                      steps: [{ kind: "send", text: query, enter: true }],
                    },
                  })
                }
              >
                {t("snippets.new")}
              </button>
              <button type="button" onClick={onClose}>
                {t("snippets.close")}
              </button>
            </div>
          </>
        )}
        {view.kind === "vars" && (
          <VariableForm
            names={view.names}
            onCancel={() => setView({ kind: "list" })}
            onSubmit={(values) => onRun(view.snippet, values)}
          />
        )}
        {view.kind === "edit" && (
          <SnippetEditor
            snippet={view.snippet}
            savedId={savedId}
            savedName={savedName}
            onDone={() => setView({ kind: "list" })}
          />
        )}
      </div>
    </div>
  );
}

function VariableForm({
  names,
  onCancel,
  onSubmit,
}: {
  names: string[];
  onCancel: () => void;
  onSubmit: (values: Record<string, string>) => void;
}) {
  const { t } = useTranslation();
  const [values, setValues] = useState<Record<string, string>>({});
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(values);
      }}
    >
      <p className="palette-note">{t("snippets.varsHint", { example: "{{…}}" })}</p>
      {names.map((name, i) => (
        <label key={name} className="ssh-field">
          <span>{name}</span>
          <input
            autoFocus={i === 0}
            value={values[name] ?? ""}
            onChange={(e) => setValues({ ...values, [name]: e.target.value })}
          />
        </label>
      ))}
      <div className="dialog-buttons">
        <button type="button" onClick={onCancel}>
          {t("snippets.back")}
        </button>
        <button type="submit" className="primary safe">
          {t("snippets.run")}
        </button>
      </div>
    </form>
  );
}

const MS_PER_S = 1000;

function SnippetEditor({
  snippet,
  savedId,
  savedName,
  onDone,
}: {
  snippet: Partial<Snippet>;
  savedId?: string;
  savedName?: string;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(snippet.name ?? "");
  const [session, setSession] = useState<string | null>(snippet.session ?? null);
  const [steps, setSteps] = useState<Step[]>(snippet.steps ?? []);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);

  const setStep = (i: number, next: Step) => setSteps(steps.map((s, j) => (j === i ? next : s)));
  const move = (i: number, by: number) => {
    const j = i + by;
    if (j < 0 || j >= steps.length) return;
    const next = [...steps];
    [next[i], next[j]] = [next[j]!, next[i]!];
    setSteps(next);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError(t("snippets.needName"));
      nameRef.current?.focus();
      return;
    }
    if (steps.length === 0) {
      setError(t("snippets.needStep"));
      return;
    }
    try {
      await snippetsApi.save({ id: snippet.id, name: name.trim(), session, steps });
      onDone();
    } catch (err) {
      setError(describeError(t, err));
    }
  };

  const seconds = (ms: number) => String(ms / MS_PER_S);
  const toMs = (text: string) =>
    Math.min(MAX_WAIT_MS, Math.max(0, Math.round(Number(text.replace(",", ".")) * MS_PER_S) || 0));

  return (
    <form className="snippet-editor" onSubmit={submit}>
      <label className="ssh-field">
        <span>{t("snippets.name")}</span>
        <input ref={nameRef} autoFocus value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="ssh-field">
        <span>{t("snippets.scope")}</span>
        <select value={session ?? ""} onChange={(e) => setSession(e.target.value || null)}>
          <option value="">{t("snippets.scopeAll")}</option>
          {(savedId || session) && (
            <option value={session && session !== savedId ? session : savedId}>
              {session && session !== savedId
                ? t("snippets.scopeOther")
                : t("snippets.scopeThis", { name: savedName ?? "" })}
            </option>
          )}
        </select>
      </label>
      <p className="palette-note">{t("snippets.noSecrets")}</p>
      <ol className="snippet-steps">
        {steps.map((step, i) => (
          <li key={i}>
            <select
              aria-label={t("snippets.stepKind")}
              value={step.kind}
              onChange={(e) => {
                const kind = e.target.value as Step["kind"];
                setStep(
                  i,
                  kind === "send"
                    ? { kind, text: "", enter: true }
                    : kind === "wait"
                      ? { kind, ms: 1000 }
                      : { kind, text: "$ ", timeoutMs: 30_000 },
                );
              }}
            >
              <option value="send">{t("snippets.steps.send")}</option>
              <option value="wait">{t("snippets.steps.wait")}</option>
              <option value="waitFor">{t("snippets.steps.waitFor")}</option>
            </select>
            {step.kind === "send" && (
              <>
                <textarea
                  aria-label={t("snippets.text")}
                  rows={Math.min(6, step.text.split("\n").length)}
                  value={step.text}
                  placeholder={t("snippets.textPlaceholder", { example: "{{dir}}" })}
                  onChange={(e) => setStep(i, { ...step, text: e.target.value })}
                />
                <label className="vault-check">
                  <input
                    type="checkbox"
                    checked={step.enter}
                    onChange={(e) => setStep(i, { ...step, enter: e.target.checked })}
                  />
                  {t("snippets.enter")}
                </label>
              </>
            )}
            {step.kind === "wait" && (
              <label className="snippet-seconds">
                <input
                  inputMode="decimal"
                  defaultValue={seconds(step.ms)}
                  onBlur={(e) => setStep(i, { kind: "wait", ms: toMs(e.target.value) })}
                />
                {t("snippets.seconds")}
              </label>
            )}
            {step.kind === "waitFor" && (
              <>
                <input
                  aria-label={t("snippets.waitText")}
                  value={step.text}
                  placeholder={t("snippets.waitText")}
                  onChange={(e) => setStep(i, { ...step, text: e.target.value })}
                />
                <label className="snippet-seconds">
                  {t("snippets.timeout")}
                  <input
                    inputMode="decimal"
                    defaultValue={seconds(step.timeoutMs)}
                    onBlur={(e) => setStep(i, { ...step, timeoutMs: toMs(e.target.value) })}
                  />
                  {t("snippets.seconds")}
                </label>
              </>
            )}
            <span className="snippet-step-tools">
              <button
                type="button"
                title={t("snippets.up")}
                aria-label={t("snippets.up")}
                onClick={() => move(i, -1)}
              >
                ↑
              </button>
              <button
                type="button"
                title={t("snippets.down")}
                aria-label={t("snippets.down")}
                onClick={() => move(i, 1)}
              >
                ↓
              </button>
              <button
                type="button"
                title={t("snippets.removeStep")}
                aria-label={t("snippets.removeStep")}
                onClick={() => setSteps(steps.filter((_, j) => j !== i))}
              >
                ×
              </button>
            </span>
          </li>
        ))}
      </ol>
      <button
        type="button"
        onClick={() => setSteps([...steps, { kind: "send", text: "", enter: true }])}
      >
        {t("snippets.addStep")}
      </button>
      {error && (
        <p className="ssh-error" role="alert">
          {error}
        </p>
      )}
      <div className="dialog-buttons">
        {snippet.id &&
          (confirmDelete ? (
            <button
              type="button"
              className="primary"
              onClick={async () => {
                try {
                  await snippetsApi.remove(snippet.id!);
                  onDone();
                } catch (err) {
                  setError(describeError(t, err));
                }
              }}
            >
              {t("snippets.confirmDelete")}
            </button>
          ) : (
            <button type="button" onClick={() => setConfirmDelete(true)}>
              {t("snippets.delete")}
            </button>
          ))}
        <span className="spacer" />
        <button type="button" onClick={onDone}>
          {t("snippets.back")}
        </button>
        <button type="submit" className="primary safe">
          {t("snippets.save")}
        </button>
      </div>
    </form>
  );
}
