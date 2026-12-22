import type { Terminal } from "@xterm/xterm";

/**
 * Follows the command line being typed, by reading what the terminal shows
 * from where typing started (the end of the prompt) to the cursor. This
 * sees the shell's own completion and history recall. Nothing is kept for a
 * password prompt or when typing is not echoed.
 */
export class CommandLine {
  private start: { x: number; y: number } | null = null;
  private typed = false;

  constructor(private term: Terminal) {}

  /** Call with each piece of user input, before it is sent. Returns a finished command, if any. */
  input(data: string): string | null {
    const buf = this.term.buffer.active;
    if (buf.type === "alternate") {
      this.reset();
      return null;
    }
    if (data.includes("\x03") || data.includes("\x04")) {
      this.reset();
      return null;
    }
    if (data.includes("\r") || data.includes("\n")) {
      const command = this.typed ? this.current() : null;
      const secret = this.isSecretPrompt();
      this.reset();
      if (!command || secret) return null;
      return command;
    }
    if (!this.start) this.start = { x: buf.cursorX, y: buf.baseY + buf.cursorY };
    this.typed = true;
    return null;
  }

  reset() {
    this.start = null;
    this.typed = false;
  }

  /** The text from the prompt's end to the end of the line, or null when not typing. */
  current(): string | null {
    const s = this.start;
    if (!s) return null;
    const buf = this.term.buffer.active;
    let y = s.y;
    let line = buf.getLine(y);
    if (!line) return null;
    let text = line.translateToString(true, s.x);
    for (y = s.y + 1; ; y++) {
      line = buf.getLine(y);
      if (!line || !line.isWrapped) break;
      text += line.translateToString(true);
    }
    return text.replace(/\s+$/, "");
  }

  /** Whether the cursor is at the end of what was typed (where a suggestion can go). */
  atEnd(): boolean {
    const s = this.start;
    if (!s) return false;
    const buf = this.term.buffer.active;
    const line = buf.getLine(buf.baseY + buf.cursorY);
    if (!line) return false;
    return line.translateToString(true).length <= buf.cursorX;
  }

  private isSecretPrompt(): boolean {
    const s = this.start;
    if (!s) return false;
    const line = this.term.buffer.active.getLine(s.y);
    const prompt = line ? line.translateToString(true, 0, s.x) : "";
    return SECRET_PROMPT.test(prompt);
  }
}

/** Prompts that ask for a secret. Their answers are never recorded. */
export const SECRET_PROMPT =
  /(password|passphrase|passcode|pin|token|secret|암호|비밀번호|패스워드)[^\n]*[:：]\s*$/i;
