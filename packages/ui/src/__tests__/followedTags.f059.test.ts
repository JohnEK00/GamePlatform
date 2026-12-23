// F059: followed-tags texts, helpers and the ApiClient calls. ASCII only.
import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import { followRateLimitText } from "../components/Follow";
import {
  FOLLOWED_TAGS_EMPTY,
  FOLLOWED_TAGS_ERROR,
  FOLLOWED_TAGS_INTRO,
  FOLLOWED_TAGS_LOADING,
  FOLLOWED_TAGS_MAX,
  FOLLOWED_TAGS_SECTION_ID,
  FOLLOWED_TAGS_TITLE,
  FOLLOWED_TAGS_TITLE_ID,
  feedItemFromTag,
  followedTagsCountText,
  followingTagToast,
  followTagErrorTitle,
  followTagLabel,
  fromTagText,
  isValidFollowedTag,
  unfollowedTagToast,
} from "../followedTags";
import { HASHTAG_HELP_ANSWER } from "../hashtags";
import * as ui from "../index";

const EM_DASH = String.fromCharCode(0x2014);

describe("followedTags.ts (F059)", () => {
  it("constants verbatim", () => {
    expect(FOLLOWED_TAGS_MAX).toBe(50);
    expect(FOLLOWED_TAGS_SECTION_ID).toBe("pf-followed-tags");
    expect(FOLLOWED_TAGS_TITLE_ID).toBe("pf-followed-tags-title");
    expect(FOLLOWED_TAGS_TITLE).toBe("Followed tags");
    expect(FOLLOWED_TAGS_INTRO).toBe("Posts and new games with these tags show in your feed. Only you can see this list.");
    expect(FOLLOWED_TAGS_EMPTY).toBe(
      "You don't follow any tags yet. Follow one from its tag page, and its new posts and games will show in your feed.",
    );
    expect(FOLLOWED_TAGS_LOADING).toBe("Loading followed tags");
    expect(FOLLOWED_TAGS_ERROR).toBe("Couldn't load followed tags.");
  });

  it("text helpers verbatim", () => {
    expect(followedTagsCountText(1, 50)).toBe("1 of 50 tags");
    expect(followedTagsCountText(2, 50)).toBe("2 of 50 tags");
    expect(followTagLabel("Follow", "puzzle")).toBe("Follow #puzzle");
    expect(followTagLabel("Following", "puzzle")).toBe("Following #puzzle");
    expect(followTagLabel("Unfollow", "puzzle")).toBe("Unfollow #puzzle");
    expect(followingTagToast("puzzle")).toEqual({
      title: "Following #puzzle",
      message: "New posts and games with #puzzle will show in your feed.",
    });
    expect(unfollowedTagToast("puzzle")).toBe("Unfollowed #puzzle");
    expect(followTagErrorTitle(true, "puzzle")).toBe("Couldn't follow #puzzle");
    expect(followTagErrorTitle(false, "puzzle")).toBe("Couldn't unfollow #puzzle");
    expect(fromTagText("puzzle")).toBe("From #puzzle");
  });

  it("the 429 wording is the user follow wording", () => {
    expect(followRateLimitText(12)).toBe(`Slow down ${EM_DASH} try again in 12s`);
    expect(followRateLimitText(undefined)).toBe(`Slow down ${EM_DASH} try again in a moment`);
  });

  it("isValidFollowedTag", () => {
    const followedAt = "2026-12-01T10:00:00.000Z";
    expect(isValidFollowedTag({ tag: "puzzle", followedAt })).toBe(true);
    expect(isValidFollowedTag({ tag: "tower defense", followedAt })).toBe(false);
    expect(isValidFollowedTag({ tag: "Puzzle", followedAt })).toBe(false);
    expect(isValidFollowedTag({ tag: "puzzle" })).toBe(false);
    expect(isValidFollowedTag({ tag: "puzzle", followedAt: 5 })).toBe(false);
    expect(isValidFollowedTag(null)).toBe(false);
    expect(isValidFollowedTag("puzzle")).toBe(false);
    expect(isValidFollowedTag(42)).toBe(false);
  });

  it("feedItemFromTag: reason tag and a valid tag only", () => {
    expect(feedItemFromTag({ reason: "tag", tag: "puzzle" })).toBe("puzzle");
    expect(feedItemFromTag({ reason: "tag", tag: null })).toBeUndefined();
    expect(feedItemFromTag({ reason: "tag" })).toBeUndefined();
    expect(feedItemFromTag({ reason: "tag", tag: "Tower Defense" })).toBeUndefined();
    expect(feedItemFromTag({ reason: "following", tag: "puzzle" })).toBeUndefined();
    expect(feedItemFromTag({ reason: "favorite", tag: null })).toBeUndefined();
  });

  it("the Help answer ends with the F059 sentence", () => {
    expect(
      HASHTAG_HELP_ANSWER.endsWith(
        " Follow a tag on its page to see new posts and games with it in your feed; Settings lists the tags you follow.",
      ),
    ).toBe(true);
  });

  it("exports", () => {
    expect("FollowTagButton" in ui).toBe(true);
    expect("FollowedTagsProvider" in ui).toBe(true);
    expect("useFollowedTags" in ui).toBe(true);
    expect("FollowedTags" in ui).toBe(true);
    expect(ui.followTagLabel("Follow", "x1")).toBe("Follow #x1");
  });
});

function fetchClient(body: unknown) {
  const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
    new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }),
  );
  const client = new ApiClient({ baseUrl: "http://api.test", token: "tok", fetch: fetchMock as unknown as typeof fetch });
  const call = (i = 0) => {
    const [url, init] = fetchMock.mock.calls[i];
    return { url: String(url), method: init?.method ?? "GET", body: init?.body };
  };
  return { client, call };
}

describe("ApiClient F059", () => {
  it("setTagFollowing: PUT / DELETE /api/tags/{tag}/follow, encoded, no body", async () => {
    const { client, call } = fetchClient({ tag: "puzzle", following: true });
    expect(await client.setTagFollowing("puzzle", true)).toEqual({ tag: "puzzle", following: true });
    await client.setTagFollowing("puzzle", false);
    await client.setTagFollowing("a b#c", true);
    expect(call(0)).toEqual({ url: "http://api.test/api/tags/puzzle/follow", method: "PUT", body: undefined });
    expect(call(1)).toEqual({ url: "http://api.test/api/tags/puzzle/follow", method: "DELETE", body: undefined });
    expect(call(2).url).toBe("http://api.test/api/tags/a%20b%23c/follow");
  });

  it("getFollowedTags: GET /api/users/me/followed-tags", async () => {
    const body = { items: [{ tag: "puzzle", followedAt: "2026-12-01T10:00:00.000Z" }], max: 50 };
    const { client, call } = fetchClient(body);
    expect(await client.getFollowedTags()).toEqual(body);
    expect(call(0)).toEqual({ url: "http://api.test/api/users/me/followed-tags", method: "GET", body: undefined });
  });
});
