// UI-POLISH-2 section 1.2 (L2): the mute action is described by the notification's summary. Kept ASCII-only.
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import type { Notification } from "../api/types";
import { NotificationItem } from "../components/NotificationItem";
import { WebGameProviders } from "../WebGameApp";
import { notif } from "./notifFixtures";

const item: Notification = notif({
  id: "n7",
  kind: "postReply",
  ownsThread: true,
  game: null,
  commentId: null,
  threadId: null,
  collection: null,
  screenshot: null,
  postId: "p1",
  excerpt: "Nice",
  path: "/p/p1?reply=r1",
});

function renderItem(variant: "page" | "panel") {
  const client = new ApiClient({ baseUrl: "http://api.test" });
  return render(
    <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={client}>
      <MemoryRouter>
        <ul>
          <NotificationItem item={item} variant={variant} showMute={variant === "page"} onMute={vi.fn()} />
        </ul>
      </MemoryRouter>
    </WebGameProviders>,
  );
}

afterEach(() => vi.restoreAllMocks());

describe("NotificationItem mute description (UI-POLISH-2 section 1.2)", () => {
  it("page: Mute this post is described by the summary; its name is unchanged", () => {
    renderItem("page");
    const mute = screen.getByRole("button", { name: "Mute this post" });
    const ids = mute.getAttribute("aria-describedby")!;
    expect(ids).toBe("pf-notif-text-n7");
    const desc = document.getElementById(ids)!;
    expect(desc.className).toBe("pf-notif__text");
    expect(desc.textContent).toContain("replied to your post");
  });

  it("panel: no mute and no summary id, so the id is never duplicated", () => {
    renderItem("panel");
    expect(document.getElementById("pf-notif-text-n7")).toBeNull();
    expect(document.querySelector(".pf-notif__text")).not.toBeNull();
  });
});
