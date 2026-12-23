// UI-POLISH-3 section 8: Save profile is aria-disabled (not disabled) while saving; a second submit is ignored. ASCII only.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "../api/client";
import type { User } from "../api/types";
import { SettingsPage } from "../pages/SettingsPage";
import { WebGameProviders } from "../WebGameApp";
import { deferred } from "./postReplyFixtures";

const me: User = {
  id: "u1",
  username: "mia",
  displayName: "Mia",
  avatarUrl: null,
  bio: "Hi",
  createdAt: "2026-01-01T00:00:00Z",
  role: "user",
  bannerUrl: null,
  links: [],
};

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("SettingsPage UI-POLISH-3: Save profile while saving", () => {
  it("aria-disabled, not disabled, focus kept, and no second request", async () => {
    localStorage.setItem("webgame.token", "tok");
    const client = new ApiClient({ baseUrl: "http://api.test" });
    vi.spyOn(client, "me").mockResolvedValue(me);
    vi.spyOn(client, "listMyFavorites").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 100 });
    vi.spyOn(client, "unreadNotificationCount").mockResolvedValue({ unread: 0, latestAt: null, pollAfterSecs: 60 });
    vi.spyOn(client, "getNotificationSettings").mockRejectedValue(new ApiError("not_found", "nope", 404));
    const d = deferred<User>();
    const updateMe = vi.spyOn(client, "updateMe").mockImplementation(() => d.promise);
    render(
      <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={client}>
        <MemoryRouter initialEntries={["/settings"]}>
          <SettingsPage />
        </MemoryRouter>
      </WebGameProviders>,
    );
    await screen.findByRole("heading", { name: "Settings" });
    await act(async () => {});

    const btn = screen.getByRole("button", { name: /Save profile/ }) as HTMLButtonElement;
    expect(btn.hasAttribute("aria-disabled")).toBe(false);
    btn.focus();
    await act(async () => {
      fireEvent.click(btn);
    });
    expect(updateMe).toHaveBeenCalledTimes(1);
    expect(btn.getAttribute("aria-disabled")).toBe("true");
    expect(btn.getAttribute("aria-busy")).toBe("true");
    expect(btn.disabled).toBe(false);
    expect(document.activeElement).toBe(btn);

    await act(async () => {
      fireEvent.click(btn);
    });
    await act(async () => {
      fireEvent.submit(btn.closest("form")!);
    });
    expect(updateMe).toHaveBeenCalledTimes(1);

    await act(async () => d.resolve({ ...me }));
    expect(btn.hasAttribute("aria-disabled")).toBe(false);
  });
});
