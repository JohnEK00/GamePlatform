// F040 section 0.7: Mute post / Unmute post on the permalink. ASCII only.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "../api/client";
import type { MuteState } from "../api/types";
import { useNotifications } from "../context/notifications";
import { MutePostButton } from "../components/MutePostButton";
import { WebGameProviders } from "../WebGameApp";
import { me } from "./notifFixtures";

function Bell() {
  const n = useNotifications();
  return <output data-testid="unread">{n.unread}</output>;
}

const MUTED_TOAST = "Post muted. Replies, hearts and mentions in it won't notify you.";

async function setup(opts: { muted?: boolean | undefined; signedIn?: boolean; mute?: () => Promise<MuteState>; unmute?: () => Promise<MuteState> } = {}) {
  if (opts.signedIn !== false) localStorage.setItem("webgame.token", "tok");
  const client = new ApiClient({ baseUrl: "http://api.test" });
  vi.spyOn(client, "me").mockResolvedValue(me);
  vi.spyOn(client, "listMyFavorites").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 100 });
  vi.spyOn(client, "unreadNotificationCount").mockResolvedValue({ unread: 9, latestAt: "2026-11-15T11:00:00.000Z", pollAfterSecs: 60 });
  const mute = vi.spyOn(client, "mutePost").mockImplementation(opts.mute ?? (async () => ({ muted: true, unread: 4 })));
  const unmute = vi.spyOn(client, "unmutePost").mockImplementation(opts.unmute ?? (async () => ({ muted: false, unread: 4 })));
  const muted = "muted" in opts ? opts.muted : false;
  render(
    <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={client}>
      <MemoryRouter>
        <MutePostButton postId="p1" muted={muted} authorName="Kai" />
        <Bell />
      </MemoryRouter>
    </WebGameProviders>,
  );
  await act(async () => {});
  await act(async () => {});
  return { mute, unmute };
}

const btn = () => document.querySelector<HTMLButtonElement>("button.pf-post__mute");

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("MutePostButton (F040 section 0.7)", () => {
  it("hidden signed out", async () => {
    await setup({ signedIn: false });
    expect(btn()).toBeNull();
  });

  it("hidden when notificationsMuted is absent", async () => {
    await setup({ muted: undefined });
    expect(btn()).toBeNull();
  });

  it("markup: ghost small, visible text and an aria-label that starts with it; no aria-pressed", async () => {
    await setup();
    const b = screen.getByRole("button", { name: "Mute post by Kai" });
    expect(b).toBe(btn());
    expect(b.textContent).toBe("Mute post");
    expect(b.className).toContain("pf-btn pf-btn--ghost pf-btn--sm pf-post__mute");
    expect(b.hasAttribute("aria-pressed")).toBe(false);
  });

  it("mutes optimistically, adopts the unread count and offers Undo", async () => {
    let resolve!: (s: MuteState) => void;
    const { mute, unmute } = await setup({ mute: () => new Promise((r) => (resolve = r)) });
    expect(screen.getByTestId("unread").textContent).toBe("9");
    fireEvent.click(btn()!);
    expect(mute).toHaveBeenCalledWith("p1");
    expect(btn()!.textContent).toBe("Unmute post");
    expect(btn()!.getAttribute("aria-label")).toBe("Unmute post by Kai");
    await act(async () => resolve({ muted: true, unread: 4 }));
    expect(screen.getByTestId("unread").textContent).toBe("4");
    expect(await screen.findByText(MUTED_TOAST)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(unmute).toHaveBeenCalledWith("p1"));
    await waitFor(() => expect(btn()!.textContent).toBe("Mute post"));
    expect(await screen.findByText("Post unmuted.")).toBeTruthy();
  });

  it("unmutes from the muted state", async () => {
    const { unmute } = await setup({ muted: true });
    expect(btn()!.textContent).toBe("Unmute post");
    fireEvent.click(btn()!);
    expect(unmute).toHaveBeenCalledWith("p1");
    expect(await screen.findByText("Post unmuted.")).toBeTruthy();
    expect(btn()!.textContent).toBe("Mute post");
    expect(btn()!.getAttribute("aria-label")).toBe("Mute post by Kai");
  });

  it("reverts on error with Couldn't mute notifications and the server message", async () => {
    const cap = "You can mute at most 500 games, threads and posts; unmute some in Settings";
    await setup({ mute: async () => Promise.reject(new ApiError("validation", cap, 422)) });
    fireEvent.click(btn()!);
    expect(await screen.findByText("Couldn't mute notifications")).toBeTruthy();
    expect(screen.getByText(cap)).toBeTruthy();
    expect(btn()!.textContent).toBe("Mute post");
    expect(screen.getByTestId("unread").textContent).toBe("9");
  });

  it("an unmute error says Couldn't unmute notifications", async () => {
    await setup({ muted: true, unmute: async () => Promise.reject(new ApiError("internal", "Boom", 500)) });
    fireEvent.click(btn()!);
    expect(await screen.findByText("Couldn't unmute notifications")).toBeTruthy();
    expect(btn()!.textContent).toBe("Unmute post");
  });
});
