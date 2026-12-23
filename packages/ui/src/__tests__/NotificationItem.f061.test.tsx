// F061 section 0.5: the homePicked row (game thumbnail in the avatar slot, the star kind icon, no Mute). ASCII only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import type { Notification } from "../api/types";
import { NotificationItem } from "../components/NotificationItem";
import { WebGameProviders } from "../WebGameApp";
import { notif } from "./notifFixtures";

const STAR = String.fromCodePoint(0x2605);

const picked = (over: Partial<Notification> = {}): Notification =>
  notif({
    id: "0123456789abcdef01234567",
    kind: "homePicked",
    actors: [],
    actorCount: 0,
    eventCount: 1,
    game: { id: "g7", title: "Space Dodge", thumbnailUrl: "/media/thumbs/g7.png" },
    commentId: null,
    excerpt: null,
    threadId: null,
    postId: null,
    path: "/",
    ...over,
  });

function renderItem(item: Notification, showMute = false) {
  const client = new ApiClient({ baseUrl: "http://api.test" });
  const onMute = vi.fn();
  const onActivate = vi.fn();
  const utils = render(
    <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={client}>
      <MemoryRouter>
        <ul>
          <NotificationItem item={item} variant="page" showMute={showMute} onMute={onMute} onActivate={onActivate} />
        </ul>
      </MemoryRouter>
    </WebGameProviders>,
  );
  return { ...utils, client, onMute, onActivate };
}

afterEach(() => vi.restoreAllMocks());

describe("NotificationItem homePicked (F061 section 0.5)", () => {
  it("shows the game's thumbnail in the avatar slot, resolved with api.url", () => {
    const { container, client } = renderItem(picked());
    const avatars = container.querySelector(".pf-notif__avatars")!;
    expect(avatars.getAttribute("aria-hidden")).toBe("true");
    const img = avatars.querySelector("img.pf-notif__game-thumb") as HTMLImageElement;
    expect(img).toBeTruthy();
    expect(img.getAttribute("alt")).toBe("");
    expect(img.getAttribute("loading")).toBe("lazy");
    expect(img.getAttribute("width")).toBe("36");
    expect(img.getAttribute("height")).toBe("36");
    expect(img.getAttribute("src")).toBe(client.url("/media/thumbs/g7.png"));
    expect(img.getAttribute("src")).toBe("http://api.test/media/thumbs/g7.png");
    expect(img.classList.contains("pf-notif__game-thumb--empty")).toBe(false);
  });

  it("without a thumbnail: the star placeholder, no image", () => {
    for (const game of [{ id: "g7", title: "Space Dodge", thumbnailUrl: null }, null]) {
      const { container, unmount } = renderItem(picked({ game }));
      const empty = container.querySelector(".pf-notif__avatars span.pf-notif__game-thumb.pf-notif__game-thumb--empty")!;
      expect(empty).toBeTruthy();
      expect(empty.textContent).toBe(STAR);
      expect(container.querySelector("img")).toBeNull();
      unmount();
    }
  });

  it("the star kind icon sits in the meta row, aria-hidden, before the time", () => {
    const { container } = renderItem(picked());
    const icon = container.querySelector(".pf-notif__meta span.pf-notif__kind.pf-notif__kind--home-pick")!;
    expect(icon).toBeTruthy();
    expect(icon.textContent).toBe(STAR);
    expect(icon.getAttribute("aria-hidden")).toBe("true");
    expect(icon.nextElementSibling!.tagName).toBe("TIME");
  });

  it("no avatars and no <strong> name; the summary names the game", () => {
    const { container } = renderItem(picked());
    expect(container.querySelector(".pf-avatar")).toBeNull();
    expect(container.querySelector(".pf-notif__avatars--stack")).toBeNull();
    expect(container.querySelector("strong")).toBeNull();
    expect(container.querySelector(".pf-notif__text")!.textContent).toBe("Unread: Space Dodge is a staff pick on the home page");
    expect(container.querySelector(".pf-notif__game")!.textContent).toBe("Space Dodge");
  });

  it("even when a server sends actors, none is rendered", () => {
    const { container } = renderItem(picked({ actors: [{ id: "u9", username: "admin", displayName: "Admin", avatarUrl: null }], actorCount: 1 }));
    expect(container.querySelector(".pf-avatar")).toBeNull();
    expect(container.textContent).not.toContain("Admin");
    expect(container.querySelector("img.pf-notif__game-thumb")).toBeTruthy();
  });

  it("the row is a single link, to /", () => {
    const { container } = renderItem(picked());
    const links = container.querySelectorAll("a");
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute("href")).toBe("/");
    expect(container.querySelectorAll("button")).toHaveLength(0);
  });

  it("on /notifications (showMute) there is no mute button", () => {
    const { container } = renderItem(picked(), true);
    expect(container.querySelector(".pf-notif__mute")).toBeNull();
    expect(container.querySelectorAll("button")).toHaveLength(0);
    expect(container.querySelector("li")!.classList.contains("pf-notif--mutable")).toBe(false);
  });

  it("other kinds keep their avatars and get no game thumbnail", () => {
    const { container } = renderItem(notif({ id: "1", kind: "comment", game: { id: "g1", title: "Pixel Peaks", thumbnailUrl: "/media/thumbs/g1.png" } }));
    expect(container.querySelector(".pf-avatar")).toBeTruthy();
    expect(container.querySelector(".pf-notif__game-thumb")).toBeNull();
    expect(container.querySelector(".pf-notif__kind--home-pick")).toBeNull();
  });
});

describe("NotificationItem.tsx source rule (F061 section 0)", () => {
  const src = readFileSync(resolve(__dirname, "..", "components/NotificationItem.tsx"), "utf8").replace(/\r\n/g, "\n");

  it("the star comes from String.fromCodePoint, never a literal", () => {
    expect(src).toContain("String.fromCodePoint(0x2605)");
    expect(src.includes(STAR)).toBe(false);
  });

  it("every line of the F061 code is ASCII-only", () => {
    const lines = src.split("\n");
    const f061 = lines.filter((l) => /STAR|homePick|game-thumb|home-pick|NotificationGameThumb|F061/.test(l));
    expect(f061.length).toBeGreaterThanOrEqual(8);
    for (const l of f061) {
      const bad = Array.from(l).findIndex((ch) => ch.charCodeAt(0) > 0x7e || (ch.charCodeAt(0) < 0x20 && ch !== "\t"));
      expect(bad, l).toBe(-1);
    }
  });

  it("adds no new non-ASCII characters beyond the pre-F061 kind icons, quotes, heart and section signs", () => {
    const allowed = new Set([0xa7, 0x201c, 0x201d, 0x2665, 0x1f4cc, 0x1f4da, 0x1f4f7, 0x1f4ac]);
    const extra = Array.from(src)
      .map((ch) => ch.codePointAt(0)!)
      .filter((cp) => cp > 0x7e && !allowed.has(cp));
    expect(extra).toEqual([]);
  });
});
