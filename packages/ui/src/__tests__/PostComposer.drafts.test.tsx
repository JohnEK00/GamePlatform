// F039 (folded into F038, spec section 0.14): composer drafts. Kept ASCII-only.
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { Game } from "../api/types";
import { PostComposer } from "../components/PostComposer";
import { useAuth } from "../context/auth";
import type { PostAttachRef } from "../posts";
import { collection, game } from "./collectionFixtures";
import { miaRef, miaUser, post } from "./postFixtures";
import { currentLocation, makeClient, renderWith } from "./postRender";

const KEY = `webgame.posts.draft.${miaUser.id}`;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const fullGame = (id: string, title: string) => ({ ...game(id, title), width: 640, height: 360 }) as Game;
const stored = () => {
  const raw = localStorage.getItem(KEY);
  return raw === null ? null : JSON.parse(raw);
};
const seed = (body: string, attach: PostAttachRef | null = null, savedAt = new Date().toISOString()) =>
  localStorage.setItem(KEY, JSON.stringify({ v: 1, body, attach, savedAt }));

function LogoutButton() {
  const { logout } = useAuth();
  return (
    <button type="button" onClick={logout}>
      Log out
    </button>
  );
}

async function setup(url = "/u/mia/posts", initialAttach: PostAttachRef | null = null, arrange?: (c: ReturnType<typeof makeClient>) => void) {
  const client = makeClient(miaUser);
  const getGame = vi.spyOn(client, "getGame").mockImplementation(async (id) => fullGame(id, id === "g1" ? "Space Dodge" : "Kiln Clash"));
  vi.spyOn(client, "getCollection").mockResolvedValue(collection());
  const create = vi.spyOn(client, "createPost").mockImplementation(async (req) => post("new", { body: req.body, author: miaRef, canDelete: true }));
  arrange?.(client);
  const utils = await renderWith(
    client,
    <>
      <PostComposer initialAttach={initialAttach} />
      <LogoutButton />
    </>,
    url,
    miaUser,
  );
  const form = screen.getByRole("form", { name: "New post" });
  const input = screen.getByLabelText("Post text") as HTMLTextAreaElement;
  const draftLine = () => form.querySelector<HTMLElement>("p.pf-post-composer__draft");
  return { client, getGame, create, utils, form, input, draftLine };
}

describe("PostComposer drafts: saving", () => {
  it("text is saved 500 ms after the last change, and removed when emptied", async () => {
    const { input } = await setup();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.change(input, { target: { value: "Half" } });
    act(() => void vi.advanceTimersByTime(300));
    fireEvent.change(input, { target: { value: "Half a thought" } });
    act(() => void vi.advanceTimersByTime(499));
    expect(stored()).toBeNull();
    act(() => void vi.advanceTimersByTime(1));
    const d = stored();
    expect(d.v).toBe(1);
    expect(d.body).toBe("Half a thought");
    expect(d.attach).toBeNull();
    expect(Number.isNaN(Date.parse(d.savedAt))).toBe(false);
    fireEvent.change(input, { target: { value: "   " } });
    act(() => void vi.advanceTimersByTime(500));
    expect(stored()).toBeNull();
  });

  it("a pending save is flushed on pagehide and on unmount", async () => {
    const { input, utils } = await setup();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.change(input, { target: { value: "Before leaving" } });
    act(() => void window.dispatchEvent(new Event("pagehide")));
    expect(stored().body).toBe("Before leaving");
    fireEvent.change(input, { target: { value: "Unmounted" } });
    utils.unmount();
    expect(stored().body).toBe("Unmounted");
  });

  it("the ?attach= attachment is kept in the draft", async () => {
    await setup("/u/mia/posts?attach=game:g1", { type: "game", id: "g1" });
    // The save was scheduled (with real timers) while the attachment loaded during the render.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 600));
    });
    expect(stored()).toMatchObject({ body: "", attach: { type: "game", id: "g1" } });
  });
});

describe("PostComposer drafts: restoring", () => {
  it("restores the body and attachment with `Draft restored.`; focus isn't moved and nothing is re-saved", async () => {
    seed("Saved text", { type: "game", id: "g2" }, "2026-12-01T00:00:00.000Z");
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-13T00:00:00.000Z"));
    const { input, draftLine, form, getGame } = await setup();
    expect(input.value).toBe("Saved text");
    expect(getGame).toHaveBeenCalledWith("g2");
    expect(form.querySelector("a.pf-post-attachment")!.getAttribute("href")).toBe("/games/g2");
    const line = draftLine()!;
    expect(line.className).toBe("pf-post-composer__draft pf-muted pf-small");
    expect(line.textContent).toBe("Draft restored. Discard draft");
    const discard = within(line).getByRole("button", { name: "Discard draft" });
    expect(discard.className).toBe("pf-linkbtn");
    expect(document.activeElement).not.toBe(input);
    // Order: textarea, then the draft line. F046: the textarea sits in `.pf-mention-field` with its suggestion list.
    expect(input.closest(".pf-mention-field")!.nextElementSibling).toBe(line);
    expect(stored().savedAt).toBe("2026-12-01T00:00:00.000Z");
  });

  it("Discard draft clears the text and attachment, removes the key and ?attach, hides the line and focuses the textarea", async () => {
    seed("Saved text", null);
    const { input, draftLine, form } = await setup("/u/mia/posts?attach=game:g1&x=1", { type: "game", id: "g1" });
    expect(form.querySelector("a.pf-post-attachment")).not.toBeNull();
    await act(async () => {
      fireEvent.click(within(draftLine()!).getByRole("button", { name: "Discard draft" }));
    });
    expect(input.value).toBe("");
    expect(form.querySelector("a.pf-post-attachment")).toBeNull();
    expect(stored()).toBeNull();
    expect(draftLine()).toBeNull();
    expect(currentLocation()).toBe("/u/mia/posts?x=1");
    expect(document.activeElement).toBe(input);
  });

  it("?attach= beats the draft's attachment (the body is still restored)", async () => {
    seed("Saved text", { type: "game", id: "g2" });
    const { input, getGame, form } = await setup("/u/mia/posts?attach=game:g1", { type: "game", id: "g1" });
    expect(input.value).toBe("Saved text");
    expect(getGame).toHaveBeenCalledTimes(1);
    expect(getGame).toHaveBeenCalledWith("g1");
    expect(form.querySelector("a.pf-post-attachment")!.getAttribute("href")).toBe("/games/g1");
  });

  it("a draft attachment that now 404s is dropped silently and the draft is saved without it", async () => {
    seed("Saved text", { type: "game", id: "gone" });
    const { form, input } = await setup("/u/mia/posts", null, (c) => {
      vi.spyOn(c, "getGame").mockRejectedValue(new ApiError("not_found", "Game not found", 404));
    });
    expect(input.value).toBe("Saved text");
    expect(form.querySelector(".pf-post-attachment")).toBeNull();
    expect(within(form).queryByRole("alert")).toBeNull();
    expect(stored()).toMatchObject({ body: "Saved text", attach: null });
  });

  it("an old (31 days) draft is removed and nothing is restored", async () => {
    seed("Ancient", null, new Date(Date.now() - 31 * 24 * 3600 * 1000).toISOString());
    const { input, draftLine } = await setup();
    expect(input.value).toBe("");
    expect(draftLine()).toBeNull();
    expect(stored()).toBeNull();
  });
});

describe("PostComposer drafts: clearing", () => {
  it("a successful post removes the draft and the line", async () => {
    seed("Saved text", null);
    const { form, draftLine, create } = await setup();
    await act(async () => {
      fireEvent.submit(form);
    });
    expect(create).toHaveBeenCalledWith({ body: "Saved text" });
    expect(stored()).toBeNull();
    expect(draftLine()).toBeNull();
  });

  it("logout removes it (AuthProvider), even with a save pending", async () => {
    const { input } = await setup();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.change(input, { target: { value: "Typed" } });
    act(() => void vi.advanceTimersByTime(500));
    expect(stored().body).toBe("Typed");
    fireEvent.change(input, { target: { value: "Typed more" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Log out" }));
    });
    act(() => void vi.advanceTimersByTime(1000));
    act(() => void window.dispatchEvent(new Event("pagehide")));
    expect(stored()).toBeNull();
    expect(localStorage.getItem("webgame.token")).toBeNull();
  });
});
