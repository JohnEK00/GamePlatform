// F056: a game comment's actions row and More actions menu (sections 0.2, 0.3, 0.6 and 0.8). Kept ASCII-only.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Comment, User, UserRef } from "../api/types";
import { CommentItem, type CommentItemProps } from "../components/CommentItem";
import { renderWith } from "./postRender";
import { blockClient, samRef } from "./blockFixtures";
import { menuItem, menuShape, openItemMenu, restoreClipboard, setClipboard } from "./itemMenuHelpers";

afterEach(() => {
  restoreClipboard();
  vi.restoreAllMocks();
  localStorage.clear();
});

const bob: User = { id: "u1", username: "bob", displayName: "Bob", avatarUrl: null, bio: "", createdAt: "2026-01-01T00:00:00Z", role: "user" };
const bobRef: UserRef = { id: bob.id, username: bob.username, displayName: bob.displayName, avatarUrl: null };
const MORE = "More actions for comment by Sam";

function cm(id: string, over: Partial<Comment> = {}): Comment {
  return {
    id,
    gameId: "g1",
    author: samRef,
    body: `Body ${id}`,
    createdAt: "2026-11-15T10:00:00Z",
    parentId: null,
    replyTo: null,
    isCreator: false,
    hearts: 2,
    myHeart: false,
    creatorHeart: false,
    canDelete: false,
    pinned: false,
    locked: false,
    canModerate: false,
    threadMuted: false,
    ...over,
  };
}

async function show(c: Comment, me: User | null, extra: Partial<CommentItemProps> = {}) {
  const b = blockClient(me);
  const muteThread = vi.spyOn(b.client, "muteThread").mockResolvedValue({ muted: true, unread: 0 });
  await renderWith(b.client, <CommentItem comment={c} viewerId={me?.id ?? null} threadId={c.parentId ?? c.id} onReply={() => {}} {...extra} />, "/games/g1", me);
  return { ...b, muteThread };
}

const article = (id = "c1") => document.getElementById(`comment-${id}`)!;
const row = (id = "c1") =>
  Array.from(article(id).querySelector(".pf-comment__actions")!.children).map((el) => {
    if (el.classList.contains("pf-heart")) return "heart";
    if (el.classList.contains("pf-itemmenu")) return "more";
    return el.textContent!.trim();
  });
const more = () => screen.getByRole("button", { name: MORE });

describe("CommentItem F056: the row (section 0.2)", () => {
  it("heart, Reply, Delete, More (M6: the heart first); Delete keeps its id, label and class", async () => {
    await show(cm("c1", { canDelete: true }), bob, { onDelete: () => {} });
    expect(row()).toEqual(["heart", "Reply", "Delete", "more"]);
    const del = document.getElementById("delete-btn-c1")!;
    expect(del.getAttribute("aria-label")).toBe("Delete comment by Sam");
    expect(del.className).toBe("pf-linkbtn pf-linkbtn--danger");
    expect(document.getElementById("reply-btn-c1")).not.toBeNull();
    expect(more().id).toBe("more-btn-c1");
  });

  it("legacy comments: no heart or Reply, the menu keeps Copy link, Block and Report", async () => {
    await show(cm("c1"), bob, { legacy: true });
    expect(row()).toEqual(["more"]);
    expect(menuShape(openItemMenu(MORE))).toEqual(["Copy link", "|", "Block @sam", "Report comment"]);
  });
});

describe("CommentItem F056: the menu per viewer (section 0.3)", () => {
  it("a stranger: Copy link | Mute thread | Block @sam, Report comment", async () => {
    await show(cm("c1"), bob);
    const m = openItemMenu(MORE);
    expect(m.getAttribute("aria-label")).toBe("Actions for comment by Sam");
    expect(menuShape(m)).toEqual(["Copy link", "|", "Mute thread", "|", "Block @sam", "Report comment"]);
    const mute = within(m).getByRole("menuitem", { name: "Mute thread by Sam" });
    expect(mute.className).toBe("pf-comment__mute");
    expect(mute.id).toBe("mute-btn-c1");
    const block = within(m).getByRole("menuitem", { name: "Block @sam" });
    expect(block.className).toBe("pf-comment__block");
    expect(block.getAttribute("aria-haspopup")).toBe("dialog");
    const report = within(m).getByRole("menuitem", { name: "Report comment by Sam" });
    expect(report.className).toBe("pf-comment__report");
    expect(report.getAttribute("aria-haspopup")).toBe("dialog");
  });

  it("the author: Copy link | Edit, Mute thread; no Block or Report", async () => {
    // F057 section 0.21: Edit is first in the You group (with canEdit).
    await show(cm("c1", { author: bobRef, canDelete: true, canEdit: true }), bob, { onDelete: () => {} });
    expect(menuShape(openItemMenu("More actions for comment by Bob"))).toEqual(["Copy link", "|", "Edit", "Mute thread"]);
  });

  it("the game owner: Copy link | Mute thread | Pin, Lock replies | Block @sam, Report comment", async () => {
    await show(cm("c1", { canModerate: true, canDelete: true }), bob, { onDelete: () => {}, onPin: () => {}, onLock: () => {} });
    const m = openItemMenu(MORE);
    expect(menuShape(m)).toEqual(["Copy link", "|", "Mute thread", "|", "Pin", "Lock replies", "|", "Block @sam", "Report comment"]);
    const pin = document.getElementById("pin-btn-c1")!;
    expect(pin.getAttribute("aria-label")).toBe("Pin comment by Sam");
    expect(pin.className).toBe("pf-comment__tool");
    const lock = document.getElementById("lock-btn-c1")!;
    expect(lock.getAttribute("aria-label")).toBe("Lock replies to comment by Sam");
    expect(lock.className).toBe("pf-comment__tool");
  });

  it("a reply: no Mute thread and no tools", async () => {
    await show(cm("r1", { parentId: "c1", canModerate: true }), bob, { isReply: true, onPin: () => {}, onLock: () => {} });
    expect(menuShape(openItemMenu(MORE))).toEqual(["Copy link", "|", "Block @sam", "Report comment"]);
  });

  it("signed out: Copy link | Report comment (new, section 0.1 item 4); Report shows the log-in toast", async () => {
    await show(cm("c1"), null);
    expect(menuShape(openItemMenu(MORE))).toEqual(["Copy link", "|", "Report comment"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Report comment by Sam" }));
    expect(await screen.findByText("Log in to report content")).toBeTruthy();
    expect(document.activeElement).toBe(more());
  });
});

describe("CommentItem F056: actions and focus (section 0.8)", () => {
  it("Report, then Cancel: 'Report comment by Sam', focus back on More actions", async () => {
    await show(cm("c1"), bob);
    fireEvent.click(menuItem(MORE, "Report comment by Sam"));
    const dialog = screen.getByRole("dialog", { name: "Report comment by Sam" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(document.activeElement).toBe(more()));
  });

  it("Block, then confirm: focus on the placeholder's Show comment", async () => {
    const { block } = await show(cm("c1"), bob);
    fireEvent.click(menuItem(MORE, "Block @sam"));
    await act(async () => {
      fireEvent.click(within(screen.getByRole("dialog", { name: "Block @sam?" })).getByRole("button", { name: "Block" }));
    });
    expect(block).toHaveBeenCalledWith("sam");
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-blocked-item="comment:c1"] button')));
  });

  it("Mute thread: focus on More actions, the toast, and Unmute thread on the next open", async () => {
    const { muteThread } = await show(cm("c1"), bob);
    const item = menuItem(MORE, "Mute thread by Sam");
    await act(async () => {
      fireEvent.click(item);
    });
    expect(muteThread).toHaveBeenCalledWith("c1");
    expect(document.activeElement).toBe(more());
    expect(await screen.findByText("Thread muted. Replies, hearts and pins in it won't notify you.")).toBeTruthy();
    expect(menuItem(MORE, "Unmute thread by Sam").textContent).toBe("Unmute thread");
  });

  it("Copy link: the comment permalink and the toast", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    await show(cm("c1"), bob);
    const item = menuItem(MORE, "Copy link");
    await act(async () => {
      fireEvent.click(item);
    });
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/games/g1?comment=c1`);
    expect(await screen.findByText("Link copied")).toBeTruthy();
    expect(document.activeElement).toBe(more());
  });

  it("Copy link without a clipboard: the fallback field after the row, focused", async () => {
    setClipboard(undefined);
    await show(cm("c1"), bob);
    const item = menuItem(MORE, "Copy link");
    await act(async () => {
      fireEvent.click(item);
    });
    const slot = article().querySelector(".pf-comment__actions")!.nextElementSibling as HTMLElement;
    expect(slot.className).toBe("pf-itemmenu__fallback");
    const field = within(slot).getByRole("textbox", { name: "Copy this link" }) as HTMLInputElement;
    expect(field.value).toBe(`${window.location.origin}/games/g1?comment=c1`);
    expect(document.activeElement).toBe(field);
  });
});
