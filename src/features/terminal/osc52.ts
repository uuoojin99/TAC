/**
 * OSC 52: a program on the server puts text on this PC's clipboard (Claude
 * Code, tmux and vim do this when you select or "copy" inside them, because
 * they capture the mouse). Only writes are allowed: a request to read the
 * clipboard (`?`) is ignored so a server can never see what you copied.
 */

/** Largest base64 payload accepted (about 1 MiB of text). */
export const MAX_OSC52 = 1_400_000;

/**
 * The text an `OSC 52 ; <targets> ; <base64>` sequence wants to copy, or
 * `null` for a read request, a clear, or anything malformed.
 */
export function parseOsc52(data: string): string | null {
  const semi = data.indexOf(";");
  if (semi < 0) return null;
  const targets = data.slice(0, semi);
  const payload = data.slice(semi + 1);
  if (!/^[cpqs0-7]*$/.test(targets)) return null;
  if (payload === "" || payload === "?" || payload.length > MAX_OSC52) return null;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(payload.replace(/\s/g, ""))) return null;
  try {
    const bin = atob(payload.replace(/\s/g, ""));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    // Decode as UTF-8 so Korean and emoji survive (not Latin-1).
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}
