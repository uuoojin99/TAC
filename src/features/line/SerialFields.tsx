import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { describeError } from "../terminal/errors";
import { BAUD_RATES, lineApi, type PortInfo, type SerialSettings } from "./api";

interface Props {
  value: SerialSettings;
  onChange: (next: SerialSettings) => void;
}

/** Port, speed and line settings for a serial session. */
export function SerialFields({ value, onChange }: Props) {
  const { t } = useTranslation();
  const id = useId();
  const [ports, setPorts] = useState<PortInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof SerialSettings>(key: K, v: SerialSettings[K]) =>
    onChange({ ...value, [key]: v });

  const load = () =>
    lineApi
      .listPorts()
      .then((list) => {
        setError(null);
        setPorts(list);
      })
      .catch((e: unknown) => setError(describeError(t, e)));
  const refresh = () => void load();
  // List the ports once when the form opens.
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <>
      <div className="ssh-row">
        <label className="ssh-field grow">
          <span>{t("line.port")}</span>
          <input
            value={value.port}
            onChange={(e) => set("port", e.target.value.trim().toUpperCase())}
            list={`${id}-ports`}
            placeholder="COM3"
            spellCheck={false}
          />
          <datalist id={`${id}-ports`}>
            {(ports ?? []).map((p) => (
              <option key={p.name} value={p.name}>
                {p.description ?? p.name}
              </option>
            ))}
          </datalist>
        </label>
        <button type="button" className="ssh-browse" onClick={refresh}>
          {t("line.refreshPorts")}
        </button>
        <label className="ssh-field">
          <span>{t("line.baud")}</span>
          <select value={value.baud} onChange={(e) => set("baud", Number(e.target.value))}>
            {BAUD_RATES.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
        </label>
      </div>
      {ports && ports.length === 0 && <p className="ssh-hint">{t("line.noPorts")}</p>}
      {error && <p className="ssh-error">{error}</p>}
      <details className="session-more">
        <summary>{t("line.portSettings")}</summary>
        <div className="ssh-row">
          <label className="ssh-field">
            <span>{t("line.dataBits")}</span>
            <select
              value={value.dataBits}
              onChange={(e) => set("dataBits", Number(e.target.value))}
            >
              {[8, 7, 6, 5].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <label className="ssh-field">
            <span>{t("line.parity")}</span>
            <select
              value={value.parity}
              onChange={(e) => set("parity", e.target.value as SerialSettings["parity"])}
            >
              {(["none", "odd", "even"] as const).map((p) => (
                <option key={p} value={p}>
                  {t(`line.parities.${p}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="ssh-field">
            <span>{t("line.stopBits")}</span>
            <select
              value={value.stopBits}
              onChange={(e) => set("stopBits", Number(e.target.value))}
            >
              <option value={1}>1</option>
              <option value={2}>2</option>
            </select>
          </label>
          <label className="ssh-field">
            <span>{t("line.flow")}</span>
            <select
              value={value.flow}
              onChange={(e) => set("flow", e.target.value as SerialSettings["flow"])}
            >
              {(["none", "software", "hardware"] as const).map((f) => (
                <option key={f} value={f}>
                  {t(`line.flows.${f}`)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="ssh-row">
          <label className="ssh-field">
            <span>{t("line.sendNewline")}</span>
            <select
              value={value.sendNewline}
              onChange={(e) => set("sendNewline", e.target.value as SerialSettings["sendNewline"])}
            >
              <option value="cr">CR</option>
              <option value="lf">LF</option>
              <option value="crLf">CR LF</option>
            </select>
          </label>
          <label className="vault-check">
            <input
              type="checkbox"
              checked={value.lfToCrlf}
              onChange={(e) => set("lfToCrlf", e.target.checked)}
            />
            {t("line.lfToCrlf")}
          </label>
        </div>
      </details>
    </>
  );
}
