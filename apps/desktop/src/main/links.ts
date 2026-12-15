import type { MobilePlatform } from "@remoterelay/shared";

/** Only http(s) URLs may ever be handed to the OS shell. */
export function isSafeExternalUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function trimBase(apiBaseUrl: string): string {
  return apiBaseUrl.replace(/\/+$/, "");
}

export const externalLinks = {
  billing: (apiBaseUrl: string): string => `${trimBase(apiBaseUrl)}/billing`,
  pricing: (apiBaseUrl: string): string => `${trimBase(apiBaseUrl)}/pricing`,
  legal: (apiBaseUrl: string, sectionId?: string): string => {
    const section = sectionId?.trim();
    return `${trimBase(apiBaseUrl)}/legal${section ? `#${encodeURIComponent(section)}` : ""}`;
  },
  mobileApp: (apiBaseUrl: string, platform: MobilePlatform): string => `${trimBase(apiBaseUrl)}/apps/${platform}`,
} as const;

/** Extension stores opened by `openMeetingStore` (generic landing pages, no product ids are assumed). */
export const MEETING_STORE_URLS = {
  chrome: "https://chromewebstore.google.com/",
  firefox: "https://addons.mozilla.org/",
  edge: "https://microsoftedge.microsoft.com/addons/",
} as const;
