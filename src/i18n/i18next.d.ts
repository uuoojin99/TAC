import "i18next";
import type ko from "./locales/ko.json";

// Type-checks translation keys against the Korean resource file.
declare module "i18next" {
  interface CustomTypeOptions {
    defaultNS: "translation";
    resources: { translation: typeof ko };
  }
}
