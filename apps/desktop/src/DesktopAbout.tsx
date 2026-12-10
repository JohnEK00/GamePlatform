import { Link } from "react-router-dom";
import { APP_VERSION } from "./appInfo";
import { useServer } from "./ServerContext";

/**
 * F034: the body of `/about`'s "This app" section (`PlatformConfig.aboutExtra`): the desktop version from
 * tauri.conf.json and the configured API server, with a router link to Settings where the server is changed.
 * Rendered inside <WebGameApp> (its router) and <ServerContext.Provider>.
 */
export function DesktopAbout() {
  const { server } = useServer();
  return (
    <>
      <p>Pixelforge Arcade Desktop {APP_VERSION}</p>
      <p>
        Server: <code>{server}</code> · <Link to="/settings">Change in Settings</Link>
      </p>
    </>
  );
}
