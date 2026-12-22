import { ftpLabel } from "../files/api";
import { serialLabel, telnetLabel } from "../line/api";
import type { SessionTarget } from "../workspace/model";
import type { SavedSession, SavedTarget } from "./api";

export function targetText(t: SavedTarget): string {
  if (t.kind === "local") return t.shellId;
  if (t.kind === "telnet") return telnetLabel(t);
  if (t.kind === "serial") return serialLabel(t);
  if (t.kind === "ftp") return ftpLabel(t);
  return t.port === 22 ? `${t.user}@${t.host}` : `${t.user}@${t.host}:${t.port}`;
}

/**
 * Fuzzy score of `query` in `text`: every query character must appear in
 * order. Higher is better; `null` means no match. Consecutive characters and
 * matches at word starts score more.
 */
export function fuzzyScore(query: string, text: string): number | null {
  const q = query.toLowerCase();
  const s = text.toLowerCase();
  if (!q) return 0;
  let score = 0;
  let qi = 0;
  let prev = -2;
  for (let i = 0; i < s.length && qi < q.length; i++) {
    if (s[i] !== q[qi]) continue;
    score += 1;
    if (i === prev + 1) score += 3;
    if (i === 0 || /[\s@._/:-]/.test(s[i - 1]!)) score += 2;
    prev = i;
    qi++;
  }
  if (qi < q.length) return null;
  // Prefer shorter texts for the same matches.
  return score - s.length * 0.01;
}

/**
 * Sessions matching every word of `query`, best first. A word starting with
 * `#` must match a tag.
 */
export function searchSessions(sessions: SavedSession[], query: string): SavedSession[] {
  const words = query.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return sessions;
  const scored: { s: SavedSession; score: number }[] = [];
  for (const s of sessions) {
    let total = 0;
    let ok = true;
    for (const w of words) {
      let best: number | null = null;
      if (w.startsWith("#")) {
        const tag = w.slice(1).toLowerCase();
        if (s.tags.some((x) => x.toLowerCase().includes(tag))) best = 5;
      } else {
        for (const field of [s.name, targetText(s.target), s.folder, ...s.tags]) {
          const sc = fuzzyScore(w, field);
          if (sc !== null && (best === null || sc > best)) best = sc;
        }
      }
      if (best === null) {
        ok = false;
        break;
      }
      total += best;
    }
    if (ok) scored.push({ s, score: total });
  }
  return scored.sort((a, b) => b.score - a.score).map((x) => x.s);
}

/** What a tab opens for a saved session or a recent connection. */
export function toSessionTarget(s: SavedSession): SessionTarget {
  const noHistory = s.noHistory || undefined;
  return s.target.kind === "local"
    ? { ...s.target, name: s.name, noHistory }
    : { ...s.target, sessionId: s.id, name: s.name, noHistory };
}

export function fromRecent(t: SavedTarget): SessionTarget {
  return { ...t };
}
