import { describe, expect, it } from "vitest";
import { I18N_EN } from "@remoterelay/shared";
import { createTranslator, resolveLocale } from "./translator.js";

describe("translator", () => {
  it("resolves locales case-insensitively with language-prefix fallback", () => {
    expect(resolveLocale("pt-br")).toBe("pt-BR");
    expect(resolveLocale("fr-CA")).toBe("fr");
    expect(resolveLocale("xx")).toBe("en");
    expect(resolveLocale(undefined)).toBe("en");
  });

  it("falls back locale -> en -> key", () => {
    const { t } = createTranslator("de", { de: { "nav.dashboard": "Übersicht" } });
    expect(t("nav.dashboard")).toBe("Übersicht");
    expect(t("nav.settings")).toBe(I18N_EN["nav.settings"]);
    const unknownKey = "does.not.exist" as unknown as Parameters<typeof t>[0];
    expect(t(unknownKey)).toBe("does.not.exist");
  });

  it("uses english when the locale has no catalog", () => {
    expect(createTranslator("ca", {}).t("common.save")).toBe("Save");
  });

  it("substitutes placeholders and leaves unknown ones", () => {
    const { t } = createTranslator("en", {});
    expect(t("account.signedInAs", { email: "a@b.test" })).toBe("Signed in as a@b.test");
    expect(t("account.deviceCode", { code: "X" })).toBe("Enter code X at {url}");
    expect(t("computers.activeWindow", { active: 1, max: 3 })).toBe("1 of 3 computers active on your plan");
  });
});
