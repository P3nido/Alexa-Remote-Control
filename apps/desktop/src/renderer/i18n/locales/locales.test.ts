import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { I18N_EN, I18N_KEYS, SUPPORTED_LOCALES } from "@remoterelay/shared";

const LOCALES_DIR = path.dirname(fileURLToPath(import.meta.url));
const PLACEHOLDER_PATTERN = /\{([A-Za-z0-9_]+)\}/g;

function placeholdersOf(text: string): string[] {
  const names = new Set<string>();
  for (const match of text.matchAll(PLACEHOLDER_PATTERN)) {
    names.add(match[1] ?? "");
  }
  return [...names].sort();
}

function loadLocale(locale: string): Record<string, unknown> {
  const raw = readFileSync(path.join(LOCALES_DIR, `${locale}.json`), "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${locale}.json must be a flat JSON object`);
  }
  return parsed as Record<string, unknown>;
}

const TRANSLATED_LOCALES = SUPPORTED_LOCALES.filter((locale) => locale !== "en");

describe("i18n locale files", () => {
  it.each(TRANSLATED_LOCALES)("%s.json has exactly the English catalog keys in order", (locale) => {
    const catalog = loadLocale(locale);
    expect(Object.keys(catalog)).toEqual(I18N_KEYS);
  });

  it.each(TRANSLATED_LOCALES)("%s.json values are non-empty strings", (locale) => {
    const catalog = loadLocale(locale);
    for (const key of I18N_KEYS) {
      const value = catalog[key];
      expect(typeof value, `${locale}:${key}`).toBe("string");
      expect((value as string).trim().length, `${locale}:${key}`).toBeGreaterThan(0);
    }
  });

  it.each(TRANSLATED_LOCALES)("%s.json keeps placeholders identical to English", (locale) => {
    const catalog = loadLocale(locale);
    for (const key of I18N_KEYS) {
      const english = I18N_EN[key];
      const translated = String(catalog[key]);
      expect(placeholdersOf(translated), `${locale}:${key}`).toEqual(placeholdersOf(english));
    }
  });
});
