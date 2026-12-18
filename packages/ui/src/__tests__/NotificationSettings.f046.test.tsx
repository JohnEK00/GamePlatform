// F046 section 0.5: the `Mentions of me` switch.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import type { NotificationSettings } from "../api/types";
import { NOTIFICATION_SETTING_FIELDS } from "../components/NotificationSettings";
import { SettingsPage } from "../pages/SettingsPage";
import { WebGameProviders } from "../WebGameApp";
import { me } from "./notifFixtures";

const F031: NotificationSettings = {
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
};
const F046: NotificationSettings = { ...F031, mentions: true };

const MENTIONS = { key: "mentions", label: "Mentions of me", hint: "Someone mentions your @username in a post, reply or comment." };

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

describe("Settings -> Notifications (F046)", () => {
  it("the field comes right after postHearts, verbatim", () => {
    const keys = NOTIFICATION_SETTING_FIELDS.map((f) => f.key);
    expect(NOTIFICATION_SETTING_FIELDS[keys.indexOf("postHearts") + 1]).toEqual(MENTIONS);
  });

  it("shows the switch after Hearts on my posts and saves it with a partial PUT", async () => {
    const { put } = await setup(F046);
    const sw = (await screen.findByRole("checkbox", { name: MENTIONS.label })) as HTMLInputElement;
    expect(sw.checked).toBe(true);
    expect(document.getElementById("pf-notif-set-mentions-hint")!.textContent).toBe(MENTIONS.hint);
    expect(sw.getAttribute("aria-describedby")).toBe("pf-notif-set-mentions-hint");
    const order = screen.getAllByRole("checkbox").map((c) => c.getAttribute("aria-labelledby"));
    expect(order[order.indexOf("pf-notif-set-postHearts-label") + 1]).toBe("pf-notif-set-mentions-label");
    await act(async () => {
      fireEvent.click(sw);
    });
    expect(put).toHaveBeenCalledWith({ mentions: false });
    expect(sw.checked).toBe(false);
  });

  it("is hidden when the server omits the field", async () => {
    await setup(F031);
    await screen.findByRole("checkbox", { name: "Hearts on my posts" });
    expect(screen.queryByRole("checkbox", { name: MENTIONS.label })).toBeNull();
  });
});
