// F046: mention links in post replies, and the autocomplete in the reply form. ASCII only.
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Page, PostReply } from "../api/types";
import { PostThread } from "../components/PostThread";
import { blockClient, samRef } from "./blockFixtures";
import { miaUser } from "./postFixtures";
import { kaiRef, reply, socialPost } from "./postReplyFixtures";
import { renderWith } from "./postRender";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

const pageOf = (items: PostReply[]): Page<PostReply> => ({ items, total: items.length, page: 1, perPage: 200 });

async function setup(replies: PostReply[], blocked: string[] = []) {
  const { client } = blockClient(miaUser, blocked);
  vi.spyOn(client, "listPostReplies").mockResolvedValue(pageOf(replies));
  const create = vi.spyOn(client, "createPostReply");
  const suggest = vi.spyOn(client, "mentionSuggestions").mockResolvedValue({ items: [{ user: samRef, following: true }] });
  await renderWith(client, <PostThread post={socialPost("p1", { replyCount: replies.length })} onPostChange={() => {}} />, "/p/p1", miaUser);
  return { client, create, suggest };
}

describe("PostReplyItem mentions (F046 section 0.4)", () => {
  it("@sam links to /u/sam; an unknown name stays text", async () => {
    await setup([reply("r1", { author: kaiRef, body: "Agreed @Sam, ask @nobody", mentions: [samRef] })]);
    const body = document.querySelector<HTMLElement>("#reply-r1 .pf-post__body")!;
    const link = within(body).getByRole("link", { name: "@Sam" });
    expect(link.getAttribute("href")).toBe("/u/sam");
    expect(link.className).toBe("pf-mention");
    expect(within(body).queryByRole("link", { name: "@nobody" })).toBeNull();
    expect(body.textContent).toBe("Agreed @Sam, ask @nobody");
  });

  it("the \"Replying to\" line is metadata, not a mention, and is unchanged", async () => {
    await setup([reply("r1", { author: kaiRef, replyTo: samRef, body: "ok", mentions: [] })]);
    const line = document.querySelector<HTMLElement>("#reply-r1 .pf-post-reply__replyto")!;
    expect(line.querySelector("a.pf-mention")).toBeNull();
    expect(within(line).getByRole("link", { name: "@sam" }).getAttribute("href")).toBe("/u/sam");
  });

  it("a collapsed (blocked) reply shows no link until Show", async () => {
    await setup([reply("r1", { author: samRef, body: "Hi @kai", mentions: [kaiRef] })], [samRef.id]);
    expect(document.querySelector("a.pf-mention")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show reply by @sam" }));
    expect(document.querySelector("a.pf-mention")!.getAttribute("href")).toBe("/u/kai");
  });
});

describe("PostReplyForm autocomplete (F046 section 0.10)", () => {
  it("is wired in: suggestions after the debounce, Enter inserts without posting, Ctrl+Enter posts the text", async () => {
    const { create, suggest } = await setup([]);
    create.mockImplementation(async (_id, req) => reply("new", { body: req.body }));
    vi.useFakeTimers();
    const input = screen.getByRole("textbox", { name: "Reply text" }) as HTMLTextAreaElement;
    expect(input.getAttribute("aria-autocomplete")).toBe("list");
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "Thanks @sa" } });
    await act(async () => {
      vi.advanceTimersByTime(150);
    });
    await act(async () => {});
    expect(suggest).toHaveBeenCalledWith("sa", expect.anything());
    const list = screen.getByRole("listbox", { name: "Suggested people" });
    expect(input.getAttribute("aria-controls")).toBe(list.id);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe("Thanks @sam ");
    expect(create).not.toHaveBeenCalled();
    // The counter sees the inserted text.
    expect(document.querySelector(".pf-post-reply-form .pf-post-composer__count")!.textContent).toBe("11 / 500");
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
    });
    expect(create).toHaveBeenCalledWith("p1", { body: "Thanks @sam", replyToId: null });
  });

  it("the cap hint joins aria-describedby", async () => {
    await setup([]);
    const input = screen.getByRole("textbox", { name: "Reply text" }) as HTMLTextAreaElement;
    const before = input.getAttribute("aria-describedby")!;
    fireEvent.change(input, { target: { value: "@a1b @b2c @c3d @d4e @e5f @f6g" } });
    const hint = document.querySelector<HTMLElement>(".pf-post-reply-form p.pf-mention-hint")!;
    expect(hint.textContent).toBe("Only the first 5 people you mention are linked and notified.");
    expect(input.getAttribute("aria-describedby")).toBe(`${before} ${hint.id}`);
  });
});
