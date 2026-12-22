// F045 (with F036) section 0.8: PostCard data-post-id, the Pinned label and Pin to profile / Unpin. Kept ASCII-only.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { Post, User } from "../api/types";
import { PostCard, type PostCardProps } from "../components/PostCard";
import { deferred } from "./collectionFixtures";
import { leoUser, miaUser, post } from "./postFixtures";
import { makeClient, renderWith } from "./postRender";
import { menuShape, openItemMenu } from "./itemMenuHelpers";

const PIN = String.fromCodePoint(0x1f4cc);

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

async function show(p: Post, props: Partial<PostCardProps> = {}, me: User | null = miaUser) {
  const client = makeClient(me);
  const pin = vi.spyOn(client, "pinPost").mockImplementation(async (id) => ({ ...p, id, pinned: true }));
  const unpin = vi.spyOn(client, "unpinPost").mockImplementation(async (id) => ({ ...p, id, pinned: false }));
  const utils = await renderWith(client, <PostCard post={p} {...props} />, "/", me);
  const article = utils.container.querySelector<HTMLElement>("article.pf-post")!;
  return { ...utils, article, pin, unpin };
}

const MORE = "More actions for post by Mia";
/** F056: Pin to profile / Unpin is an item of the More actions menu; this opens the menu and returns it (or null). */
const pinBtn = (article: HTMLElement) => {
  if (!within(article).queryByRole("button", { name: MORE })) return null;
  const menu = openItemMenu(MORE, article);
  return within(menu).queryByRole("menuitem", { name: /^(Pin to profile|Unpin)$/ }) as HTMLButtonElement | null;
};

describe("PostCard F045: markup", () => {
  it("every card has data-post-id; without the new props, no label and no pin button", async () => {
    const { article } = await show(post("p1", { canDelete: true }));
    expect(article.getAttribute("data-post-id")).toBe("p1");
    expect(article.className).toBe("pf-post");
    expect(article.querySelector(".pf-post__pinned")).toBeNull();
    expect(pinBtn(article)).toBeNull();
  });

  it("pinned: the label first, with the class", async () => {
    const { article } = await show(post("p1"), { pinned: true }, null);
    expect(article.className).toBe("pf-post pf-post--pinned");
    const label = article.firstElementChild!;
    expect(label.tagName).toBe("P");
    expect(label.className).toBe("pf-post__pinned pf-muted pf-small");
    expect(label.textContent).toBe(`${PIN} Pinned`);
    expect(label.querySelector("span")!.getAttribute("aria-hidden")).toBe("true");
    expect(pinBtn(article)).toBeNull();
  });

  it("pinControl shows Pin to profile only for the author, in the menu's You group (F056); the row is heart, replies, Delete, More", async () => {
    const onChange = vi.fn();
    const p = post("p1", { canDelete: true, hearts: 0, myHeart: false, replyCount: 2, locked: false });
    const { article } = await show(p, { pinControl: { replaces: false, onChange } });
    const btn = pinBtn(article)!;
    expect(btn.textContent).toBe("Pin to profile");
    expect(btn.className).toBe("pf-post__pin");
    expect(btn.getAttribute("role")).toBe("menuitem");
    expect(btn.getAttribute("aria-haspopup")).toBeNull();
    expect(menuShape(btn.closest<HTMLElement>('[role="menu"]')!)).toEqual(["Copy link", "|", "Pin to profile"]);
    const actions = Array.from(article.querySelector(".pf-post__actions")!.children);
    expect(actions[actions.length - 2].textContent).toBe("Delete");
    expect(actions[actions.length - 1].className).toBe("pf-itemmenu");
    expect(actions[actions.length - 3].classList.contains("pf-post__replies")).toBe(true);
  });

  it("not the author: no pin button", async () => {
    const { article } = await show(post("p1"), { pinControl: { replaces: false, onChange: vi.fn() } }, leoUser);
    expect(pinBtn(article)).toBeNull();
  });

  it("the actions row shows for the pin button even without F031 fields", async () => {
    const { article } = await show(post("p1"), { pinControl: { replaces: false, onChange: vi.fn() } });
    expect(article.querySelector(".pf-post__actions")).not.toBeNull();
    expect(pinBtn(article)!.textContent).toBe("Pin to profile");
  });

  it("replaces: aria-haspopup=dialog on Pin to profile; pinned shows Unpin without it", async () => {
    const a = await show(post("p1"), { pinControl: { replaces: true, onChange: vi.fn() } });
    expect(pinBtn(a.article)!.getAttribute("aria-haspopup")).toBe("dialog");
    a.unmount();
    const b = await show(post("p2"), { pinned: true, pinControl: { replaces: false, onChange: vi.fn() } });
    expect(pinBtn(b.article)!.textContent).toBe("Unpin");
    expect(pinBtn(b.article)!.getAttribute("aria-haspopup")).toBeNull();
  });
});

describe("PostCard F045: requests", () => {
  it("replaces false: PUT at once, the toast and onChange(post, true); busy while running", async () => {
    const onChange = vi.fn();
    const p = post("p1");
    const { article, pin } = await show(p, { pinControl: { replaces: false, onChange } });
    const d = deferred<Post>();
    pin.mockImplementation(() => d.promise);
    fireEvent.click(pinBtn(article)!);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(pin).toHaveBeenCalledWith("p1");
    expect(pinBtn(article)!.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(pinBtn(article)!);
    expect(pin).toHaveBeenCalledTimes(1);
    const returned = { ...p, pinned: true };
    await act(async () => d.resolve(returned));
    expect(await screen.findByText("Post pinned to your profile")).toBeTruthy();
    expect(onChange).toHaveBeenCalledWith(returned, true);
    expect(pinBtn(article)!.getAttribute("aria-disabled")).toBeNull();
  });

  it("replaces true: the dialog texts, Cancel does nothing, confirm sends PUT", async () => {
    const onChange = vi.fn();
    const { article, pin } = await show(post("p1"), { pinControl: { replaces: true, onChange } });
    fireEvent.click(pinBtn(article)!);
    const dialog = screen.getByRole("dialog", { name: "Replace your pinned post?" });
    expect(
      within(dialog).getByText(
        "Your profile shows one pinned post. This post will take its place, and the other one goes back to its spot in your posts.",
      ),
    ).toBeTruthy();
    const confirm = within(dialog).getByRole("button", { name: "Pin this post" });
    expect(confirm.className).toBe("pf-btn pf-btn--primary");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(pin).not.toHaveBeenCalled();
    // F056 section 0.8: the dialog was opened from the menu, so Cancel returns focus to More actions.
    await waitFor(() => expect(document.activeElement).toBe(within(article).getByRole("button", { name: MORE })));

    fireEvent.click(pinBtn(article)!);
    await act(async () => {
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Pin this post" }));
    });
    expect(pin).toHaveBeenCalledWith("p1");
    expect(await screen.findByText("Post pinned to your profile")).toBeTruthy();
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ id: "p1", pinned: true }), true);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("Unpin: DELETE, the toast and onChange(post, false)", async () => {
    const onChange = vi.fn();
    const { article, unpin, pin } = await show(post("p1", { pinned: true }), { pinned: true, pinControl: { replaces: false, onChange } });
    const item = pinBtn(article)!;
    await act(async () => {
      fireEvent.click(item);
    });
    expect(unpin).toHaveBeenCalledWith("p1");
    expect(pin).not.toHaveBeenCalled();
    expect(await screen.findByText("Post unpinned")).toBeTruthy();
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ id: "p1", pinned: false }), false);
  });

  it("a failed pin: the error toast, the dialog closes, onChange isn't called", async () => {
    const onChange = vi.fn();
    const { article, pin } = await show(post("p1"), { pinControl: { replaces: true, onChange } });
    pin.mockRejectedValue(new ApiError("forbidden", "Not allowed", 403));
    fireEvent.click(pinBtn(article)!);
    await act(async () => {
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Pin this post" }));
    });
    expect(await screen.findByText("Couldn't pin the post")).toBeTruthy();
    expect(screen.getByText("Not allowed")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onChange).not.toHaveBeenCalled();
  });

  it("a failed unpin: the error toast, onChange isn't called", async () => {
    const onChange = vi.fn();
    const { article, unpin } = await show(post("p1"), { pinned: true, pinControl: { replaces: false, onChange } });
    unpin.mockRejectedValue(new ApiError("rate_limited", "Slow down", 429));
    const item = pinBtn(article)!;
    await act(async () => {
      fireEvent.click(item);
    });
    expect(await screen.findByText("Couldn't unpin the post")).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
  });
});
