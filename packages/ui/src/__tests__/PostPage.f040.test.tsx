// F040 section 0.4: the permalink keeps notificationsMuted when the lock toggle replaces the post. ASCII only.
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebGameRoutes } from "../WebGameApp";
import { miaUser } from "./postFixtures";
import { renderWith } from "./postRender";
import { socialPost } from "./postReplyFixtures";
import { blockClient } from "./blockFixtures";
import { menuItem } from "./itemMenuHelpers";

const MORE = "More actions for post by Mia";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("PostPage F040", () => {
  it("Mute post stays (and keeps its state) after Turn off replies, whose response has no notificationsMuted", async () => {
    const { client } = blockClient(miaUser);
    const p = socialPost("p1", { canDelete: true, notificationsMuted: true });
    vi.spyOn(client, "getPost").mockResolvedValue(p);
    vi.spyOn(client, "listPostReplies").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 200 });
    const { notificationsMuted: _omit, ...lockedPost } = { ...p, locked: true };
    void _omit;
    vi.spyOn(client, "lockPost").mockResolvedValue(lockedPost);
    await renderWith(client, <WebGameRoutes />, "/p/p1", miaUser);
    // F056: Mute post is in the post's More actions menu.
    await screen.findByRole("button", { name: MORE });
    expect(menuItem(MORE, "Unmute post by Mia")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Turn off replies/ }));
    });
    expect(await screen.findByText("Replies turned off")).toBeTruthy();
    expect(menuItem(MORE, "Unmute post by Mia").textContent).toBe("Unmute post");
  });
});
