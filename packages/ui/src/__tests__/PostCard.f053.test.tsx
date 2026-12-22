// F053 sections 0.11-0.14: Edit on post cards, the editor swap, the saved copy and the Edited label. ASCII only.
import { act, fireEvent, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Post, PostImage } from "../api/types";
import { PostCard } from "../components/PostCard";
import { formatDateTime, timeAgo } from "../util";
import { gameAttachment, miaRef, miaUser } from "./postFixtures";
import { renderWith } from "./postRender";
import { socialPost } from "./postReplyFixtures";
import { blockClient, samRef } from "./blockFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const EDITED = "2026-12-18T15:04:00.000Z";
const DOT = String.fromCodePoint(0xb7);

const image = (id: string, alt = ""): PostImage => ({
  id,
  imageUrl: `/media/post-images/${id}.png`,
  thumbUrl: `/media/post-images/${id}_t.jpg`,
  width: 800,
  height: 600,
  alt,
});

const myPost = (over: Partial<Post> = {}) => socialPost("p1", { author: miaRef, body: "Helo world", canDelete: true, canEdit: true, editedAt: null, ...over });

/** The actions row as short names, in DOM order (as in PostCard.f040.test.tsx, plus Edit). */
const actions = () =>
  Array.from(document.querySelectorAll<HTMLElement>(".pf-post__actions > button, .pf-post__actions > a, .pf-post__actions > span.pf-heart")).map((el) => {
    if (el.classList.contains("pf-heart")) return "heart";
    if (el.classList.contains("pf-post__replies")) return "replies";
    if (el.classList.contains("pf-post__mute")) return "mute";
    if (el.classList.contains("pf-post__edit")) return "edit";
    if (el.classList.contains("pf-post__pin")) return "pin";
    if (el.classList.contains("pf-post__block")) return "block";
    return el.textContent!.replace(/[^A-Za-z]/g, "");
  });

async function setup(post: Post, extra: { inThread?: boolean; onUpdated?: (p: Post) => void; response?: Partial<Post> } = {}) {
  const { client } = blockClient(miaUser);
  const edit = vi.spyOn(client, "editPost").mockImplementation(async (_id, req) => ({
    ...post,
    body: req.body,
    editedAt: EDITED,
    notificationsMuted: undefined,
    ...extra.response,
  }));
  await renderWith(
    client,
    <PostCard post={post} inThread={extra.inThread} onUpdated={extra.onUpdated} pinControl={{ replaces: false, onChange: () => {} }} />,
    "/",
    miaUser,
  );
  return { client, edit };
}

const editButton = () => screen.getByRole("button", { name: "Edit your post" });

describe("PostCard F053: the Edit button", () => {
  it("only with canEdit: true (absent and false hide it)", async () => {
    const { client } = blockClient(miaUser);
    const r1 = await renderWith(client, <PostCard post={myPost({ canEdit: undefined })} />, "/", miaUser);
    expect(screen.queryByRole("button", { name: "Edit your post" })).toBeNull();
    r1.unmount();
    const r2 = await renderWith(client, <PostCard post={myPost({ canEdit: false })} />, "/", miaUser);
    expect(screen.queryByRole("button", { name: "Edit your post" })).toBeNull();
    r2.unmount();
    await renderWith(client, <PostCard post={myPost()} />, "/", miaUser);
    const b = editButton();
    expect(b.textContent).toBe("Edit");
    expect(b.className).toBe("pf-btn pf-btn--ghost pf-btn--sm pf-post__edit");
    expect(b.getAttribute("aria-expanded")).toBe("false");
    expect(b.hasAttribute("aria-controls")).toBe(false);
  });

  it("order on the permalink: heart, Mute post, Edit, Pin, Delete", async () => {
    await setup(myPost({ notificationsMuted: false, hearts: 2 }), { inThread: true });
    expect(actions()).toEqual(["heart", "mute", "edit", "pin", "Delete"]);
  });

  it("order in lists: heart, replies, Edit, Pin, Delete", async () => {
    await setup(myPost({ replyCount: 1, hearts: 3 }));
    expect(actions()).toEqual(["heart", "replies", "edit", "pin", "Delete"]);
  });
});

describe("PostCard F053: the editor", () => {
  it("opening replaces the body and the images grid, hides the actions row, keeps the head and attachment; focus in the textarea", async () => {
    await setup(myPost({ images: [image("i1")], attachment: gameAttachment() }));
    const card = document.querySelector<HTMLElement>("article.pf-post")!;
    expect(card.querySelector(".pf-post-images")).not.toBeNull();
    fireEvent.click(editButton());
    expect(card.querySelector(".pf-post__actions")).toBeNull();
    expect(card.querySelector(".pf-post__body")).toBeNull();
    expect(card.querySelector(".pf-post-images")).toBeNull();
    expect(card.querySelector(".pf-post__head")).not.toBeNull();
    expect(card.querySelector(".pf-post-attachment")).not.toBeNull();
    const form = within(card).getByRole("form", { name: "Edit post" });
    const input = within(form).getByRole("textbox", { name: "Post text" }) as HTMLTextAreaElement;
    expect(document.activeElement).toBe(input);
    // The editor sits before the attachment card.
    expect(form.compareDocumentPosition(card.querySelector(".pf-post-attachment")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("saving shows the new body and Edited, the toast, focus on Edit, and calls onUpdated", async () => {
    const onUpdated = vi.fn();
    const { edit } = await setup(myPost(), { onUpdated });
    fireEvent.click(editButton());
    fireEvent.change(screen.getByRole("textbox", { name: "Post text" }), { target: { value: "Hello world" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    expect(edit).toHaveBeenCalledWith("p1", { body: "Hello world", baseEditedAt: null });
    const card = document.querySelector<HTMLElement>("article.pf-post")!;
    expect(card.querySelector(".pf-post__body")!.textContent).toBe("Hello world");
    expect(card.querySelector(".pf-post__edited")!.textContent).toContain("Edited");
    expect(await screen.findByText("Post updated")).toBeTruthy();
    expect(document.activeElement).toBe(editButton());
    expect(onUpdated).toHaveBeenCalledTimes(1);
    expect(onUpdated.mock.calls[0][0]).toMatchObject({ id: "p1", body: "Hello world", editedAt: EDITED });
  });

  it("Cancel and Escape put focus back on Edit, with the stored text", async () => {
    await setup(myPost());
    fireEvent.click(editButton());
    fireEvent.change(screen.getByRole("textbox", { name: "Post text" }), { target: { value: "Changed" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(editButton());
    expect(document.querySelector(".pf-post__body")!.textContent).toBe("Helo world");
    fireEvent.click(editButton());
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Post text" }), { key: "Escape" });
    expect(document.activeElement).toBe(editButton());
  });

  it("when the response says canEdit: false, focus goes to the article", async () => {
    await setup(myPost(), { response: { canEdit: false } });
    fireEvent.click(editButton());
    fireEvent.change(screen.getByRole("textbox", { name: "Post text" }), { target: { value: "Hello world" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    expect(screen.queryByRole("button", { name: "Edit your post" })).toBeNull();
    expect(document.activeElement).toBe(document.querySelector("article.pf-post"));
  });

  it("a newer prop from the parent wins over the saved copy; an older one doesn't", async () => {
    const { client } = blockClient(miaUser);
    vi.spyOn(client, "editPost").mockImplementation(async (_id, req) => ({ ...myPost(), body: req.body, editedAt: EDITED }));
    let setPost: (p: Post) => void = () => {};
    function Harness() {
      const [p, set] = useState<Post>(myPost());
      setPost = set;
      return <PostCard post={p} />;
    }
    await renderWith(client, <Harness />, "/", miaUser);
    fireEvent.click(editButton());
    fireEvent.change(screen.getByRole("textbox", { name: "Post text" }), { target: { value: "Saved here" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    expect(document.querySelector(".pf-post__body")!.textContent).toBe("Saved here");
    // A stale parent copy (never edited) doesn't undo the save.
    act(() => setPost(myPost({ body: "Stale", hearts: 1 })));
    expect(document.querySelector(".pf-post__body")!.textContent).toBe("Saved here");
    // A newer edit (another tab, refetched) wins.
    act(() => setPost(myPost({ body: "From another tab", editedAt: "2026-12-18T16:00:00.000Z" })));
    expect(document.querySelector(".pf-post__body")!.textContent).toBe("From another tab");
  });

  it("other people's posts never show Edit, even with canEdit (defensive: it's the server's flag)", async () => {
    const { client } = blockClient(miaUser);
    await renderWith(client, <PostCard post={socialPost("p2", { author: samRef, body: "Hi", canEdit: false })} />, "/", miaUser);
    expect(screen.queryByRole("button", { name: "Edit your post" })).toBeNull();
  });
});

describe("PostCard F053: the Edited label", () => {
  it("markup: the dot, time with dateTime and title, the sr-only relative time", async () => {
    const { client } = blockClient(miaUser);
    await renderWith(client, <PostCard post={myPost({ editedAt: EDITED })} />, "/", miaUser);
    const label = document.querySelector<HTMLElement>(".pf-post__who .pf-post__edited")!;
    expect(label.tagName).toBe("SPAN");
    expect(label.className).toBe("pf-post__edited pf-muted");
    const dot = label.previousElementSibling!;
    expect(dot.getAttribute("aria-hidden")).toBe("true");
    expect(dot.textContent).toBe(` ${DOT} `);
    // After the time link.
    expect(dot.previousElementSibling!.className).toContain("pf-post__time");
    const time = label.querySelector("time")!;
    expect(time.getAttribute("dateTime")).toBe(EDITED);
    expect(time.getAttribute("title")).toBe(`Edited ${formatDateTime(EDITED)}`);
    expect(time.textContent).toBe("Edited");
    const sr = label.querySelector(".pf-sr-only")!;
    expect(sr.textContent).toBe(` ${timeAgo(EDITED)}`);
    expect(label.closest("a, button")).toBeNull();
  });

  it("absent for null, empty and missing editedAt", async () => {
    const { client } = blockClient(miaUser);
    for (const editedAt of [null, "", undefined]) {
      const r = await renderWith(client, <PostCard post={myPost({ editedAt })} />, "/", miaUser);
      expect(document.querySelector(".pf-post__edited")).toBeNull();
      r.unmount();
    }
  });

  it("stays while the editor is open", async () => {
    await setup(myPost({ editedAt: EDITED }));
    fireEvent.click(editButton());
    expect(document.querySelector(".pf-post__edited")).not.toBeNull();
  });
});
