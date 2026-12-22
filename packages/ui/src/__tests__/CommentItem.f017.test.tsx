import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import type { Comment } from "../api/types";
import { CommentItem, type CommentItemProps } from "../components/CommentItem";
import { WebGameProviders } from "../WebGameApp";
import { chooseMenuItem, menuItem, menuShape, openItemMenu } from "./itemMenuHelpers";

const MORE = "More actions for comment by Alice";

const alice = { id: "u2", username: "alice", displayName: "Alice", avatarUrl: null };

function cm(over: Partial<Comment> = {}): Comment {
  return {
    id: "c1",
    gameId: "g1",
    author: alice,
    body: "FAQ",
    createdAt: "2026-11-15T10:00:00Z",
    parentId: null,
    replyTo: null,
    isCreator: false,
    hearts: 0,
    myHeart: false,
    creatorHeart: false,
    canDelete: true,
    pinned: false,
    locked: false,
    canModerate: true,
    ...over,
  };
}

function renderItem(props: Partial<CommentItemProps> & { comment: Comment }) {
  const client = new ApiClient({ baseUrl: "http://api.test" });
  return render(
    <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={client}>
      <MemoryRouter>
        <CommentItem viewerId="u1" threadId={props.comment.parentId ?? props.comment.id} onReply={() => {}} onDelete={() => {}} {...props} />
      </MemoryRouter>
    </WebGameProviders>,
  );
}

describe("CommentItem F017 tools", () => {
  it("shows Pin and Lock replies in the menu's Moderate group (F056), after Copy link and before Report, with ids and labels", () => {
    const onPin = vi.fn();
    const onLock = vi.fn();
    renderItem({ comment: cm(), onPin, onLock });
    const menu = openItemMenu(MORE);
    const pin = within(menu).getByRole("menuitem", { name: "Pin comment by Alice" });
    const lock = within(menu).getByRole("menuitem", { name: "Lock replies to comment by Alice" });
    expect(pin.id).toBe("pin-btn-c1");
    expect(lock.id).toBe("lock-btn-c1");
    expect(pin.textContent).toBe("Pin");
    expect(lock.textContent).toBe("Lock replies");
    expect(pin.hasAttribute("aria-pressed")).toBe(false);
    expect(pin.className).toBe("pf-comment__tool");
    expect(menuShape(menu)).toEqual(["Copy link", "|", "Pin", "Lock replies", "|", "Report comment"]);
    // Delete stays inline, before the More actions button.
    const row = Array.from((document.querySelector(".pf-comment__actions") as HTMLElement).children);
    expect(row[row.length - 2].textContent).toBe("Delete");
    expect(row[row.length - 1].className).toBe("pf-itemmenu");
    fireEvent.click(pin);
    chooseMenuItem(MORE, "Lock replies to comment by Alice");
    expect(onPin).toHaveBeenCalledWith(expect.objectContaining({ id: "c1" }));
    expect(onLock).toHaveBeenCalledWith(expect.objectContaining({ id: "c1" }));
  });

  it("Unpin / Unlock replies labels and badges when pinned and locked", () => {
    renderItem({ comment: cm({ pinned: true, locked: true }), onPin: () => {}, onLock: () => {} });
    expect(menuItem(MORE, "Unpin comment by Alice").textContent).toBe("Unpin");
    expect(menuItem(MORE, "Unlock replies to comment by Alice").textContent).toBe("Unlock replies");
    const pinned = screen.getByText("Pinned", { exact: false, selector: ".pf-badge" });
    expect(pinned.className).toContain("pf-badge--pinned");
    expect(pinned.textContent).toContain("Pinned");
    expect(pinned.querySelector("[aria-hidden=true]")!.textContent).toBe("📌");
    const locked = screen.getByText("Locked", { exact: false, selector: ".pf-badge" });
    expect(locked.className).toContain("pf-badge--locked");
    expect(locked.querySelector("[aria-hidden=true]")!.textContent).toBe("🔒");
  });

  it("no tools without canModerate, on replies, or without handlers", () => {
    const tools = () => within(openItemMenu(MORE)).queryByRole("menuitem", { name: /^(Pin|Unpin|Lock|Unlock)/ });
    const { unmount } = renderItem({ comment: cm({ canModerate: false }), onPin: () => {}, onLock: () => {} });
    expect(tools()).toBeNull();
    unmount();
    const r = renderItem({ comment: cm({ id: "r1", parentId: "c1" }), isReply: true, onPin: () => {}, onLock: () => {} });
    expect(tools()).toBeNull();
    r.unmount();
    renderItem({ comment: cm() });
    expect(tools()).toBeNull();
  });

  it("ignores clicks while busy (not disabled) and hides Reply when replies are locked", () => {
    const onPin = vi.fn();
    renderItem({ comment: cm(), onPin, onLock: () => {}, pinBusy: true, repliesLocked: true });
    const pin = menuItem(MORE, "Pin comment by Alice");
    expect(pin.disabled).toBe(false);
    expect(pin.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(pin);
    expect(onPin).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Reply to Alice" })).toBeNull();
  });
});
