import type { TFunction } from "i18next";
import { isAppError } from "./api";

type Hint = "refused" | "dns" | "unreachable" | "timeout" | "inUse" | "denied";

/** Common system errors in a detail, so the message can say what to try. */
const HINTS: [RegExp, Hint][] = [
  [/os error 10061|connection refused|actively refused/i, "refused"],
  [/os error 11001|os error 11004|no such host|failed to lookup|name or service not known/i, "dns"],
  [/os error 1005[01]|os error 10065|network is unreachable|no route to host/i, "unreachable"],
  [/os error 10060|timed out/i, "timeout"],
  [/os error 10048|address already in use|only one usage of each socket address/i, "inUse"],
  [/os error 10013|os error 5\b|access is denied|permission denied/i, "denied"],
];

export function errorHint(detail: string | null | undefined): Hint | null {
  if (!detail) return null;
  return HINTS.find(([re]) => re.test(detail))?.[1] ?? null;
}

/** A translated, user-facing message for a backend or unexpected error. */
export function describeError(t: TFunction, e: unknown): string {
  if (isAppError(e)) {
    const base = t(`errors.${e.code}`, { defaultValue: t("errors.unknown") });
    const hint = errorHint(e.detail);
    const withHint = hint ? `${base} ${t(`errorHints.${hint}`)}` : base;
    return e.detail ? `${withHint} (${e.detail})` : withHint;
  }
  return t("errors.unknown");
}
