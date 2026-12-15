import {
  DEFAULT_LOCALE,
  I18N_EN,
  SUPPORTED_LOCALES,
  formatMessage,
  type I18nKey,
  type SupportedLocale,
} from "@remoterelay/shared";
import type { Translate } from "../app/tab-props.js";
import { BUNDLED_CATALOGS, type RawCatalog } from "./catalogs.js";

export interface Translator {
  locale: SupportedLocale;
  t: Translate;
}

/** Maps any string to a supported locale (case-insensitive, then language prefix), else the default. */
export function resolveLocale(input: string | null | undefined): SupportedLocale {
  if (!input) {
    return DEFAULT_LOCALE;
  }
  const lower = input.toLowerCase();
  const exact = SUPPORTED_LOCALES.find((locale) => locale.toLowerCase() === lower);
  if (exact) {
    return exact;
  }
  const prefix = lower.split("-")[0];
  const byPrefix = SUPPORTED_LOCALES.find((locale) => locale.toLowerCase() === prefix);
  return byPrefix ?? DEFAULT_LOCALE;
}

/**
 * Fallback order: requested locale -> "en" -> the key itself.
 * `catalogs` is injectable for tests; defaults to the bundled JSON locale files.
 */
export function createTranslator(
  locale: string | null | undefined,
  catalogs: Readonly<Record<string, RawCatalog>> = BUNDLED_CATALOGS,
): Translator {
  const resolved = resolveLocale(locale);
  const localized: RawCatalog = catalogs[resolved] ?? {};
  const t: Translate = (key: I18nKey, params) => {
    const template = localized[key] ?? I18N_EN[key] ?? key;
    return formatMessage(template, params);
  };
  return { locale: resolved, t };
}
