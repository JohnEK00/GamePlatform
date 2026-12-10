import { createContext, useContext, useMemo, type ReactNode } from "react";
import { ApiClient } from "../api/client";
import type { LocalProject } from "../studio/project";

/**
 * F007: native OS notifications provided by the host (desktop). The UI decides when and what to show
 * (window not focused, newer than the device watermark, summary text only); the host only displays.
 */
export type OsNotifications = {
  /** The user opted in on this device; checked before every use. */
  isEnabled(): boolean;
  /** Best effort; never rejects. */
  show(n: { title: string; body: string }): Promise<void>;
};

export type PlatformConfig = {
  /** Shown in the footer, e.g. "Desktop". */
  name?: string;
  /** Native file picker. `accept` is an <input accept> string, e.g. ".zip,application/zip". Return null if cancelled. */
  pickFile?: (accept: string) => Promise<File | null>;
  /** Extra content rendered at the bottom of the Settings page. */
  extraSettings?: ReactNode;
  /**
   * v2: open a local game folder in the Studio (desktop). Resolve with the project, or null if cancelled.
   * Without it the Studio falls back to <input webkitdirectory>.
   * F013: may include `localFolder: { id, name }` (an opaque, session-scoped handle) so the Studio can offer
   * "Reload folder" through `reloadLocalProject`.
   */
  openLocalProject?: () => Promise<LocalProject | null>;
  /**
   * F013: re-read a folder picked earlier in this session (no dialog, same limits and validation).
   * Rejects with an Error whose message says the folder is no longer available when the id is unknown or
   * the folder is gone; the Studio then hides "Reload folder".
   */
  reloadLocalProject?: (folderId: string) => Promise<LocalProject | null>;
  /**
   * v2: native "Save as" (desktop). Resolve true when saved, false when cancelled.
   * Without it the Studio's Export .zip falls back to an <a download> link.
   */
  saveFile?: (suggestedName: string, data: Blob) => Promise<boolean>;
  /** F007: OS notifications (desktop, opt-in per device). Absent on the web. */
  osNotifications?: OsNotifications;
  /** F034: extra content for /about's "This app" section (desktop: version and server). */
  aboutExtra?: ReactNode;
};

export type WebGameConfig = {
  /** API origin, e.g. "http://localhost:8080". Empty string = same origin. */
  apiBaseUrl: string;
  routerMode: "browser" | "hash";
  /** Optional router basename (browser mode). */
  basename?: string;
  platform?: PlatformConfig;
};

const ConfigContext = createContext<WebGameConfig | null>(null);
const ApiContext = createContext<ApiClient | null>(null);

export function ConfigProvider({
  config,
  client,
  children,
}: {
  config: WebGameConfig;
  /** Optionally inject a client (tests, custom fetch). */
  client?: ApiClient;
  children: ReactNode;
}) {
  const api = useMemo(() => client ?? new ApiClient({ baseUrl: config.apiBaseUrl }), [client, config.apiBaseUrl]);
  return (
    <ConfigContext.Provider value={config}>
      <ApiContext.Provider value={api}>{children}</ApiContext.Provider>
    </ConfigContext.Provider>
  );
}

export function useConfig(): WebGameConfig {
  const c = useContext(ConfigContext);
  if (!c) throw new Error("useConfig must be used inside <WebGameApp> / <WebGameProviders>");
  return c;
}

export function usePlatform(): PlatformConfig {
  return useConfig().platform ?? {};
}

/** The shared ApiClient (carries the current auth token). */
export function useApi(): ApiClient {
  const c = useContext(ApiContext);
  if (!c) throw new Error("useApi must be used inside <WebGameApp> / <WebGameProviders>");
  return c;
}

/** Resolve server-relative URLs (thumbnailUrl, avatarUrl, playUrl) against apiBaseUrl. */
export function useResolveUrl(): (path: string | null | undefined) => string | null {
  const api = useApi();
  return (p) => api.url(p);
}
