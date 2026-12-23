// F059 section 0.8: the tag page header's Follow button, before Copy link, for valid #tags only. ASCII only.
import { act, fireEvent, screen } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { User } from "../api/types";
import { TagPage } from "../pages/TagPage";
import { game } from "./collectionFixtures";
import { miaUser } from "./postFixtures";
import { makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  document.title = "";
});

async function setup(url: string, me: User | null = miaUser) {
  const client = makeClient(me);
  vi.spyOn(client, "listGames").mockResolvedValue({ items: [game("g1", "Game 1")], total: 1, page: 1, perPage: 24 });
  vi.spyOn(client, "listTagCollections").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 6 });
  vi.spyOn(client, "listTagPosts").mockResolvedValue({ items: [], nextCursor: null });
  const list = vi.spyOn(client, "getFollowedTags").mockResolvedValue({ items: [], max: 50 });
  const set = vi.spyOn(client, "setTagFollowing").mockImplementation(async (tag, following) => ({ tag, following }));
  await renderWith(
    client,
    <Routes>
      <Route path="/tags/:tag" element={<TagPage />} />
    </Routes>,
    url,
    me,
  );
  await act(async () => {});
  return { list, set };
}

const actions = () => document.querySelector<HTMLElement>(".pf-pagehead .pf-pagehead__actions")!;

describe("TagPage F059", () => {
  it("Follow #puzzle comes before Copy link in the header actions, and follows", async () => {
    const { list, set } = await setup("/tags/puzzle");
    expect(list).toHaveBeenCalledTimes(1);
    const btns = Array.from(actions().querySelectorAll("button"));
    expect(btns).toHaveLength(2);
    expect(btns[0].getAttribute("aria-label")).toBe("Follow #puzzle");
    expect(btns[1].textContent!.endsWith("Copy link")).toBe(true);
    expect(btns[0].classList.contains("pf-follow-tag")).toBe(true);
    await act(async () => {
      fireEvent.click(btns[0]);
    });
    expect(set).toHaveBeenCalledWith("puzzle", true);
    expect(btns[0].getAttribute("data-following")).toBe("true");
    expect(await screen.findByText("Following #puzzle")).toBeTruthy();
  });

  it("signed out the button shows too", async () => {
    const { list } = await setup("/tags/puzzle", null);
    expect(actions().querySelector("button.pf-follow-tag")!.getAttribute("aria-label")).toBe("Follow #puzzle");
    expect(list).not.toHaveBeenCalled();
  });

  it("no button (and no list request) for a tag that can't be a #tag", async () => {
    const { list } = await setup("/tags/tower%20defense");
    await screen.findByRole("heading", { level: 1, name: "#tower defense" });
    expect(actions().querySelector("button.pf-follow-tag")).toBeNull();
    const btns = Array.from(actions().querySelectorAll("button"));
    expect(btns).toHaveLength(1);
    expect(btns[0].textContent!.endsWith("Copy link")).toBe(true);
    expect(list).not.toHaveBeenCalled();
  });
});
