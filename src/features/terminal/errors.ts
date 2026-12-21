import type { TFunction } from "i18next";
import { isAppError } from "./api";

/** A translated, user-facing message for a backend or unexpected error. */
export function describeError(t: TFunction, e: unknown): string {
  if (isAppError(e)) {
    const base = t(`errors.${e.code}`, { defaultValue: t("errors.unknown") });
    return e.detail ? `${base} (${e.detail})` : base;
  }
  return t("errors.unknown");
}
