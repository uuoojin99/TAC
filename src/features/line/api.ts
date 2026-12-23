import { Channel, invoke } from "@tauri-apps/api/core";
import { toBytes, type RawOutput, type SessionEvent } from "../terminal/api";

export interface TelnetTarget {
  host: string;
  port: number;
}

export type Parity = "none" | "odd" | "even";
export type Flow = "none" | "software" | "hardware";
export type Newline = "cr" | "lf" | "crLf";

/** Same shape as the Rust `SerialSettings`. */
export interface SerialSettings {
  port: string;
  baud: number;
  dataBits: number;
  parity: Parity;
  stopBits: number;
  flow: Flow;
  sendNewline: Newline;
  lfToCrlf: boolean;
}

export interface PortInfo {
  name: string;
  description?: string;
}

export const BAUD_RATES = [
  300, 1200, 2400, 4800, 9600, 14400, 19200, 38400, 57600, 115200, 230400, 460800, 921600, 1000000,
  2000000, 3000000,
] as const;

export const DEFAULT_SERIAL: SerialSettings = {
  port: "COM1",
  baud: 115200,
  dataBits: 8,
  parity: "none",
  stopBits: 1,
  flow: "none",
  sendNewline: "cr",
  lfToCrlf: false,
};

export function serialLabel(s: SerialSettings): string {
  const parity = s.parity === "none" ? "N" : s.parity === "odd" ? "O" : "E";
  return `${s.port} ${s.baud} ${s.dataBits}${parity}${s.stopBits}`;
}

export function telnetLabel(t: TelnetTarget): string {
  return t.port === 23 ? `telnet ${t.host}` : `telnet ${t.host}:${t.port}`;
}

export const lineApi = {
  telnetOpen(
    target: TelnetTarget & { sessionId?: string; encoding?: string },
    cols: number,
    rows: number,
    onData: (bytes: Uint8Array) => void,
    onEvent: (event: SessionEvent) => void,
  ): Promise<number> {
    return invoke<number>("telnet_open", {
      sessionId: target.sessionId ?? null,
      host: target.host,
      port: target.port,
      cols,
      rows,
      encoding: target.encoding ?? null,
      onData: new Channel<RawOutput>((m) => onData(toBytes(m))),
      onEvent: new Channel<SessionEvent>(onEvent),
    });
  },

  serialOpen(
    settings: SerialSettings & { sessionId?: string; encoding?: string },
    onData: (bytes: Uint8Array) => void,
    onEvent: (event: SessionEvent) => void,
  ): Promise<number> {
    const { sessionId, encoding, ...rest } = settings as SerialSettings & {
      sessionId?: string;
      encoding?: string;
      kind?: string;
      name?: string;
    };
    const clean: SerialSettings = {
      port: rest.port,
      baud: rest.baud,
      dataBits: rest.dataBits,
      parity: rest.parity,
      stopBits: rest.stopBits,
      flow: rest.flow,
      sendNewline: rest.sendNewline,
      lfToCrlf: rest.lfToCrlf,
    };
    return invoke<number>("serial_open", {
      sessionId: sessionId ?? null,
      settings: clean,
      encoding: encoding ?? null,
      onData: new Channel<RawOutput>((m) => onData(toBytes(m))),
      onEvent: new Channel<SessionEvent>(onEvent),
    });
  },

  listPorts: () => invoke<PortInfo[]>("serial_list_ports"),
};

/** Same checks as the Rust side. */
export function serialProblem(s: SerialSettings): "line.invalidPort" | null {
  return /^(\\\\\.\\)?COM\d{1,3}$/.test(s.port) ? null : "line.invalidPort";
}
