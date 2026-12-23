// Review 17 frontend findings: D2 (player toggles), D4 (Report submit), D5 (Studio toolbar), D6 (PageHeader on Feed,
// Creators and Notifications), D8 (Settings "On this page"), plus PostCard's aria-hidden Report flag.
// Note: this file is kept ASCII-only on purpose (non-ASCII characters are built with String.fromCodePoint).
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import type { NotificationSettings, Report, User } from "../api/types";
import { GamePlayer } from "../components/GamePlayer";
import { OnThisPage } from "../components/OnThisPage";
import { PostCard } from "../components/PostCard";
import { ReportDialog } from "../components/Report";
import { resetControlsStoreForTests } from "../controls";
import { CreatorsPage } from "../pages/CreatorsPage";
import { FeedPage } from "../pages/FeedPage";
import { NotificationsPage } from "../pages/NotificationsPage";
import { SETTINGS_SECTIONS, SettingsPage } from "../pages/SettingsPage";
import { StudioPage } from "../pages/StudioPage";
import { serializeProject, STUDIO_STORAGE_KEY } from "../studio/project";
import { WebGameProviders } from "../WebGameApp";
import { notif } from "./notifFixtures";
import { leoUser, miaUser, post } from "./postFixtures";
import { makeClient, renderWith } from "./postRender";
import { menuItem } from "./itemMenuHelpers";

const API = "http://api.test";
const FLAG = String.fromCodePoint(0x2691);

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  resetControlsStoreForTests();
  localStorage.clear();
});

describe("D2: player toggles keep one label and use aria-pressed", () => {
  async function setup() {
    const client = new ApiClient({ baseUrl: API });
    vi.spyOn(client, "recordPlay").mockResolvedValue({ plays: 1 });
    vi.spyOn(client, "listMyFavorites").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 100 });
    const utils = render(
      <WebGameProviders config={{ apiBaseUrl: API, routerMode: "browser" }} client={client}>
        <MemoryRouter>
          <GamePlayer game={{ id: "g1", title: "Pixel Peaks", width: 320, height: 180, playUrl: "/play/g1", version: 1 }} />
        </MemoryRouter>
      </WebGameProviders>,
    );
    await act(async () => {});
    return utils;
  }

  it("Mute: the name and title stay 'Mute'; pressed follows the state; the glyph is aria-hidden", async () => {
    await setup();
    const mute = screen.getByRole("button", { name: "Mute" });
    expect(mute.getAttribute("aria-pressed")).toBe("false");
    expect(mute.getAttribute("title")).toBe("Mute");
    expect(mute.querySelector("span")!.getAttribute("aria-hidden")).toBe("true");
    fireEvent.click(mute);
    expect(screen.getByRole("button", { name: "Mute" })).toBe(mute);
    expect(mute.getAttribute("aria-pressed")).toBe("true");
    expect(mute.getAttribute("title")).toBe("Mute");
    expect(screen.queryByRole("button", { name: /Unmute/ })).toBeNull();
    fireEvent.click(mute);
    expect(mute.getAttribute("aria-pressed")).toBe("false");
  });

  it("Fullscreen: the name and title stay 'Fullscreen'; pressed follows fullscreenchange", async () => {
    const { container } = await setup();
    const fs = screen.getByRole("button", { name: "Fullscreen" });
    expect(fs.getAttribute("aria-pressed")).toBe("false");
    expect(fs.getAttribute("title")).toBe("Fullscreen");
    expect(fs.querySelector("span")!.getAttribute("aria-hidden")).toBe("true");
    const wrap = container.querySelector(".pf-player")!;
    let current: Element | null = wrap;
    const desc = Object.getOwnPropertyDescriptor(document, "fullscreenElement");
    Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => current });
    try {
      act(() => {
        document.dispatchEvent(new Event("fullscreenchange"));
      });
      expect(fs.getAttribute("aria-pressed")).toBe("true");
      expect(fs.getAttribute("aria-label")).toBe("Fullscreen");
      expect(fs.getAttribute("title")).toBe("Fullscreen");
      expect(screen.queryByRole("button", { name: /Exit fullscreen/ })).toBeNull();
      current = null;
      act(() => {
        document.dispatchEvent(new Event("fullscreenchange"));
      });
      expect(fs.getAttribute("aria-pressed")).toBe("false");
    } finally {
      if (desc) Object.defineProperty(document, "fullscreenElement", desc);
      else delete (document as unknown as Record<string, unknown>).fullscreenElement;
    }
  });
});

describe("D4: the Report dialog submit is the primary variant", () => {
  async function open() {
    const client = makeClient(leoUser);
    let resolve: (r: Report) => void = () => {};
    const create = vi.spyOn(client, "createReport").mockImplementation(() => new Promise<Report>((r) => (resolve = r)));
    const onClose = vi.fn();
    await renderWith(client, <ReportDialog open targetType="game" targetId="g1" onClose={onClose} />, "/", leoUser);
    const dialog = screen.getByRole("dialog");
    return { create, onClose, dialog, resolve: (r: Report) => resolve(r) };
  }

  it("Send report is pf-btn--primary, never danger", async () => {
    const { dialog } = await open();
    const send = within(dialog).getByRole("button", { name: "Send report" });
    expect(send.className).toBe("pf-btn pf-btn--primary");
    expect(dialog.querySelector(".pf-btn--danger")).toBeNull();
  });

  it("while sending: aria-disabled (not disabled), a second submit and Cancel do nothing", async () => {
    const { dialog, create, onClose, resolve } = await open();
    const send = within(dialog).getByRole("button", { name: "Send report" }) as HTMLButtonElement;
    const cancel = within(dialog).getByRole("button", { name: "Cancel" }) as HTMLButtonElement;
    send.focus();
    await act(async () => fireEvent.submit(send.closest("form")!));
    expect(create).toHaveBeenCalledTimes(1);
    expect(send.disabled).toBe(false);
    expect(send.getAttribute("aria-disabled")).toBe("true");
    expect(cancel.disabled).toBe(false);
    expect(cancel.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(send);
    await act(async () => fireEvent.submit(send.closest("form")!));
    expect(create).toHaveBeenCalledTimes(1);
    fireEvent.click(cancel);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => resolve({} as Report));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("PostCard Report: no glyph in the name (F056: a menu item without the flag)", () => {
  it("the accessible name has no glyph, and the More actions item has no flag at all", async () => {
    const client = makeClient(leoUser);
    const { container } = await renderWith(client, <PostCard post={post("p1")} />, "/", leoUser);
    const btn = menuItem("More actions for post by Mia", /^Report post by /, container.querySelector<HTMLElement>("article.pf-post")!);
    expect(btn.getAttribute("aria-label")).toBe("Report post by Mia");
    expect(btn.querySelector('span[aria-hidden="true"]')).toBeNull();
    expect(btn.textContent).toBe("Report post");
    expect(btn.textContent).not.toContain(FLAG);
  });
});

describe("D5: Studio toolbar (audit M9)", () => {
  function setup(signedIn: boolean) {
    const me: User = { id: "u1", username: "ana", displayName: "Ana", avatarUrl: null, bio: "", createdAt: "2026-01-01T00:00:00Z", role: "user" };
    const client = new ApiClient({ baseUrl: API, fetch: vi.fn(async () => new Response("{}", { status: 404 })) as unknown as typeof fetch });
    if (signedIn) localStorage.setItem("webgame.token", "tok");
    vi.spyOn(client, "me").mockResolvedValue(me);
    vi.spyOn(client, "listGames").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 100 });
    localStorage.setItem(
      STUDIO_STORAGE_KEY,
      serializeProject({ manifest: { name: "T", entry: "main.js", width: 320, height: 240 }, files: { "main.js": "export default {}" } }, { link: null, dirty: false }),
    );
    render(
      <WebGameProviders config={{ apiBaseUrl: API, routerMode: "browser" }} client={client}>
        <MemoryRouter initialEntries={["/studio"]}>
          <StudioPage />
        </MemoryRouter>
      </WebGameProviders>,
    );
  }
  const actions = () => document.querySelector<HTMLElement>(".pf-studio__actions")!;

  it("signed in: Run first and the only filled button, then Publish as a default button; names have no glyphs", async () => {
    setup(true);
    const publish = await screen.findByRole("button", { name: "Publish" });
    const run = screen.getByRole("button", { name: "Run" });
    const controls = Array.from(actions().querySelectorAll<HTMLElement>("button, a, select"));
    expect(controls[0]).toBe(run);
    expect(controls[1]).toBe(publish);
    expect(run.className).toBe("pf-btn pf-btn--sm pf-btn--run");
    expect(publish.className).toBe("pf-btn pf-btn--sm");
    expect(actions().querySelector(".pf-btn--primary")).toBeNull();
    expect(run.querySelector('span[aria-hidden="true"]')!.textContent).toBe(String.fromCodePoint(0x25b6));
    expect(publish.querySelector('span[aria-hidden="true"]')!.textContent).toBe(String.fromCodePoint(0x2b06));
    expect(run.getAttribute("title")).toBe("Run (Ctrl/Cmd+S)");
    expect(screen.getByRole("button", { name: "Export .zip" }).querySelector('span[aria-hidden="true"]')).not.toBeNull();
  });

  it("signed out: Run, then 'Log in to publish' as a default button", async () => {
    setup(false);
    const login = await screen.findByRole("link", { name: "Log in to publish" });
    const run = screen.getByRole("button", { name: "Run" });
    const controls = Array.from(actions().querySelectorAll<HTMLElement>("button, a, select"));
    expect(controls.slice(0, 2)).toEqual([run, login]);
    expect(login.className).toBe("pf-btn pf-btn--sm");
  });
});

describe("D6: Feed, Creators and Notifications use PageHeader", () => {
  it("Feed: h1, description and the filter tabs in .pf-pagehead__actions", async () => {
    const client = makeClient(miaUser);
    await renderWith(client, <FeedPage />, "/feed", miaUser);
    const h1 = screen.getByRole("heading", { level: 1, name: "Feed" });
    const header = h1.closest("header")!;
    expect(header.className).toBe("pf-pagehead pf-pagehead--row");
    expect(header.querySelector(":scope > div > p.pf-muted")!.textContent).toBe("Posts, new games, collections and screenshots from people and tags you follow.");
    const tablist = screen.getByRole("tablist", { name: "Feed filter" });
    expect(tablist.closest(".pf-pagehead__actions")!.parentElement).toBe(header);
  });

  it("Creators: h1 keeps tabIndex -1 (focus target); the sort nav sits inside the header", async () => {
    const client = makeClient(null);
    vi.spyOn(client, "listCreators").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 24 });
    await renderWith(client, <CreatorsPage />, "/creators");
    const h1 = screen.getByRole("heading", { level: 1, name: "Creators" });
    expect(h1.getAttribute("tabindex")).toBe("-1");
    const header = h1.closest("header")!;
    expect(header.className).toBe("pf-pagehead");
    expect(within(header).getByText("People who make games on Pixelforge Arcade.").className).toBe("pf-muted");
    expect(screen.getByRole("navigation", { name: "Sort creators" }).parentElement).toBe(header);
  });

  it("Notifications: h1 keeps tabIndex -1; settings link in p.pf-muted; tabs and Mark all in .pf-pagehead__actions", async () => {
    const client = makeClient(miaUser);
    vi.spyOn(client, "unreadNotificationCount").mockResolvedValue({ unread: 1, latestAt: "2026-11-15T10:00:00.000Z", pollAfterSecs: 60 });
    vi.spyOn(client, "listNotifications").mockResolvedValue({ items: [notif({ id: "1" })], nextCursor: null, unread: 1 });
    const mark = vi.spyOn(client, "markNotificationsRead").mockResolvedValue({ unread: 0 });
    await renderWith(client, <NotificationsPage />, "/notifications", miaUser);
    const h1 = screen.getByRole("heading", { level: 1, name: "Notifications" });
    expect(h1.getAttribute("tabindex")).toBe("-1");
    const header = h1.closest("header")!;
    expect(header.className).toBe("pf-pagehead pf-pagehead--row");
    const link = within(header).getByRole("link", { name: "Notification settings" });
    expect(link.parentElement!.className).toBe("pf-muted");
    const actionsEl = header.querySelector(".pf-pagehead__actions")!;
    expect(within(actionsEl as HTMLElement).getByRole("tablist", { name: "Notification filter" })).toBeTruthy();
    const markAll = await within(actionsEl as HTMLElement).findByRole("button", { name: "Mark all as read" });
    await act(async () => fireEvent.click(markAll));
    expect(mark).toHaveBeenCalled();
    // The button goes away with nothing unread; focus moves to the h1 (review 4, L6).
    await waitFor(() => expect(document.activeElement).toBe(h1));
  });
});

describe("D8: Settings 'On this page'", () => {
  async function setup(full: boolean) {
    const client = makeClient(miaUser);
    if (full) {
      // `pins` marks an F018 server, which shows the Muted list (UI-POLISH-2 section 5).
      vi.spyOn(client, "getNotificationSettings").mockResolvedValue({ comments: true, replies: true, pins: true } as unknown as NotificationSettings);
      vi.spyOn(client, "listNotificationMutes").mockResolvedValue({ items: [], total: 0 });
      vi.spyOn(client, "listBlockedUsers").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 20 });
      // F059: the Followed tags panel sits between Muted and Blocked users.
      vi.spyOn(client, "getFollowedTags").mockResolvedValue({ items: [], max: 50 });
    }
    await renderWith(client, <SettingsPage />, "/settings", miaUser);
    await act(async () => {});
    return within(screen.getByRole("navigation", { name: "On this page" }));
  }
  const labels = (nav: ReturnType<typeof within>) => nav.getAllByRole("link").map((a) => a.textContent);

  it("lists every panel in order, each linking to its heading", async () => {
    const nav = await setup(true);
    await waitFor(() => expect(labels(nav)).toEqual(["Profile", "Avatar", "Banner", "Notifications", "Muted", "Followed tags", "Blocked users", "Session"]));
    for (const s of SETTINGS_SECTIONS) {
      const a = nav.getByRole("link", { name: s.label });
      expect(a.getAttribute("href")).toBe(`#${s.id}`);
      const target = document.getElementById(s.id)!;
      expect(target.textContent).toContain(s.label);
      expect(target.getAttribute("tabindex")).toBe("-1");
    }
    expect(nav.getByText("On this page").tagName).toBe("STRONG");
  });

  it("leaves out panels the server doesn't support (Notifications and Blocked users 404)", async () => {
    const nav = await setup(false);
    await waitFor(() => expect(labels(nav)).toEqual(["Profile", "Avatar", "Banner", "Session"]));
  });

  it("a click scrolls to and focuses the heading without changing the location", async () => {
    const nav = await setup(false);
    const scroll = vi.fn();
    const heading = screen.getByRole("heading", { name: "Session" });
    heading.scrollIntoView = scroll;
    const link = nav.getByRole("link", { name: "Session" });
    const notPrevented = fireEvent.click(link);
    expect(notPrevented).toBe(false);
    expect(scroll).toHaveBeenCalledWith({ block: "start", behavior: "smooth" });
    expect(document.activeElement).toBe(heading);
    expect(screen.getByTestId("location").textContent).toBe("/settings");
  });

  it("a modified click keeps the browser default", async () => {
    const nav = await setup(false);
    const notPrevented = fireEvent.click(nav.getByRole("link", { name: "Avatar" }), { ctrlKey: true });
    expect(notPrevented).toBe(true);
  });
});

describe("OnThisPage", () => {
  it("adds tabindex -1 to a target that isn't focusable and follows targets appearing later", async () => {
    function Page({ extra }: { extra: boolean }) {
      return (
        <div>
          <OnThisPage items={[{ id: "a", label: "A" }, { id: "b", label: "B" }]} />
          <h2 id="a">A</h2>
          {extra && <h2 id="b">B</h2>}
        </div>
      );
    }
    const { rerender } = render(<Page extra={false} />);
    const nav = within(screen.getByRole("navigation", { name: "On this page" }));
    expect(nav.getAllByRole("link").map((l) => l.textContent)).toEqual(["A"]);
    fireEvent.click(nav.getByRole("link", { name: "A" }));
    const a = document.getElementById("a")!;
    expect(a.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(a);
    rerender(<Page extra />);
    await waitFor(() => expect(nav.getAllByRole("link").map((l) => l.textContent)).toEqual(["A", "B"]));
  });
});
