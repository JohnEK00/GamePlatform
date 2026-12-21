// F040 section 0.14: the postHearts hint covers reply hearts; the label and order are unchanged. ASCII only.
import { act, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import type { NotificationSettings } from "../api/types";
import { NOTIFICATION_SETTING_FIELDS } from "../components/NotificationSettings";
import { SettingsPage } from "../pages/SettingsPage";
import { WebGameProviders } from "../WebGameApp";
import { me } from "./notifFixtures";

const ALL: NotificationSettings = {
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

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("Settings -> Notifications (F040)", () => {
  it("the postHearts field: same label and position, the new hint", () => {
    const keys = NOTIFICATION_SETTING_FIELDS.map((f) => f.key);
    expect(keys.indexOf("postHearts")).toBe(keys.indexOf("postReplies") + 1);
    expect(keys.indexOf("mentions")).toBe(keys.indexOf("postHearts") + 1);
    expect(NOTIFICATION_SETTING_FIELDS.find((f) => f.key === "postHearts")).toEqual({
      key: "postHearts",
      label: "Hearts on my posts",
      hint: "Someone hearts a post or a post reply you wrote.",
    });
  });

  it("renders the hint under the switch", async () => {
    localStorage.setItem("webgame.token", "tok");
    const client = new ApiClient({ baseUrl: "http://api.test" });
    vi.spyOn(client, "me").mockResolvedValue(me);
    vi.spyOn(client, "listMyFavorites").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 100 });
    vi.spyOn(client, "unreadNotificationCount").mockResolvedValue({ unread: 0, latestAt: null, pollAfterSecs: 60 });
    vi.spyOn(client, "getNotificationSettings").mockResolvedValue(ALL);
    vi.spyOn(client, "listNotificationMutes").mockResolvedValue({ items: [], total: 0 });
    render(
      <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={client}>
        <MemoryRouter initialEntries={["/settings"]}>
          <SettingsPage />
        </MemoryRouter>
      </WebGameProviders>,
    );
    await act(async () => {});
    await screen.findByRole("checkbox", { name: "Hearts on my posts" });
    expect(document.getElementById("pf-notif-set-postHearts-hint")!.textContent).toBe("Someone hearts a post or a post reply you wrote.");
  });
});
