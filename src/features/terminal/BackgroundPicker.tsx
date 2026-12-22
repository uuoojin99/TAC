import { useTranslation } from "react-i18next";
import { BACKGROUNDS, isHexColor } from "./themes";

interface Props {
  /** `null`: no color of its own (the default is used). */
  value: string | null;
  onChange: (color: string | null) => void;
  /** Label of the "no color" choice. */
  noneLabel: string;
  labelledBy?: string;
}

/** Preset backgrounds, any other color, or none. */
export function BackgroundPicker({ value, onChange, noneLabel, labelledBy }: Props) {
  const { t } = useTranslation();
  return (
    <div className="bg-picker" role="group" aria-labelledby={labelledBy}>
      <button
        type="button"
        className="swatch swatch-none"
        aria-pressed={value === null}
        aria-label={noneLabel}
        title={noneLabel}
        onClick={() => onChange(null)}
      />
      {BACKGROUNDS.map((c) => (
        <button
          key={c}
          type="button"
          className="swatch"
          aria-pressed={value === c}
          aria-label={c}
          title={c}
          style={{ background: c }}
          onClick={() => onChange(c)}
        />
      ))}
      <input
        type="color"
        className="color-input"
        aria-label={t("terminalColor.custom")}
        title={t("terminalColor.custom")}
        value={isHexColor(value) ? value : "#0f172a"}
        onChange={(e) => onChange(e.target.value.toLowerCase())}
      />
    </div>
  );
}
