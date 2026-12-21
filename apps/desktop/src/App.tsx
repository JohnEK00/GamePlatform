import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { HashRouter } from "react-router-dom";
import { WebGameProviders, WebGameRoutes, type WebGameConfig } from "@webgame/ui";
import { DesktopAbout } from "./DesktopAbout";
import { MenuStatusToasts } from "./MenuStatus";
import { OfflineBanner } from "./OfflineBanner";
import { installNativeIntegrations } from "./nativeMenu";
import { OsNotificationSetting } from "./OsNotificationSetting";
import { isTauri, openLocalProject, osNotifications, pickFile, reloadLocalProject, saveFile } from "./platform";
import { DEFAULT_SERVER, readSavedServer, saveServer } from "./server";
import { ServerContext, type ServerState } from "./ServerContext";
import { ServerSettings } from "./ServerForm";

export function App() {
  const [saved, setSaved] = useState<string | null>(() => readSavedServer());
  const server = saved ?? DEFAULT_SERVER;

  const setServer = useCallback((url: string | null) => {
    saveServer(url);
    setSaved(url);
  }, []);

  const serverState = useMemo<ServerState>(() => ({ server, isDefault: saved === null, setServer }), [server, saved, setServer]);

  const config = useMemo<WebGameConfig>(() => {
    // Structural `aboutExtra` (F034): compiles against @webgame/ui builds with or without
    // `PlatformConfig.aboutExtra`; older builds simply ignore the field.
    const platform: NonNullable<WebGameConfig["platform"]> & { aboutExtra?: ReactNode } = {
      name: "Desktop",
      pickFile,
      extraSettings: (
        <>
          <ServerSettings />
          <OsNotificationSetting />
        </>
      ),
      // /about's "This app" section: version and server. Also in a plain browser (text and a link only).
      aboutExtra: <DesktopAbout />,
      // Desktop only: in a plain browser the Studio uses <input webkitdirectory> and <a download>.
      // osNotifications.isEnabled() is false in a plain browser and the setting renders nothing there.
      ...(isTauri() ? { openLocalProject, reloadLocalProject, saveFile, osNotifications } : {}),
    };
    return { apiBaseUrl: server, routerMode: "hash", platform };
  }, [server]);

  // Native menu events + F11 (no-op in a plain browser).
  useEffect(() => installNativeIntegrations(), []);

  return (
    <ServerContext.Provider value={serverState}>
      <OfflineBanner key={`banner:${server}`} />
      {/* key: switching servers re-mounts the whole app (fresh API client, auth state, caches).
          Sibling keys must differ (review 10). */}
      {/* What <WebGameApp> renders (providers + hash router + routes), plus MenuStatusToasts, which needs the
          @webgame/ui ToastProvider for the native menu's "Open a game first" (review 17, D3). */}
      <WebGameProviders key={`app:${server}`} config={config}>
        <MenuStatusToasts />
        <HashRouter>
          <WebGameRoutes />
        </HashRouter>
      </WebGameProviders>
    </ServerContext.Provider>
  );
}
