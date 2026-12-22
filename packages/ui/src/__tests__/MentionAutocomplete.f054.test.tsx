// F054 section 0.10: game tag suggestions after `#` in useMentionAutocomplete (`tags: true`). Fake timers, a mocked
// client. ASCII only.
import { act, fireEvent, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type ApiClient } from "../api/client";
import type { MentionSuggestions, Page, PostReply, TagSuggestions } from "../api/types";
import { CommentForm } from "../components/CommentForm";
import { describedBy, useMentionAutocomplete } from "../components/MentionAutocomplete";
import { PostThread } from "../components/PostThread";
import { blockClient, samRef } from "./blockFixtures";
import { miaUser } from "./postFixtures";
import { socialPost } from "./postReplyFixtures";
import { renderWith } from "./postRender";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

/** A minimal composer host: the hook on a labelled textarea, with `tags` as given. */
function Host({ tags }: { tags?: boolean }) {
  const [value, setValue] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
  const ac = useMentionAutocomplete({ textareaRef: ref, value, onChange: setValue, tags });
  return (
    <form>
      <div className="pf-mention-field">
        <textarea
          ref={ref}
          aria-label="Post text"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          {...ac.textareaProps}
          aria-describedby={describedBy(ac.hintId)}
        />
        {ac.list}
      </div>
      {ac.hint}
    </form>
  );
}

const tagRes = (...items: [string, number][]): TagSuggestions => ({ items: items.map(([tag, count]) => ({ tag, count })) });

type TagImpl = (q: string, signal?: AbortSignal) => Promise<TagSuggestions>;

async function setup(tagImpl: TagImpl, opts: { tags?: boolean; mentions?: () => Promise<MentionSuggestions> } = {}) {
  const { client } = blockClient(miaUser, []);
  const tagSpy = vi.spyOn(client as ApiClient, "tagSuggestions").mockImplementation(tagImpl);
  const mentionSpy = vi.spyOn(client as ApiClient, "mentionSuggestions").mockImplementation(opts.mentions ?? (async () => ({ items: [{ user: samRef, following: false }] })));
  await renderWith(client, <Host tags={opts.tags ?? true} />, "/", miaUser);
  vi.useFakeTimers();
  const input = screen.getByLabelText("Post text") as HTMLTextAreaElement;
  act(() => input.focus());
  return { client, tagSpy, mentionSpy, input };
}

function type(input: HTMLTextAreaElement, value: string) {
  fireEvent.change(input, { target: { value } });
}

async function settle(ms = 150) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
  await act(async () => {});
}

const tagList = () => screen.queryByRole("listbox", { name: "Suggested tags" });
const peopleList = () => screen.queryByRole("listbox", { name: "Suggested people" });
const live = () => document.querySelector(".pf-mention-field [aria-live='polite']")!.textContent;

describe("tag suggestions (F054 section 0.10)", () => {
  it("#pu requests tagSuggestions(\"pu\") after 150 ms; the list, options and live text", async () => {
    const { tagSpy, mentionSpy, input } = await setup(async () => tagRes(["puzzle", 214], ["pub-crawl", 1]));
    type(input, "Love #pu");
    await settle(149);
    expect(tagSpy).not.toHaveBeenCalled();
    await settle(1);
    expect(tagSpy).toHaveBeenCalledTimes(1);
    expect(tagSpy.mock.calls[0][0]).toBe("pu");
    expect(tagSpy.mock.calls[0][1]).toBeInstanceOf(AbortSignal);
    expect(mentionSpy).not.toHaveBeenCalled();
    const list = tagList()!;
    expect(list.className).toBe("pf-mention-list");
    expect(input.getAttribute("aria-controls")).toBe(list.id);
    const opts = screen.getAllByRole("option");
    expect(opts.map((o) => o.className)).toEqual(["pf-mention-list__option pf-mention-list__option--tag", "pf-mention-list__option pf-mention-list__option--tag"]);
    expect(opts.map((o) => o.querySelector(".pf-mention-list__name")!.textContent)).toEqual(["#puzzle", "#pub-crawl"]);
    expect(opts.map((o) => o.querySelector(".pf-mention-list__handle")!.textContent)).toEqual(["214 games", "1 game"]);
    // No avatar, no badge.
    expect(list.querySelector(".pf-avatar")).toBeNull();
    expect(list.querySelector(".pf-badge")).toBeNull();
    expect(input.getAttribute("aria-activedescendant")).toBe(opts[0].id);
    expect(live()).toBe("2 tags found. Use the up and down arrow keys to choose, and Enter to insert.");
  });

  it("Enter inserts #puzzle and a space with the caret after it; the list closes and doesn't reopen", async () => {
    const { tagSpy, input } = await setup(async () => tagRes(["puzzle", 214]));
    type(input, "Love #Pu");
    await settle();
    expect(live()).toBe("1 tag found. Press Enter to insert.");
    expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(false);
    expect(input.value).toBe("Love #puzzle ");
    expect(input.selectionStart).toBe(13);
    expect(input.selectionEnd).toBe(13);
    expect(document.activeElement).toBe(input);
    await settle();
    expect(tagList()).toBeNull();
    expect(tagSpy).toHaveBeenCalledTimes(1);
  });

  it("before existing whitespace no space is added; a click inserts too", async () => {
    const { input } = await setup(async () => tagRes(["puzzle", 214], ["pixel-art", 9]));
    type(input, "#p games");
    act(() => input.setSelectionRange(2, 2));
    fireEvent.select(input);
    await settle();
    const opt = screen.getAllByRole("option")[1];
    expect(fireEvent.pointerDown(opt)).toBe(false);
    fireEvent.click(opt);
    expect(input.value).toBe("#pixel-art games");
    expect(input.selectionStart).toBe(10);
  });

  it("ArrowDown moves the active option; Escape closes until the query changes", async () => {
    const { input } = await setup(async () => tagRes(["puzzle", 214], ["pixel-art", 9]));
    type(input, "#p");
    await settle();
    const ids = screen.getAllByRole("option").map((o) => o.id);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.getAttribute("aria-activedescendant")).toBe(ids[1]);
    expect(fireEvent.keyDown(input, { key: "Escape" })).toBe(false);
    expect(tagList()).toBeNull();
    expect(input.hasAttribute("aria-controls")).toBe(false);
    expect(live()).toBe("");
    type(input, "#pi");
    await settle();
    expect(tagList()).not.toBeNull();
  });

  it("# alone, C#pu and invalid items open nothing; items are cached per lowercased query", async () => {
    const { tagSpy, input } = await setup(async (q) => (q.toLowerCase() === "zz" ? tagRes(["tower defense", 3], ["Zz", 1]) : tagRes(["puzzle", 214])));
    type(input, "Love #");
    await settle();
    type(input, "C#pu");
    await settle();
    expect(tagSpy).not.toHaveBeenCalled();
    type(input, "#zz");
    await settle();
    expect(tagSpy).toHaveBeenCalledTimes(1);
    expect(tagList()).toBeNull();
    type(input, "#pu");
    await settle();
    type(input, "#PU");
    await act(async () => {});
    expect(tagList()).not.toBeNull();
    await settle();
    expect(tagSpy).toHaveBeenCalledTimes(2);
  });

  it("@ still works with tags: true", async () => {
    const { tagSpy, mentionSpy, input } = await setup(async () => tagRes(["puzzle", 214]));
    type(input, "Hi @sa");
    await settle();
    expect(mentionSpy).toHaveBeenCalledWith("sa", expect.anything());
    expect(tagSpy).not.toHaveBeenCalled();
    expect(peopleList()).not.toBeNull();
    expect(tagList()).toBeNull();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe("Hi @sam ");
  });

  it("without tags, #pu requests nothing (the hook's default)", async () => {
    const { tagSpy, input } = await setup(async () => tagRes(["puzzle", 214]), { tags: false });
    type(input, "#pu");
    await settle();
    expect(tagSpy).not.toHaveBeenCalled();
    expect(tagList()).toBeNull();
  });

  it("a 404 turns tag suggestions off for the session but leaves mentions on", async () => {
    const { tagSpy, mentionSpy, input } = await setup(async () => {
      throw new ApiError("not_found", "Not found", 404);
    });
    type(input, "#pu");
    await settle();
    expect(tagSpy).toHaveBeenCalledTimes(1);
    type(input, "#puz");
    await settle();
    expect(tagSpy).toHaveBeenCalledTimes(1);
    type(input, "#puz @sa");
    await settle();
    expect(mentionSpy).toHaveBeenCalledTimes(1);
    expect(peopleList()).not.toBeNull();
  });

  it("other errors (429, 503) close silently; later queries still ask", async () => {
    let next: TagImpl = async () => {
      throw new ApiError("rate_limited", "Slow down", 429);
    };
    const { tagSpy, input } = await setup((q) => next(q));
    type(input, "#pu");
    await settle();
    expect(tagList()).toBeNull();
    expect(document.querySelector("[role='alert']")).toBeNull();
    next = async () => {
      throw new ApiError("unavailable", "Busy", 503);
    };
    type(input, "#puz");
    await settle();
    expect(tagList()).toBeNull();
    next = async () => tagRes(["puzzle", 214]);
    type(input, "#puzz");
    await settle();
    expect(tagSpy).toHaveBeenCalledTimes(3);
    expect(tagList()).not.toBeNull();
  });
});

describe("the #tags cap hint (F054 section 0.10)", () => {
  it("6 distinct tags show the hint in aria-describedby; 5 don't", async () => {
    const { input } = await setup(async () => tagRes());
    type(input, "#aa #bb #cc #dd #ee #aa ok");
    expect(document.querySelector(".pf-mention-hint")).toBeNull();
    expect(input.hasAttribute("aria-describedby")).toBe(false);
    type(input, "#aa #bb #cc #dd #ee #ff ok");
    const hint = document.querySelector<HTMLElement>("p.pf-mention-hint.pf-small")!;
    expect(hint.textContent).toBe("Only the first 5 #tags are linked.");
    expect(hint.id.endsWith("-tag-hint")).toBe(true);
    expect(input.getAttribute("aria-describedby")).toBe(hint.id);
  });

  it("with 6 mentions too, both hints show and aria-describedby lists both ids", async () => {
    const { input } = await setup(async () => tagRes(), { mentions: async () => ({ items: [] }) });
    type(input, "@a1b @b2c @c3d @d4e @e5f @f6g #aa #bb #cc #dd #ee #ff ok");
    const hints = Array.from(document.querySelectorAll<HTMLElement>("p.pf-mention-hint"));
    expect(hints.map((h) => h.textContent)).toEqual(["Only the first 5 people you mention are linked and notified.", "Only the first 5 #tags are linked."]);
    expect(input.getAttribute("aria-describedby")!.split(" ")).toEqual(hints.map((h) => h.id));
  });

  it("without tags, no #tags hint", async () => {
    const { input } = await setup(async () => tagRes(), { tags: false });
    type(input, "#aa #bb #cc #dd #ee #ff ok");
    expect(document.querySelector(".pf-mention-hint")).toBeNull();
  });
});

describe("composer wiring (F054 section 0.10)", () => {
  it("the reply form in PostThread suggests tags", async () => {
    const { client } = blockClient(miaUser, []);
    const pageOf: Page<PostReply> = { items: [], total: 0, page: 1, perPage: 200 };
    vi.spyOn(client, "listPostReplies").mockResolvedValue(pageOf);
    const tagSpy = vi.spyOn(client, "tagSuggestions").mockResolvedValue(tagRes(["puzzle", 214]));
    await renderWith(client, <PostThread post={socialPost("p1", { replyCount: 0 })} onPostChange={() => {}} />, "/p/p1", miaUser);
    vi.useFakeTimers();
    const input = screen.getByRole("textbox", { name: "Reply text" }) as HTMLTextAreaElement;
    act(() => input.focus());
    type(input, "So #pu");
    await settle();
    expect(tagSpy).toHaveBeenCalledWith("pu", expect.anything());
    expect(tagList()).not.toBeNull();
  });

  it("CommentForm doesn't suggest tags", async () => {
    const { client } = blockClient(miaUser, []);
    const tagSpy = vi.spyOn(client, "tagSuggestions").mockResolvedValue(tagRes(["puzzle", 214]));
    function CommentHost() {
      const [value, setValue] = useState("");
      return (
        <CommentForm inputId="c-input" formId="c-form" formLabel="Comment" label="Comment text" submitLabel="Post" value={value} onChange={setValue} onSubmit={() => {}} />
      );
    }
    await renderWith(client, <CommentHost />, "/games/g1", miaUser);
    vi.useFakeTimers();
    const input = screen.getByLabelText("Comment text") as HTMLTextAreaElement;
    act(() => input.focus());
    type(input, "#pu #aa #bb #cc #dd #ee #ff");
    type(input, "#pu");
    await settle();
    expect(tagSpy).not.toHaveBeenCalled();
    expect(tagList()).toBeNull();
    type(input, "#aa #bb #cc #dd #ee #ff ok");
    expect(document.querySelector(".pf-mention-hint")).toBeNull();
  });
});
