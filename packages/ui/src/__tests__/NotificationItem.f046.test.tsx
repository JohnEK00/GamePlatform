// F046 section 0.5: the `@` icon of a mention notification and its mute button.
import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import type { Notification } from "../api/types";
import { NotificationItem } from "../components/NotificationItem";
import { WebGameProviders } from "../WebGameApp";
import { notif } from "./notifFixtures";

function renderItem(item: Notification, showMute = false) {
  const client = new ApiClient({ baseUrl: "http://api.test" });
  const onMute = vi.fn();
  const utils = render(
    <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={client}>
      <MemoryRouter>
        <ul>
          <NotificationItem item={item} variant="page" showMute={showMute} onMute={onMute} />
        </ul>
      </MemoryRouter>
    </WebGameProviders>,
  );
  return { ...utils, onMute };
}

afterEach(() => vi.restoreAllMocks());

describe("NotificationItem mention (F046 section 0.5)", () => {
  it("post: summary, excerpt as text, the @ icon after the other kind icons; Mute this post", () => {
    const { container } = renderItem(
      notif({ id: "1", kind: "mention", mentionIn: "post", game: null, commentId: null, threadId: null, postId: "p1", excerpt: "Thanks @bob!", path: "/p/p1" }),
      true,
    );
    expect(container.querySelector("li a")!.getAttribute("href")).toBe("/p/p1");
    expect(container.querySelector(".pf-notif__text")!.textContent).toBe("Unread: Mia mentioned you in a post");
    // The excerpt is plain text (no mention links inside notifications).
    const excerpt = container.querySelector(".pf-notif__excerpt")!;
    expect(excerpt.textContent).toContain("Thanks @bob!");
    expect(excerpt.querySelector("a")).toBeNull();
    const icon = container.querySelector("span.pf-notif__kind.pf-notif__kind--mention")!;
    expect(icon.textContent).toBe("@");
    expect(icon.getAttribute("aria-hidden")).toBe("true");
    // The icon sits in the meta line, before the time.
    expect(icon.nextElementSibling!.tagName).toBe("TIME");
    // F040 section 0.8: a post mention offers Mute this post (it had no Mute in F046).
    const mute = container.querySelector(".pf-notif__mute")!;
    expect(mute.textContent).toBe("Mute this post");
    expect(mute.getAttribute("aria-label")).toBe("Mute this post");
  });

  it("comment: the game title and a Mute thread button", () => {
    const { container } = renderItem(
      notif({ id: "2", kind: "mention", mentionIn: "comment", commentId: "c2", threadId: "c1", excerpt: "@bob look", path: "/games/g1?comment=c2" }),
      true,
    );
    expect(container.querySelector(".pf-notif__text")!.textContent).toBe("Unread: Mia mentioned you in a comment on Pixel Peaks");
    const mute = container.querySelector<HTMLButtonElement>(".pf-notif__mute")!;
    expect(mute.textContent).toBe("Mute thread");
    expect(mute.getAttribute("aria-label")).toBe("Mute thread on Pixel Peaks");
  });

  it("other kinds have no @ icon", () => {
    const { container } = renderItem(notif({ id: "3", kind: "comment" }));
    expect(container.querySelector(".pf-notif__kind--mention")).toBeNull();
  });
});
