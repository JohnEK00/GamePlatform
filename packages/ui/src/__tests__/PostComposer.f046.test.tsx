// F046 section 0.10: the autocomplete in the post composer; drafts and the counter see inserted text. ASCII only.
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PostComposer } from "../components/PostComposer";
import { readPostDraft } from "../postDraft";
import { samRef } from "./blockFixtures";
import { miaUser, post } from "./postFixtures";
import { makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

async function setup() {
  const client = makeClient(miaUser);
  const create = vi.spyOn(client, "createPost").mockImplementation(async (req) => post("new", { body: req.body, canDelete: true }));
  const suggest = vi.spyOn(client, "mentionSuggestions").mockResolvedValue({
    items: [
      { user: { id: "u21", username: "sandra", displayName: "Sandra", avatarUrl: null }, following: false },
      { user: samRef, following: true },
    ],
  });
  await renderWith(client, <PostComposer />, "/u/mia/posts", miaUser);
  const form = screen.getByRole("form", { name: "New post" });
  const input = screen.getByLabelText("Post text") as HTMLTextAreaElement;
  return { client, create, suggest, form, input };
}

describe("PostComposer F046", () => {
  it("suggests after @, ArrowDown + Enter inserts @sam, and the counter and the draft see it", async () => {
    const { input, form, suggest, create } = await setup();
    vi.useFakeTimers();
    expect(input.getAttribute("aria-autocomplete")).toBe("list");
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "Hey @sa" } });
    await act(async () => {
      vi.advanceTimersByTime(150);
    });
    await act(async () => {});
    expect(suggest).toHaveBeenCalledTimes(1);
    expect(suggest.mock.calls[0][0]).toBe("sa");
    const list = within(form).getByRole("listbox", { name: "Suggested people" });
    // The list is docked in the field wrapper, right after the textarea.
    expect(input.parentElement!.className).toBe("pf-mention-field");
    expect(input.nextElementSibling).toBe(list);
    const opts = within(list).getAllByRole("option");
    expect(opts[0].getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.getAttribute("aria-activedescendant")).toBe(opts[1].id);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe("Hey @sam ");
    expect(document.activeElement).toBe(input);
    expect(create).not.toHaveBeenCalled();
    expect(form.querySelector(".pf-post-composer__count")!.textContent).toBe("8 / 500");
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    expect(readPostDraft(miaUser.id)?.body).toBe("Hey @sam ");
    expect(within(form).queryByRole("listbox")).toBeNull();
  });

  it("the cap hint shows with more than 5 distinct names, joins aria-describedby, and Post stays enabled", async () => {
    const { input, form } = await setup();
    const before = input.getAttribute("aria-describedby")!.split(" ");
    fireEvent.change(input, { target: { value: "@a1b @b2c @c3d @d4e @e5f @f6g" } });
    const hint = form.querySelector<HTMLElement>("p.pf-mention-hint")!;
    expect(hint.textContent).toBe("Only the first 5 people you mention are linked and notified.");
    expect(input.getAttribute("aria-describedby")!.split(" ")).toEqual([...before, hint.id]);
    expect((within(form).getByRole("button", { name: "Post" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.change(input, { target: { value: "@a1b @b2c @c3d @d4e @e5f" } });
    expect(form.querySelector("p.pf-mention-hint")).toBeNull();
    expect(input.getAttribute("aria-describedby")!.split(" ")).toEqual(before);
  });
});
