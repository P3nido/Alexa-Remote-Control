import { useMemo } from "react";
import { createTranslator, type Translator } from "./translator.js";

/** Returns a translator for `language` (normally `config.daemonSettings.language`). */
export function useI18n(language: string | null | undefined): Translator {
  return useMemo(() => createTranslator(language), [language]);
}
