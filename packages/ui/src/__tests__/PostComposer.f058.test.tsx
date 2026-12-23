// F058 section 0.3: `?tag=` prefills `#{tag} ` in the composer (mocked client). Kept ASCII-only.
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { useSearchParams } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Game } from "../api/types";
import { PostComposer } from "../components/PostComposer";
import { parseAttachParam, parseTagParam } from "../posts";
import { game } from "./collectionFixtures";
import { miaRef, miaUser, post } from "./postFixtures";
import { currentLocation, makeClient, renderWith } from "./postRender";

const KEY = `webgame.posts.draft.${miaUser.id}`;
const stored = () => {
  const raw = localStorage.getItem(KEY);
  return raw === null ? null : JSON.parse(raw);
};
const seed = (body: string) => localStorage.setItem(KEY, JSON.stringify({ v: 1, body, attach: null, savedAt: new Date().toISOString() }));

const origScroll = Element.prototype.scrollIntoView;
let scroll: ReturnType<typeof vi.fn>;
beforeEach(() => {
  scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll as unknown as typeof origScroll;
});
afterEach(() => {
  Element.prototype.scrollIntoView = origScroll;
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

/** The Posts section's wiring: the composer reads `?attach=` and `?tag=` from the URL. */
function Wired() {
  const [params] = useSearchParams();
  return <PostComposer initialAttach={parseAttachParam(params.get("attach"))} initialTag={parseTagParam(params.get("tag"))} />;
}

async function setup(url: string, opts: { strict?: boolean } = {}) {
  const client = makeClient(miaUser);
  const getGame = vi.spyOn(client, "getGame").mockImplementation(async (id) => ({ ...game(id, "Kiln Clash"), width: 640, height: 360 }) as Game);
  vi.spyOn(client, "createPost").mockImplementation(async (req) => post("new", { body: req.body, author: miaRef, canDelete: true }));
  await renderWith(client, opts.strict ? <StrictMode><Wired /></StrictMode> : <Wired />, url, miaUser);
  await act(async () => {});
  const form = screen.getByRole("form", { name: "New post" });
  const input = screen.getByLabelText("Post text") as HTMLTextAreaElement;
  const draftLine = () => form.querySelector<HTMLElement>("p.pf-post-composer__draft");
  return { client, getGame, form, input, draftLine };
}

describe("PostComposer F058: ?tag=", () => {
  it("no draft: #puzzle and a space, caret after it, focused, scrolled, tag removed, no draft written", async () => {
    const { input } = await setup("/u/mia/posts?tag=puzzle");
    expect(input.value).toBe("#puzzle ");
    expect(input.selectionStart).toBe(8);
    expect(input.selectionEnd).toBe(8);
    expect(document.activeElement).toBe(input);
    expect(scroll).toHaveBeenCalled();
    expect(currentLocation()).toBe("/u/mia/posts");
    // The prefill alone writes no draft, even after the save delay.
    await new Promise((r) => setTimeout(r, 600));
    expect(stored()).toBeNull();
    // The next edit does, through the normal change path.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.change(input, { target: { value: "#puzzle great level" } });
    act(() => void vi.advanceTimersByTime(500));
    expect(stored().body).toBe("#puzzle great level");
  });

  it("other parameters stay in the URL", async () => {
    await setup("/u/mia/posts?tag=puzzle&x=1");
    expect(currentLocation()).toBe("/u/mia/posts?x=1");
  });

  it("a restored draft is extended, and Draft restored. shows", async () => {
    seed("hello");
    const { input, draftLine } = await setup("/u/mia/posts?tag=puzzle");
    expect(input.value).toBe("hello #puzzle ");
    expect(input.selectionStart).toBe(14);
    expect(input.selectionEnd).toBe(14);
    expect(document.activeElement).toBe(input);
    expect(draftLine()!.textContent).toContain("Draft restored.");
  });

  it("a draft already holding the tag is unchanged, but focused with the caret at the end", async () => {
    seed("love this #Puzzle one");
    const { input } = await setup("/u/mia/posts?tag=puzzle");
    expect(input.value).toBe("love this #Puzzle one");
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(input.value.length);
    expect(currentLocation()).toBe("/u/mia/posts");
  });

  it("with ?attach= as well: both apply", async () => {
    const { input, form, getGame } = await setup("/u/mia/posts?attach=game:g1&tag=puzzle");
    await waitFor(() => expect(getGame).toHaveBeenCalledWith("g1"));
    await waitFor(() => expect(form.querySelector(".pf-post-composer__attachment")).not.toBeNull());
    expect(input.value).toBe("#puzzle ");
    expect(currentLocation()).toBe("/u/mia/posts?attach=game%3Ag1");
  });

  it("StrictMode: the tag is added once", async () => {
    seed("hello");
    const { input } = await setup("/u/mia/posts?tag=puzzle", { strict: true });
    expect(input.value).toBe("hello #puzzle ");
    expect(input.selectionStart).toBe(14);
  });

  it("a malformed ?tag= is ignored and stays in the URL", async () => {
    const { input } = await setup("/u/mia/posts?tag=%23puzzle");
    expect(input.value).toBe("");
    expect(document.activeElement).not.toBe(input);
    expect(currentLocation()).toBe("/u/mia/posts?tag=%23puzzle");
  });
});
