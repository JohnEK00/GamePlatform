// F059 sections 0.8 and 0.10: FollowTagButton and the followed-tags store. ASCII only.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type ApiClient } from "../api/client";
import type { FollowedTagsResponse, TagFollowResponse, User } from "../api/types";
import { FollowTagButton } from "../components/FollowTag";
import { currentLocation, makeClient, renderWith } from "./postRender";
import { miaUser } from "./postFixtures";
import { WebGameProviders } from "../WebGameApp";

const EM_DASH = String.fromCharCode(0x2014);

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type ListFn = () => Promise<FollowedTagsResponse>;
type SetFn = (tag: string, follow: boolean) => Promise<TagFollowResponse>;

async function setup(opts: { me?: User | null; list?: ListFn; set?: SetFn; buttons?: number } = {}) {
  const me = opts.me === undefined ? miaUser : opts.me;
  const client: ApiClient = makeClient(me);
  const list = vi.spyOn(client, "getFollowedTags").mockImplementation(opts.list ?? (async () => ({ items: [], max: 50 })));
  const set = vi
    .spyOn(client, "setTagFollowing")
    .mockImplementation(opts.set ?? (async (tag: string, following: boolean) => ({ tag, following })));
  const n = opts.buttons ?? 1;
  const utils = await renderWith(
    client,
    <div>
      {Array.from({ length: n }, (_, i) => (
        <FollowTagButton key={i} tag="puzzle" />
      ))}
    </div>,
    "/tags/puzzle?sort=top",
    me,
  );
  return { client, list, set, unmount: utils.unmount };
}

const buttons = () => Array.from(document.querySelectorAll<HTMLButtonElement>("button.pf-follow-tag"));
const btn = () => buttons()[0];

describe("FollowTagButton (F059)", () => {
  it("signed out: Follow #puzzle (not following) opens the login page with next; no list request", async () => {
    const { list, set } = await setup({ me: null });
    const b = btn();
    expect(b.getAttribute("aria-label")).toBe("Follow #puzzle");
    expect(b.getAttribute("data-following")).toBe("false");
    expect(b.className).toBe("pf-btn pf-btn--primary pf-follow pf-follow-tag");
    expect(b.querySelector("span.pf-follow__plus")!.textContent).toBe("+");
    expect(b.querySelector("span.pf-follow__plus")!.getAttribute("aria-hidden")).toBe("true");
    expect(b.textContent).toBe("+Follow");
    await act(async () => {
      fireEvent.click(b);
    });
    expect(currentLocation()).toBe("/login?next=%2Ftags%2Fpuzzle%3Fsort%3Dtop");
    expect(list).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });

  it("signed in: no button until the list has loaded, then Follow #puzzle", async () => {
    const d = deferred<FollowedTagsResponse>();
    const { list } = await setup({ list: () => d.promise });
    expect(list).toHaveBeenCalledTimes(1);
    expect(buttons()).toHaveLength(0);
    await act(async () => d.resolve({ items: [], max: 50 }));
    expect(btn().getAttribute("aria-label")).toBe("Follow #puzzle");
  });

  it("an already followed tag shows Following", async () => {
    await setup({ list: async () => ({ items: [{ tag: "puzzle", followedAt: "2026-12-01T10:00:00.000Z" }], max: 50 }) });
    const b = btn();
    expect(b.getAttribute("data-following")).toBe("true");
    expect(b.getAttribute("aria-label")).toBe("Following #puzzle");
    expect(b.className).toBe("pf-btn pf-btn--ghost pf-follow pf-follow-tag is-following");
    expect(b.querySelector(".pf-follow__plus")).toBeNull();
  });

  it("follow: PUT, optimistic, focus names, the success toast; never disabled", async () => {
    const d = deferred<TagFollowResponse>();
    const { set } = await setup({ set: () => d.promise });
    const b = btn();
    b.focus();
    await act(async () => {
      fireEvent.click(b);
    });
    expect(set).toHaveBeenCalledWith("puzzle", true);
    expect(b.getAttribute("data-following")).toBe("true");
    expect(b.getAttribute("aria-busy")).toBe("true");
    expect(b.disabled).toBe(false);
    expect(b.hasAttribute("disabled")).toBe(false);
    // Presses during the request are ignored.
    await act(async () => {
      fireEvent.click(b);
    });
    expect(set).toHaveBeenCalledTimes(1);
    await act(async () => d.resolve({ tag: "puzzle", following: true }));
    expect(b.hasAttribute("aria-busy")).toBe(false);
    expect(document.activeElement).toBe(b);
    // It was focused before the click: the hover/focus text.
    expect(b.getAttribute("aria-label")).toBe("Unfollow #puzzle");
    fireEvent.blur(b);
    expect(b.getAttribute("aria-label")).toBe("Following #puzzle");
    fireEvent.focus(b);
    expect(b.getAttribute("aria-label")).toBe("Unfollow #puzzle");
    expect(await screen.findByText("Following #puzzle")).toBeTruthy();
    expect(screen.getByText("New posts and games with #puzzle will show in your feed.")).toBeTruthy();
  });

  it("unfollow: DELETE and no toast", async () => {
    const { set } = await setup({ list: async () => ({ items: [{ tag: "puzzle", followedAt: "2026-12-01T10:00:00.000Z" }], max: 50 }) });
    const b = btn();
    await act(async () => {
      fireEvent.click(b);
    });
    expect(set).toHaveBeenCalledWith("puzzle", false);
    expect(b.getAttribute("data-following")).toBe("false");
    expect(b.getAttribute("aria-label")).toBe("Follow #puzzle");
    expect(document.querySelector(".pf-toast__body")).toBeNull();
  });

  it("a 422 reverts and toasts the server message", async () => {
    await setup({ set: async () => Promise.reject(new ApiError("validation", "You can follow at most 50 tags", 422)) });
    await act(async () => {
      fireEvent.click(btn());
    });
    expect(btn().getAttribute("data-following")).toBe("false");
    expect(await screen.findByText("Couldn't follow #puzzle")).toBeTruthy();
    expect(screen.getByText("You can follow at most 50 tags")).toBeTruthy();
  });

  it("a 429 shows the Slow down wording", async () => {
    await setup({ set: async () => Promise.reject(new ApiError("rate_limited", "Too many", 429, 30)) });
    await act(async () => {
      fireEvent.click(btn());
    });
    expect(await screen.findByText("Couldn't follow #puzzle")).toBeTruthy();
    expect(screen.getByText(`Slow down ${EM_DASH} try again in 30s`)).toBeTruthy();
  });

  it("a 429 without Retry-After on unfollow", async () => {
    await setup({
      list: async () => ({ items: [{ tag: "puzzle", followedAt: "2026-12-01T10:00:00.000Z" }], max: 50 }),
      set: async () => Promise.reject(new ApiError("rate_limited", "Too many", 429)),
    });
    await act(async () => {
      fireEvent.click(btn());
    });
    expect(btn().getAttribute("data-following")).toBe("true");
    expect(await screen.findByText("Couldn't unfollow #puzzle")).toBeTruthy();
    expect(screen.getByText(`Slow down ${EM_DASH} try again in a moment`)).toBeTruthy();
  });

  it("list 404 or error: no button", async () => {
    const r1 = await setup({ list: async () => Promise.reject(new ApiError("not_found", "Not found", 404)) });
    expect(buttons()).toHaveLength(0);
    r1.unmount();
    await setup({ list: async () => Promise.reject(new ApiError("internal", "Boom", 500)) });
    expect(buttons()).toHaveLength(0);
  });

  it("two buttons for the same tag stay in sync, and the list loads once", async () => {
    const { list } = await setup({ buttons: 2 });
    expect(list).toHaveBeenCalledTimes(1);
    expect(buttons()).toHaveLength(2);
    await act(async () => {
      fireEvent.click(buttons()[0]);
    });
    await waitFor(() => expect(buttons().map((b) => b.getAttribute("data-following"))).toEqual(["true", "true"]));
    // A press on the other one unfollows, and both follow it.
    await act(async () => {
      fireEvent.click(buttons()[1]);
    });
    expect(buttons().map((b) => b.getAttribute("data-following"))).toEqual(["false", "false"]);
  });

  it("StrictMode: the list loads and the button shows (aborted loads are dropped)", async () => {
    const client = makeClient(miaUser);
    const list = vi.spyOn(client, "getFollowedTags").mockImplementation(
      (signal?: AbortSignal) =>
        new Promise((res, rej) => {
          setTimeout(() => (signal?.aborted ? rej(new ApiError("network", "aborted", 0)) : res({ items: [], max: 50 })), 0);
        }),
    );
    render(
      <StrictMode>
        <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={client}>
          <MemoryRouter initialEntries={["/tags/puzzle"]}>
            <FollowTagButton tag="puzzle" />
          </MemoryRouter>
        </WebGameProviders>
      </StrictMode>,
    );
    await waitFor(() => expect(btn()).toBeTruthy());
    expect(btn().getAttribute("aria-label")).toBe("Follow #puzzle");
    expect(list.mock.calls.length).toBeGreaterThanOrEqual(1);
  });
});
