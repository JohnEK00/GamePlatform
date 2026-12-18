// F046 section 0.10: MentionAutocomplete (through CommentForm, its simplest host). Fake timers, a mocked client.
// ASCII only.
import { act, fireEvent, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type ApiClient } from "../api/client";
import type { MentionSuggestion, MentionSuggestions, UserRef } from "../api/types";
import { CommentForm } from "../components/CommentForm";
import { blockClient, samRef } from "./blockFixtures";
import { miaUser } from "./postFixtures";
import { deferred } from "./postReplyFixtures";
import { renderWith } from "./postRender";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

const sandra: UserRef = { id: "u21", username: "sandra", displayName: "Sandra Long-Name", avatarUrl: null };
const sara: UserRef = { id: "u22", username: "sara", displayName: "", avatarUrl: null };
const sug = (user: UserRef, following = false): MentionSuggestion => ({ user, following });
const res = (...items: MentionSuggestion[]): MentionSuggestions => ({ items });

function Host({ onSubmit, onCancel }: { onSubmit: (b: string) => void; onCancel?: () => void }) {
  const [value, setValue] = useState("");
  return (
    <>
      <CommentForm
        inputId="reply-input"
        formId="reply-form-c1"
        formLabel="Reply to Leo"
        label="Reply text"
        submitLabel="Reply"
        value={value}
        onChange={setValue}
        onSubmit={onSubmit}
        onCancel={onCancel}
      />
      <button type="button">after</button>
    </>
  );
}

type Impl = (q: string, signal?: AbortSignal) => Promise<MentionSuggestions>;

async function setup(impl: Impl, opts: { blocked?: string[]; cancel?: boolean } = {}) {
  const { client } = blockClient(miaUser, opts.blocked ?? []);
  const suggest = vi.spyOn(client as ApiClient, "mentionSuggestions").mockImplementation(impl);
  const onSubmit = vi.fn();
  const onCancel = vi.fn();
  await renderWith(client, <Host onSubmit={onSubmit} onCancel={opts.cancel === false ? undefined : onCancel} />, "/games/g1", miaUser);
  vi.useFakeTimers();
  const input = screen.getByLabelText("Reply text") as HTMLTextAreaElement;
  act(() => input.focus());
  return { client, suggest, onSubmit, onCancel, input };
}

/** Types `value` (the caret ends at the end, as after typing). */
function type(input: HTMLTextAreaElement, value: string) {
  fireEvent.change(input, { target: { value } });
}

async function settle(ms = 150) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
  await act(async () => {});
}

const listbox = () => screen.queryByRole("listbox", { name: "Suggested people" });
const options = () => screen.queryAllByRole("option");
const names = () => options().map((o) => o.querySelector(".pf-mention-list__handle")!.textContent);
const live = () => document.querySelector(".pf-mention-field [aria-live='polite']")!.textContent;

describe("MentionAutocomplete requests (F046 section 0.10)", () => {
  it("no request before 150 ms, one after, with the typed query and a signal", async () => {
    const { suggest, input } = await setup(async () => res(sug(sandra), sug(samRef, true)));
    type(input, "Hey @Sa");
    await settle(149);
    expect(suggest).not.toHaveBeenCalled();
    await settle(1);
    expect(suggest).toHaveBeenCalledTimes(1);
    expect(suggest.mock.calls[0][0]).toBe("Sa");
    expect(suggest.mock.calls[0][1]).toBeInstanceOf(AbortSignal);
    expect(names()).toEqual(["@sandra", "@sam"]);
  });

  it("debounces: only the last query of a burst is requested", async () => {
    const { suggest, input } = await setup(async () => res(sug(samRef)));
    type(input, "@s");
    await settle(100);
    type(input, "@sa");
    await settle(100);
    type(input, "@sam");
    await settle(150);
    expect(suggest.mock.calls.map((c) => c[0])).toEqual(["sam"]);
  });

  it("just @ opens nothing; a caret mid-word or after x@ opens nothing", async () => {
    const { suggest, input } = await setup(async () => res(sug(samRef)));
    type(input, "Hey @");
    await settle();
    type(input, "mail x@sa");
    await settle();
    expect(suggest).not.toHaveBeenCalled();
    expect(listbox()).toBeNull();
  });

  it("a stale response is ignored and its request aborted; the previous list stays while a request runs", async () => {
    const d1 = deferred<MentionSuggestions>();
    const d2 = deferred<MentionSuggestions>();
    const d3 = deferred<MentionSuggestions>();
    const queue = [d1, d2, d3];
    const { suggest, input } = await setup(() => queue.shift()!.promise);
    type(input, "@sa");
    await settle();
    type(input, "@sam");
    await settle();
    expect(suggest).toHaveBeenCalledTimes(2);
    const firstSignal = suggest.mock.calls[0][1]!;
    expect(firstSignal.aborted).toBe(true);
    await act(async () => d2.resolve(res(sug(samRef))));
    expect(names()).toEqual(["@sam"]);
    // The older response arrives late: ignored.
    await act(async () => d1.resolve(res(sug(sandra), sug(sara))));
    expect(names()).toEqual(["@sam"]);
    // A new query: the current list stays (no spinner) until its response arrives.
    type(input, "@samu");
    await settle();
    expect(names()).toEqual(["@sam"]);
    await act(async () => d3.resolve(res(sug({ ...samRef, id: "u50", username: "samuel" }))));
    expect(names()).toEqual(["@samuel"]);
  });

  it("a cached query doesn't refetch (per lowercased query)", async () => {
    const { suggest, input } = await setup(async (q) => (q.toLowerCase() === "sa" ? res(sug(sandra), sug(samRef)) : res(sug(samRef))));
    type(input, "@sa");
    await settle();
    type(input, "@sam");
    await settle();
    type(input, "@SA");
    // Shown at once from the cache.
    await act(async () => {});
    expect(names()).toEqual(["@sandra", "@sam"]);
    await settle();
    expect(suggest).toHaveBeenCalledTimes(2);
  });

  it("an empty result and a 429 close the list silently; later queries still ask", async () => {
    let next: () => Promise<MentionSuggestions> = async () => res();
    const { suggest, input } = await setup(() => next());
    type(input, "@zz");
    await settle();
    expect(listbox()).toBeNull();
    next = async () => res(sug(samRef));
    type(input, "@sam");
    await settle();
    expect(listbox()).not.toBeNull();
    next = async () => {
      throw new ApiError("rate_limited", "Slow down", 429);
    };
    type(input, "@samx");
    await settle();
    expect(listbox()).toBeNull();
    expect(document.querySelector("[role='alert']")).toBeNull();
    next = async () => res(sug(samRef));
    type(input, "@s");
    await settle();
    expect(suggest).toHaveBeenCalledTimes(4);
    expect(listbox()).not.toBeNull();
  });

  it("a 404 (older server) turns autocomplete off for the session", async () => {
    const { suggest, input } = await setup(async () => {
      throw new ApiError("not_found", "Not found", 404);
    });
    type(input, "@sa");
    await settle();
    expect(suggest).toHaveBeenCalledTimes(1);
    type(input, "@sam");
    await settle();
    type(input, "@other");
    await settle();
    expect(suggest).toHaveBeenCalledTimes(1);
    expect(listbox()).toBeNull();
    expect(input.getAttribute("aria-autocomplete")).toBe("list");
  });

  it("users in the block store are dropped", async () => {
    const { input } = await setup(async () => res(sug(sandra), sug(samRef, true)), { blocked: [samRef.id] });
    type(input, "@sa");
    await settle();
    expect(names()).toEqual(["@sandra"]);
    expect(live()).toBe("1 person found. Press Enter to insert.");
  });
});

describe("MentionAutocomplete markup and ARIA (F046 section 0.10)", () => {
  it("the listbox, options, Following badge, and the textarea attributes set and removed", async () => {
    const { input } = await setup(async () => res(sug(sandra), sug(samRef, true), sug(sara)));
    expect(input.getAttribute("aria-autocomplete")).toBe("list");
    expect(input.hasAttribute("aria-controls")).toBe(false);
    expect(input.hasAttribute("aria-activedescendant")).toBe(false);
    // The textarea keeps its native textbox role.
    expect(input.hasAttribute("role")).toBe(false);
    expect(input.hasAttribute("aria-expanded")).toBe(false);
    type(input, "Hi @sa");
    await settle();
    const list = listbox()!;
    expect(list.tagName).toBe("UL");
    expect(list.className).toBe("pf-mention-list");
    // Rendered right after the textarea.
    expect(input.nextElementSibling).toBe(list);
    expect(input.getAttribute("aria-controls")).toBe(list.id);
    const opts = options();
    expect(opts.map((o) => o.id)).toEqual([0, 1, 2].map((i) => `${list.id}-opt-${i}`));
    expect(input.getAttribute("aria-activedescendant")).toBe(opts[0].id);
    expect(opts.map((o) => o.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);
    // Avatar, display name (username when empty), @username, Following badge.
    expect(opts[0].querySelector(".pf-avatar")).not.toBeNull();
    expect(opts[0].querySelector(".pf-mention-list__name")!.textContent).toBe("Sandra Long-Name");
    expect(opts[2].querySelector(".pf-mention-list__name")!.textContent).toBe("sara");
    expect(opts.map((o) => o.querySelector(".pf-badge")?.textContent ?? null)).toEqual([null, "Following", null]);
    expect(live()).toBe("3 people found. Use the up and down arrow keys to choose, and Enter to insert.");
    // Closing removes both attributes; nothing is read on close.
    fireEvent.keyDown(input, { key: "Escape" });
    expect(listbox()).toBeNull();
    expect(input.hasAttribute("aria-controls")).toBe(false);
    expect(input.hasAttribute("aria-activedescendant")).toBe(false);
    expect(input.getAttribute("aria-autocomplete")).toBe("list");
    expect(live()).toBe("");
  });

  it("the cap hint appears with 6 distinct names and is in aria-describedby; not with 5", async () => {
    const { input } = await setup(async () => res());
    type(input, "@a1b @b2c @c3d @d4e @e5f @a1b ok");
    expect(document.querySelector(".pf-mention-hint")).toBeNull();
    expect(input.getAttribute("aria-describedby")).toBe("reply-input-hint");
    type(input, "@a1b @b2c @c3d @d4e @e5f @f6g ok");
    const hint = document.querySelector<HTMLElement>("p.pf-mention-hint")!;
    expect(hint.textContent).toBe("Only the first 5 people you mention are linked and notified.");
    expect(input.getAttribute("aria-describedby")!.split(" ")).toEqual(["reply-input-hint", hint.id]);
    // Not an error: posting stays enabled.
    expect(hint.getAttribute("role")).toBeNull();
    expect((screen.getByRole("button", { name: "Reply" }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("MentionAutocomplete keyboard (F046 section 0.10)", () => {
  const three = async () => res(sug(sandra), sug(samRef, true), sug(sara));

  it("ArrowDown / ArrowUp move the active option and wrap", async () => {
    const { input } = await setup(three);
    type(input, "@sa");
    await settle();
    const ids = options().map((o) => o.id);
    expect(fireEvent.keyDown(input, { key: "ArrowUp" })).toBe(false);
    expect(input.getAttribute("aria-activedescendant")).toBe(ids[2]);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.getAttribute("aria-activedescendant")).toBe(ids[0]);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.getAttribute("aria-activedescendant")).toBe(ids[2]);
    expect(options()[2].getAttribute("aria-selected")).toBe("true");
  });

  it("Enter inserts the active option (no newline, no submit) and keeps focus; the list closes", async () => {
    const { input, onSubmit } = await setup(three);
    type(input, "Hey @sa");
    await settle();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(false);
    expect(input.value).toBe("Hey @sam ");
    expect(input.selectionStart).toBe(9);
    expect(input.selectionEnd).toBe(9);
    expect(document.activeElement).toBe(input);
    expect(onSubmit).not.toHaveBeenCalled();
    await settle();
    expect(listbox()).toBeNull();
    // The counter saw the change (the normal onChange path).
    expect(document.getElementById("reply-input-hint")!.textContent).toContain("9/2000");
  });

  it("an insert before existing whitespace adds no space; the inserted name doesn't reopen the list", async () => {
    const { input, suggest } = await setup(three);
    type(input, "Hey @sa there");
    act(() => input.setSelectionRange(7, 7));
    fireEvent.select(input);
    await settle();
    expect(suggest).toHaveBeenCalledWith("sa", expect.anything());
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe("Hey @sandra there");
    expect(input.selectionStart).toBe(11);
    await settle();
    expect(listbox()).toBeNull();
    expect(suggest).toHaveBeenCalledTimes(1);
  });

  it("Ctrl+Enter still submits while the list is open", async () => {
    const { input, onSubmit } = await setup(three);
    type(input, "Hey @sa");
    await settle();
    fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
    expect(onSubmit).toHaveBeenCalledWith("Hey @sa");
  });

  it("Escape closes only the list (the reply form isn't cancelled) and doesn't reopen until the query changes", async () => {
    const { input, onCancel } = await setup(three);
    type(input, "@sa");
    await settle();
    expect(fireEvent.keyDown(input, { key: "Escape" })).toBe(false);
    expect(listbox()).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.keyUp(input, { key: "Escape" });
    fireEvent.select(input);
    await settle();
    expect(listbox()).toBeNull();
    // With the list closed, Escape cancels the reply form as before.
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
    // A changed query reopens it.
    type(input, "@sam");
    await settle();
    expect(listbox()).not.toBeNull();
  });

  it("Escape's propagation is stopped (a dialog around the form doesn't close)", async () => {
    const { input } = await setup(three, { cancel: false });
    const outer = vi.fn();
    document.addEventListener("keydown", outer);
    type(input, "@sa");
    await settle();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(outer).not.toHaveBeenCalled();
    document.removeEventListener("keydown", outer);
  });

  it("Tab and Shift+Tab close the list and aren't prevented (focus moves as usual)", async () => {
    const { input } = await setup(three);
    type(input, "@sa");
    await settle();
    expect(fireEvent.keyDown(input, { key: "Tab" })).toBe(true);
    expect(listbox()).toBeNull();
    type(input, "@sam");
    await settle();
    expect(listbox()).not.toBeNull();
    expect(fireEvent.keyDown(input, { key: "Tab", shiftKey: true })).toBe(true);
    expect(listbox()).toBeNull();
  });

  it("keys behave as usual while the list is closed", async () => {
    const { input } = await setup(three);
    type(input, "hello");
    expect(fireEvent.keyDown(input, { key: "ArrowDown" })).toBe(true);
    expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(true);
  });

  it("blur closes the list; an IME composition keeps it closed", async () => {
    const { input } = await setup(three);
    type(input, "@sa");
    await settle();
    act(() => input.blur());
    expect(listbox()).toBeNull();
    act(() => input.focus());
    await settle();
    expect(listbox()).not.toBeNull();
    fireEvent.compositionStart(input);
    expect(listbox()).toBeNull();
    fireEvent.compositionEnd(input);
    await settle();
    expect(listbox()).not.toBeNull();
  });
});

describe("MentionAutocomplete pointer and touch (F046 section 0.10)", () => {
  it("pointerdown is prevented (focus and the keyboard stay); click inserts", async () => {
    const { input } = await setup(async () => res(sug(sandra), sug(samRef)));
    type(input, "Hi @sa");
    await settle();
    const opt = options()[1];
    expect(fireEvent.pointerDown(opt)).toBe(false);
    expect(fireEvent.mouseDown(opt)).toBe(false);
    expect(document.activeElement).toBe(input);
    fireEvent.click(opt);
    expect(input.value).toBe("Hi @sam ");
    expect(document.activeElement).toBe(input);
  });
});
