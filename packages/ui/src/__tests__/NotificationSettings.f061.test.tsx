// F061 section 0.5: the `My games picked for the home page` switch. Kept ASCII-only.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import type { NotificationSettings } from "../api/types";
import { NOTIFICATION_SETTING_FIELDS } from "../components/NotificationSettings";
import { SettingsPage } from "../pages/SettingsPage";
import { WebGameProviders } from "../WebGameApp";
import { me } from "./notifFixtures";

const F046: NotificationSettings = {
  comments: true,
  replies: true,
  hearts: true,
  follows: true,
  newGames: true,
  pins: true,
  collections: true,
  screenshots: true,
  postReplies: true,
  postHearts: true,
  mentions: true,
};
const F061: NotificationSettings = { ...F046, homePicks: true };

const NAME = "My games picked for the home page";
const HINT = "An admin features a game you made on the home page.";
const HOME_PICKS = { key: "homePicks", label: NAME, hint: HINT };

async function setup(settings: NotificationSettings) {
  localStorage.setItem("webgame.token", "tok");
  const client = new ApiClient({ baseUrl: "http://api.test" });
  vi.spyOn(client, "me").mockResolvedValue(me);
  vi.spyOn(client, "listMyFavorites").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 100 });
  vi.spyOn(client, "unreadNotificationCount").mockResolvedValue({ unread: 0, latestAt: null, pollAfterSecs: 60 });
  vi.spyOn(client, "getNotificationSettings").mockResolvedValue(settings);
  vi.spyOn(client, "listNotificationMutes").mockResolvedValue({ items: [], total: 0 });
  const put = vi.spyOn(client, "updateNotificationSettings").mockImplementation(async (p) => ({ ...settings, ...p }));
  render(
    <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={client}>
      <MemoryRouter initialEntries={["/settings"]}>
        <SettingsPage />
      </MemoryRouter>
    </WebGameProviders>,
  );
  await act(async () => {});
  return { put };
}

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("Settings -> Notifications (F061)", () => {
  it("the field comes right after collections, verbatim", () => {
    const keys = NOTIFICATION_SETTING_FIELDS.map((f) => f.key);
    expect(keys.filter((k) => k === "homePicks")).toHaveLength(1);
    expect(NOTIFICATION_SETTING_FIELDS[keys.indexOf("collections") + 1]).toEqual(HOME_PICKS);
  });

  it("shows the switch right after My games added to collections, with label and hint verbatim", async () => {
    await setup(F061);
    const sw = (await screen.findByRole("checkbox", { name: NAME })) as HTMLInputElement;
    expect(sw.checked).toBe(true);
    expect(document.getElementById("pf-notif-set-homePicks-label")!.textContent).toBe(NAME);
    expect(document.getElementById("pf-notif-set-homePicks-hint")!.textContent).toBe(HINT);
    expect(sw.getAttribute("aria-describedby")).toBe("pf-notif-set-homePicks-hint");
    const labels = Array.from(document.querySelectorAll(".pf-notif-settings__list .pf-switch strong")).map((e) => e.textContent);
    expect(labels[labels.indexOf("My games added to collections") + 1]).toBe(NAME);
    expect(labels[labels.indexOf(NAME) + 1]).toBe("Screenshots of my games");
  });

  it("a toggle sends a partial PUT { homePicks: false }", async () => {
    const { put } = await setup(F061);
    const sw = (await screen.findByRole("checkbox", { name: NAME })) as HTMLInputElement;
    fireEvent.click(sw);
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(put).toHaveBeenCalledWith({ homePicks: false });
    await waitFor(() => expect(sw.checked).toBe(false));
  });

  it("is absent when the server omits the field (older servers)", async () => {
    await setup(F046);
    await screen.findByRole("checkbox", { name: "My games added to collections" });
    expect(screen.queryByRole("checkbox", { name: NAME })).toBeNull();
    expect(screen.queryByText(HINT)).toBeNull();
  });
});
