/** Locale catalogs bundled at build time from ./locales/<locale>.json (the "en" master lives in @remoterelay/shared). */
export type RawCatalog = Readonly<Record<string, string>>;

const modules = import.meta.glob<RawCatalog>("./locales/*.json", { eager: true, import: "default" });

function buildCatalogs(): Record<string, RawCatalog> {
  const result: Record<string, RawCatalog> = {};
  for (const [path, catalog] of Object.entries(modules)) {
    const match = /\/([^/]+)\.json$/.exec(path);
    const locale = match?.[1];
    if (locale !== undefined) {
      result[locale] = catalog;
    }
  }
  return result;
}

export const BUNDLED_CATALOGS: Readonly<Record<string, RawCatalog>> = buildCatalogs();
