// F059 section 0.9: Settings -> Followed tags. ASCII only.
import { act, fireEvent, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { FollowedTag, FollowedTagsResponse, TagFollowResponse } from "../api/types";
import { FollowedTags } from "../components/FollowedTags";
import { FollowTagButton } from "../components/FollowTag";
import { SETTINGS_SECTIONS } from "../pages/SettingsPage";
import { formatDate } from "../util";
import { miaUser } from "./postFixtures";
import { makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const tagged = (tag: string, followedAt = "2026-12-01T10:00:00.000Z"): FollowedTag => ({ tag, followedAt });

async function setup(
  list: () => Promise<FollowedTagsResponse>,
  set: (tag: string, follow: boolean) => Promise<TagFollowResponse> = async (tag, following) => ({ tag, following }),
  extra: ReactNode = null,
) {
  const client = makeClient(miaUser);
  const listSpy = vi.spyOn(client, "getFollowedTags").mockImplementation(list);
  const setSpy = vi.spyOn(client, "setTagFollowing").mockImplementation(set);
  const utils = await renderWith(
    client,
    <>
      <FollowedTags />
      {extra}
    </>,
    "/settings",
    miaUser,
  );
  return { listSpy, setSpy, ...utils };
}

const heading = () => screen.getByRole("heading", { level: 2, name: "Followed tags" });
const rows = () => Array.from(document.querySelectorAll<HTMLElement>("li.pf-followed-tags__row"));
const unfollowBtns = () => Array.from(document.querySelectorAll<HTMLButtonElement>("button.pf-followed-tags__unfollow"));

describe("FollowedTags (F059)", () => {
  it("markup, texts, order, data-tag, the count line and link hrefs", async () => {
    const { listSpy } = await setup(async () => ({ items: [tagged("puzzle", "2026-12-02T10:00:00.000Z"), tagged("retro")], max: 50 }));
    expect(listSpy).toHaveBeenCalledTimes(1);
    const section = document.querySelector<HTMLElement>("section#pf-followed-tags.pf-panel.pf-followed-tags")!;
    expect(section).not.toBeNull();
    expect(section.getAttribute("aria-labelledby")).toBe("pf-followed-tags-title");
    const h = heading();
    expect(h.id).toBe("pf-followed-tags-title");
    expect(h.className).toBe("pf-panel__title");
    expect(h.getAttribute("tabindex")).toBe("-1");
    const intro = within(section).getByText("Posts and new games with these tags show in your feed. Only you can see this list.");
    expect(intro.tagName).toBe("P");
    expect(intro.classList.contains("pf-muted")).toBe(true);
    const count = section.querySelector("p.pf-small.pf-muted.pf-followed-tags__count")!;
    expect(count.textContent).toBe("2 of 50 tags");
    expect(section.querySelector("ul.pf-followed-tags__list")).not.toBeNull();
    expect(rows().map((r) => r.getAttribute("data-tag"))).toEqual(["puzzle", "retro"]);
    const r = rows()[0];
    const link = r.querySelector<HTMLAnchorElement>("a.pf-followed-tags__tag")!;
    expect(link.textContent).toBe("#puzzle");
    expect(link.getAttribute("href")).toBe("/tags/puzzle");
    expect(rows()[1].querySelector("a.pf-followed-tags__tag")!.getAttribute("href")).toBe("/tags/retro");
    const date = r.querySelector("span.pf-small.pf-muted")!;
    expect(date.textContent).toBe(`Followed ${formatDate("2026-12-02T10:00:00.000Z")}`);
    const b = unfollowBtns()[0];
    expect(b.className).toBe("pf-btn pf-btn--ghost pf-btn--sm pf-followed-tags__unfollow");
    expect(b.textContent).toBe("Unfollow");
    expect(b.getAttribute("aria-label")).toBe("Unfollow #puzzle");
  });

  it("one tag: 1 of 50 tags; the server's max is used", async () => {
    await setup(async () => ({ items: [tagged("puzzle")], max: 60 }));
    expect(document.querySelector(".pf-followed-tags__count")!.textContent).toBe("1 of 60 tags");
  });

  it("invalid entries are dropped", async () => {
    await setup(async () => ({ items: [tagged("puzzle"), tagged("tower defense"), { tag: "retro" } as FollowedTag], max: 50 }));
    expect(rows().map((r) => r.getAttribute("data-tag"))).toEqual(["puzzle"]);
  });

  it("empty: the empty text and See all tags", async () => {
    await setup(async () => ({ items: [], max: 50 }));
    const section = document.querySelector<HTMLElement>("#pf-followed-tags")!;
    expect(
      within(section).getByText(
        "You don't follow any tags yet. Follow one from its tag page, and its new posts and games will show in your feed.",
        { exact: false },
      ),
    ).toBeTruthy();
    expect(within(section).getByRole("link", { name: "See all tags" }).getAttribute("href")).toBe("/search?type=tags");
    expect(section.querySelector(".pf-followed-tags__count")).toBeNull();
  });

  it("loading, error with Retry, and 404 renders nothing", async () => {
    let resolve!: (r: FollowedTagsResponse) => void;
    const r1 = await setup(() => new Promise((r) => (resolve = r)));
    expect(screen.getByRole("status", { name: "Loading followed tags" })).toBeTruthy();
    await act(async () => resolve({ items: [tagged("puzzle")], max: 50 }));
    expect(rows()).toHaveLength(1);
    r1.unmount();

    let fail = true;
    const r2 = await setup(async () => (fail ? Promise.reject(new ApiError("internal", "Boom", 500)) : { items: [tagged("puzzle")], max: 50 }));
    expect(screen.getByText("Couldn't load followed tags.")).toBeTruthy();
    fail = false;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    });
    expect(rows()).toHaveLength(1);
    r2.unmount();

    await setup(async () => Promise.reject(new ApiError("not_found", "Not found", 404)));
    expect(document.querySelector("#pf-followed-tags")).toBeNull();
  });

  it("Unfollow is not optimistic, removes the row, toasts, and moves focus: next, previous, heading", async () => {
    let release: (() => void) | null = null;
    const { setSpy } = await setup(
      async () => ({ items: [tagged("aa"), tagged("bb"), tagged("cc")], max: 50 }),
      (tag, following) =>
        new Promise((res) => {
          release = () => res({ tag, following });
        }),
    );
    // Middle row: focus goes to the next one.
    unfollowBtns()[1].focus();
    await act(async () => {
      fireEvent.click(unfollowBtns()[1]);
    });
    expect(setSpy).toHaveBeenCalledWith("bb", false);
    // Not optimistic: the row stays (busy) until the server confirmed; repeat presses are ignored.
    expect(rows()).toHaveLength(3);
    expect(unfollowBtns()[1].getAttribute("aria-busy")).toBe("true");
    expect(unfollowBtns()[1].disabled).toBe(false);
    await act(async () => {
      fireEvent.click(unfollowBtns()[1]);
    });
    expect(setSpy).toHaveBeenCalledTimes(1);
    await act(async () => release!());
    expect(await screen.findByText("Unfollowed #bb")).toBeTruthy();
    expect(rows().map((r) => r.getAttribute("data-tag"))).toEqual(["aa", "cc"]);
    expect(document.querySelector(".pf-followed-tags__count")!.textContent).toBe("2 of 50 tags");
    expect(document.activeElement).toBe(unfollowBtns()[1]);
    expect(document.activeElement!.getAttribute("aria-label")).toBe("Unfollow #cc");
    // Last row: the previous one.
    await act(async () => {
      fireEvent.click(unfollowBtns()[1]);
    });
    await act(async () => release!());
    expect(rows().map((r) => r.getAttribute("data-tag"))).toEqual(["aa"]);
    expect(document.activeElement).toBe(unfollowBtns()[0]);
    // The only row: the heading, then the empty text.
    await act(async () => {
      fireEvent.click(unfollowBtns()[0]);
    });
    await act(async () => release!());
    expect(rows()).toHaveLength(0);
    expect(document.activeElement).toBe(heading());
    expect(screen.getByText(/You don't follow any tags yet\./)).toBeTruthy();
  });

  it("error: the row stays, with the error toast", async () => {
    await setup(
      async () => ({ items: [tagged("puzzle")], max: 50 }),
      async () => Promise.reject(new ApiError("internal", "Server exploded", 500)),
    );
    unfollowBtns()[0].focus();
    await act(async () => {
      fireEvent.click(unfollowBtns()[0]);
    });
    expect(rows()).toHaveLength(1);
    expect(await screen.findByText("Couldn't unfollow #puzzle")).toBeTruthy();
    expect(screen.getByText("Server exploded")).toBeTruthy();
    expect(document.activeElement).toBe(unfollowBtns()[0]);
    expect(screen.queryByText("Unfollowed #puzzle")).toBeNull();
  });

  it("SETTINGS_SECTIONS has the entry between Muted and Blocked users", () => {
    const labels = SETTINGS_SECTIONS.map((s) => s.label);
    const i = labels.indexOf("Followed tags");
    expect(labels[i - 1]).toBe("Muted");
    expect(labels[i + 1]).toBe("Blocked users");
    expect(SETTINGS_SECTIONS[i].id).toBe("pf-followed-tags-title");
  });

  it("after an unfollow here, a FollowTagButton for the tag in the same provider shows Follow (one list load)", async () => {
    const { listSpy } = await setup(async () => ({ items: [tagged("puzzle")], max: 50 }), undefined, <FollowTagButton tag="puzzle" />);
    expect(listSpy).toHaveBeenCalledTimes(1);
    const follow = () => document.querySelector<HTMLButtonElement>("button.pf-follow-tag")!;
    expect(follow().getAttribute("aria-label")).toBe("Following #puzzle");
    await act(async () => {
      fireEvent.click(unfollowBtns()[0]);
    });
    expect(rows()).toHaveLength(0);
    expect(follow().getAttribute("aria-label")).toBe("Follow #puzzle");
    expect(follow().getAttribute("data-following")).toBe("false");
    // And following there shows the tag here, newest first.
    await act(async () => {
      fireEvent.click(follow());
    });
    expect(rows().map((r) => r.getAttribute("data-tag"))).toEqual(["puzzle"]);
  });
});
