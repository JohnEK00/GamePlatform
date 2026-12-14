// F042 section 0.15: FollowButton `userId` and the Blocked badge. ASCII only.
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useBlocks } from "../components/Block";
import { FollowButton } from "../components/Follow";
import { PersonRow } from "../components/PersonRow";
import { miaUser } from "./postFixtures";
import { renderWith } from "./postRender";
import { blockClient, samRef } from "./blockFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const kim = { id: "u31", username: "kim", displayName: "Kim", avatarUrl: null };

function BlockKim() {
  const b = useBlocks();
  return (
    <button type="button" onClick={() => void b.block(kim)}>
      block kim
    </button>
  );
}

describe("FollowButton F042", () => {
  it("a blocked userId renders a Blocked badge, not a button; without userId the button stays", async () => {
    const { client } = blockClient(miaUser, [samRef.id]);
    await renderWith(
      client,
      <>
        <div data-testid="a">
          <FollowButton username="sam" userId={samRef.id} displayName="Sam" isFollowing={false} />
        </div>
        <div data-testid="b">
          <FollowButton username="sam" displayName="Sam" isFollowing={false} />
        </div>
        <div data-testid="c">
          <FollowButton username="kim" userId={kim.id} displayName="Kim" isFollowing={false} variant="compact" />
        </div>
        <BlockKim />
      </>,
      "/",
      miaUser,
    );
    const a = screen.getByTestId("a");
    expect(a.innerHTML).toBe('<span class="pf-badge pf-follow-blocked">Blocked</span>');
    expect(a.querySelector("button")).toBeNull();
    expect(screen.getByTestId("b").querySelector("button")!.getAttribute("aria-label")).toBe("Follow Sam");
    expect(screen.getByTestId("c").querySelector("button")).not.toBeNull();
    // A block made in this session turns the button into the badge.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "block kim" }));
    });
    expect(screen.getByTestId("c").querySelector("button")).toBeNull();
    expect(screen.getByTestId("c").textContent).toBe("Blocked");
  });

  it("PersonRow passes userId", async () => {
    const { client } = blockClient(miaUser, [samRef.id]);
    await renderWith(client, <PersonRow person={{ user: samRef, bioExcerpt: "", games: 0, followers: 1, isFollowing: false }} />, "/", miaUser);
    expect(document.querySelector(".pf-follow-blocked")!.textContent).toBe("Blocked");
    expect(screen.queryByRole("button", { name: /Follow/ })).toBeNull();
  });
});
