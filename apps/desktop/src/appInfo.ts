/**
 * Build-time app info (F034). The version comes from src-tauri/tauri.conf.json, which is bundled as a string by
 * Vite's `?raw` import, so no Tauri API call or `core:app:*` permission is needed and it also works in a plain browser.
 */
import confRaw from "../src-tauri/tauri.conf.json?raw";

/** `version` from a tauri.conf.json source; `"unknown"` when it is missing, empty or not valid JSON. */
export function parseAppVersion(raw: string): string {
  try {
    const conf = JSON.parse(raw) as { version?: unknown } | null;
    const v = conf?.version;
    return typeof v === "string" && v.trim() !== "" ? v.trim() : "unknown";
  } catch {
    return "unknown";
  }
}

export const APP_VERSION: string = parseAppVersion(confRaw);
