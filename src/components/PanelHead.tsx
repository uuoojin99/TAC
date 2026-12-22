import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

/** Title row of a side panel: its name, optional icon buttons, and ×. */
export function PanelHead({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose?: () => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="panel-head">
      <span className="panel-title">{title}</span>
      <span className="panel-actions">
        {children}
        {onClose && (
          <button
            type="button"
            className="panel-close"
            aria-label={t("panel.close")}
            title={t("panel.close")}
            onClick={onClose}
          >
            ×
          </button>
        )}
      </span>
    </div>
  );
}
