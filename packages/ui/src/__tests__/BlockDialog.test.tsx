// F042 section 0.12: the Block dialog on a profile. ASCII only.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import { miaUser } from "./postFixtures";
import { profileOf, renderProfile } from "./blockRender";
import { samUser } from "./blockFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const open = async (following = false) => {
  const r = await renderProfile("/u/sam", { me: miaUser, profiles: { sam: profileOf(samUser, { blocked: false, isFollowing: following, followers: 5 }) } });
  const blockBtn = await screen.findByRole("button", { name: "Block @sam" });
  // A browser click focuses the button (jsdom's doesn't): the dialog returns focus to its opener.
  blockBtn.focus();
  fireEvent.click(blockBtn);
  const dialog = screen.getByRole("dialog", { name: "Block @sam?" });
  return { ...r, blockBtn, dialog };
};

describe("BlockDialog (F042)", () => {
  it("title, three points and the note verbatim; focus starts on Cancel; Escape returns focus to Block", async () => {
    const { blockBtn, dialog, block } = await open();
    expect(blockBtn.getAttribute("aria-haspopup")).toBe("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.querySelector("h2")!.textContent).toBe("Block @sam?");
    expect(Array.from(dialog.querySelectorAll("li")).map((li) => li.textContent)).toEqual([
      "You'll stop following each other, and neither of you can follow the other.",
      "Neither of you can reply to, heart or comment on the other's posts, comments and games.",
      // F042b (F040 spec section 0.10): collections were added to point 3.
      "Their posts, replies, comments, screenshots and collections will be hidden from you, and you won't get notifications from them.",
    ]);
    expect(within(dialog).getByText(
      "They won't be notified, but they may notice they can't follow you or reply to you. You can unblock them at any time in Settings.",
    ).className).toContain("pf-muted");
    const cancel = within(dialog).getByRole("button", { name: "Cancel" });
    expect(document.activeElement).toBe(cancel);
    const confirm = within(dialog).getByRole("button", { name: "Block" });
    expect(confirm.className).toContain("pf-btn--danger");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(blockBtn);
    expect(block).not.toHaveBeenCalled();
    // Cancel closes too.
    blockBtn.focus();
    fireEvent.click(blockBtn);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(blockBtn);
  });

  it("success: toast, follow store following false (count drops), bell refresh, focus on the notice h2", async () => {
    const { dialog, block, unread } = await open(true);
    expect(document.querySelector(".pf-profile__stat-link")!.textContent).toBe("5 followers");
    const before = unread.mock.calls.length;
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Block" }));
    });
    expect(block).toHaveBeenCalledWith("sam");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText("Blocked @sam.")).toBeTruthy();
    expect(document.querySelector(".pf-profile__stat-link")!.textContent).toBe("4 followers");
    await waitFor(() => expect(unread.mock.calls.length).toBeGreaterThan(before));
    const h2 = screen.getByRole("heading", { level: 2, name: "You blocked @sam" });
    expect(document.activeElement).toBe(h2);
    expect(screen.getByRole("button", { name: "Unblock @sam" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Follow/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Block @sam" })).toBeNull();
  });

  it("not following: the follower count stays", async () => {
    const { dialog } = await open(false);
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Block" }));
    });
    expect(document.querySelector(".pf-profile__stat-link")!.textContent).toBe("5 followers");
  });

  it("an error keeps the dialog open with the Alert; a 429 shows the slow-down text", async () => {
    const { dialog, block } = await open();
    block.mockRejectedValueOnce(new ApiError("internal", "Boom", 500));
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Block" }));
    });
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("Boom");
    block.mockRejectedValueOnce(new ApiError("rate_limited", "Too many", 429, 7));
    await act(async () => {
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Block" }));
    });
    expect(screen.getByRole("alert").textContent).toBe(`Slow down ${String.fromCharCode(0x2014)} try again in 7s`);
    expect(screen.queryByRole("heading", { name: "You blocked @sam" })).toBeNull();
  });

  it("while the request runs, Block shows a spinner and repeated clicks and Escape are ignored", async () => {
    const { dialog, block } = await open();
    let resolve!: (v: { blocked: boolean }) => void;
    block.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    const confirm = within(dialog).getByRole("button", { name: "Block" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(block).toHaveBeenCalledTimes(1);
    expect(confirm.getAttribute("aria-busy")).toBe("true");
    expect(confirm.querySelector(".pf-spinner")).not.toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    await act(async () => resolve({ blocked: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
