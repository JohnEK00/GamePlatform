// F043 section 0.6: the Continue playing shelf. Kept ASCII-only.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import { ContinuePlaying } from "../components/ContinuePlaying";
import { useAuth } from "../context/auth";
import { historyItem, hoursAgo } from "./historyFixtures";
import { miaUser, page } from "./postFixtures";
import { makeClient, renderWith } from "./postRender";

const ARROW = String.fromCodePoint(0x2192);

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

function SignIn() {
  const { login } = useAuth();
  return (
    <button type="button" onClick={() => void login({ username: "mia", password: "pw" })}>
      sign in
    </button>
  );
}

async function setup(opts: { signedIn?: boolean; list?: () => Promise<unknown> } = {}) {
  const me = opts.signedIn ? miaUser : null;
  const client = makeClient(me);
  const list = vi
    .spyOn(client, "listPlayHistory")
    .mockImplementation((opts.list ?? (async () => page([historyItem("g1", "Kiln Clash")], 1, 1, 4))) as typeof client.listPlayHistory);
  const utils = await renderWith(
    client,
    <>
      <ContinuePlaying />
      <SignIn />
    </>,
    "/",
    me,
  );
  return { ...utils, client, list };
}

describe("ContinuePlaying", () => {
  it("signed out: no request and nothing rendered", async () => {
    const { list, container } = await setup();
    expect(list).not.toHaveBeenCalled();
    expect(container.querySelector("section")).toBeNull();
  });

  it("signed in: one request, h2, link and at most 4 valid cards in server order", async () => {
    const items = [
      historyItem("g1", "Kiln Clash", { updatedSincePlayed: true }),
      { lastPlayedAt: hoursAgo(1) },
      historyItem("g2", "Brick Breaker"),
      historyItem("g3", "Pixel Peaks", { lastPlayedAt: 5 as unknown as string }),
      historyItem("g4", "Space Dodge"),
      historyItem("g5", "Moon Miner"),
      historyItem("g6", "Lava Run"),
    ];
    const { list } = await setup({ signedIn: true, list: async () => page(items, 7, 1, 4) });
    await screen.findByRole("heading", { level: 2, name: "Continue playing" });
    expect(list).toHaveBeenCalledTimes(1);
    expect(list.mock.calls[0][0]).toEqual({ page: 1, perPage: 4 });
    const h2 = screen.getByRole("heading", { level: 2, name: "Continue playing" });
    expect(h2.id).toBe("pf-home-continue-title");
    const section = h2.closest("section")!;
    expect(section.className).toBe("pf-shelf pf-home-shelf pf-home-continue");
    expect(section.getAttribute("aria-labelledby")).toBe("pf-home-continue-title");
    const more = within(section).getByRole("link", { name: `Play history ${ARROW}` });
    expect(more.getAttribute("href")).toBe("/me/history");
    expect(more.className).toBe("pf-shelf__more");
    const cards = within(section).getAllByRole("article");
    expect(cards).toHaveLength(4);
    expect(cards.map((c) => c.querySelector(".pf-card__title")!.textContent)).toEqual(["Kiln Clash", "Brick Breaker", "Space Dodge", "Moon Miner"]);
    expect(cards[0].querySelector(".pf-card__played")!.textContent).toBe("Played 1 hour ago");
    expect(cards[0].querySelector(".pf-card__badge")!.textContent).toBe("New version");
    expect(cards[1].querySelector(".pf-card__badge")).toBeNull();
    // No actions on the shelf.
    expect(section.querySelector(".pf-card__actions")).toBeNull();
  });

  it("empty: nothing rendered", async () => {
    const { container, list } = await setup({ signedIn: true, list: async () => page([], 0, 1, 4) });
    await waitFor(() => expect(list).toHaveBeenCalled());
    await act(async () => {});
    expect(container.querySelector("section")).toBeNull();
  });

  it("only invalid items: nothing rendered", async () => {
    const { container, list } = await setup({ signedIn: true, list: async () => page([{ game: null }], 1, 1, 4) });
    await waitFor(() => expect(list).toHaveBeenCalled());
    await act(async () => {});
    expect(container.querySelector("section")).toBeNull();
  });

  it("error or 404: nothing rendered", async () => {
    for (const err of [new Error("boom"), new ApiError("not_found", "No such API endpoint", 404)]) {
      const { container, list, unmount } = await setup({
        signedIn: true,
        list: async () => {
          throw err;
        },
      });
      await waitFor(() => expect(list).toHaveBeenCalled());
      await act(async () => {});
      expect(container.querySelector("section")).toBeNull();
      unmount();
      vi.restoreAllMocks();
    }
  });

  it("while loading: nothing rendered (no skeleton)", async () => {
    const { container } = await setup({ signedIn: true, list: () => new Promise(() => {}) });
    expect(container.querySelector("section")).toBeNull();
    expect(container.querySelector(".pf-card--skeleton")).toBeNull();
  });

  it("signing in triggers the load", async () => {
    const { client, list } = await setup();
    vi.spyOn(client, "login").mockResolvedValue({ token: "tok2", user: miaUser });
    expect(list).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "sign in" })));
    await screen.findByRole("heading", { level: 2, name: "Continue playing" });
    expect(list).toHaveBeenCalledTimes(1);
  });
});
