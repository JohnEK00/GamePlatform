// F051 section 0.5: the composer's screenshot picker (mocked listUserScreenshots). Kept ASCII-only.
import { act, fireEvent, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { Page, UserScreenshot } from "../api/types";
import { ScreenshotPickerDialog, type PickedScreenshot } from "../components/ScreenshotPickerDialog";
import { deferred } from "./collectionFixtures";
import { miaRef, miaUser } from "./postFixtures";
import { makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
});

const shot = (i: number, over: Partial<UserScreenshot> = {}): UserScreenshot => ({
  id: `s${i}`,
  gameId: `g${i}`,
  author: miaRef,
  caption: "",
  imageUrl: `/media/screenshots/s${i}.png`,
  thumbUrl: `/media/screenshots/s${i}_t.jpg`,
  width: 1280,
  height: 720,
  gameVersion: 1,
  createdAt: "2026-12-20T10:00:00Z",
  canDelete: true,
  game: { id: `g${i}`, title: `Game ${i}` },
  ...over,
});
const pageOf = (items: unknown[], total = items.length, page = 1): Page<UserScreenshot> => ({ items: items as UserScreenshot[], total, page, perPage: 24 });

function Harness({ room, addedIds, onAdd }: { room: number; addedIds: string[]; onAdd: (items: PickedScreenshot[]) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Opener
      </button>
      {open && <ScreenshotPickerDialog room={room} addedIds={addedIds} onAdd={onAdd} onClose={() => setOpen(false)} />}
    </>
  );
}

type Opts = { room?: number; addedIds?: string[]; pages?: ((page: number) => Promise<Page<UserScreenshot>>) | null };

async function setup(opts: Opts = {}) {
  const client = makeClient(miaUser);
  const list = vi
    .spyOn(client, "listUserScreenshots")
    .mockImplementation(async (_u, q = {}) => (opts.pages ? opts.pages(q.page ?? 1) : pageOf([shot(1, { caption: "Boss down" }), shot(2), shot(3)])));
  const onAdd = vi.fn();
  await renderWith(client, <Harness room={opts.room ?? 4} addedIds={opts.addedIds ?? []} onAdd={onAdd} />, "/", miaUser);
  const opener = screen.getByRole("button", { name: "Opener" });
  opener.focus();
  await act(async () => {
    fireEvent.click(opener);
  });
  await act(async () => {});
  const dialog = () => screen.getByRole("dialog", { name: "Add from your screenshots" });
  const items = () => Array.from(dialog().querySelectorAll<HTMLButtonElement>("button.pf-shot-picker__item"));
  const room = () => dialog().querySelector("#pf-shot-picker-room")!.textContent;
  const addBtn = () => within(dialog()).getAllByRole("button").find((b) => /^Add/.test(b.textContent ?? "") && b.className.includes("pf-btn--primary")) as HTMLButtonElement;
  return { client, list, onAdd, opener, dialog, items, room, addBtn };
}

describe("ScreenshotPickerDialog F051", () => {
  it("the first request: your username, page 1, 24 per page; the markup", async () => {
    const { list, dialog, items, room, addBtn } = await setup();
    expect(list).toHaveBeenCalledTimes(1);
    expect(list.mock.calls[0][0]).toBe("mia");
    expect(list.mock.calls[0][1]).toEqual({ page: 1, perPage: 24 });
    const d = dialog();
    expect(d.className).toBe("pf-modal pf-modal--wide pf-shot-picker");
    expect(d.getAttribute("aria-modal")).toBe("true");
    expect(d.querySelector("h2")!.id).toBe("pf-shot-picker-title");
    const r = d.querySelector("#pf-shot-picker-room")!;
    expect(r.className).toBe("pf-muted pf-small");
    expect(r.getAttribute("aria-live")).toBe("polite");
    expect(room()).toBe("You can add 4 more images.");
    const grid = within(d).getByRole("list", { name: "Your screenshots" });
    expect(grid.className).toBe("pf-shot-picker__grid");
    const names = items().map((b) => b.getAttribute("aria-label"));
    expect(names).toEqual(["Screenshot of Game 1: Boss down", "Screenshot of Game 2", "Screenshot of Game 3"]);
    const img = items()[0].querySelector("img")!;
    expect(img.getAttribute("src")).toBe("http://api.test/media/screenshots/s1_t.jpg");
    expect(img.getAttribute("alt")).toBe("");
    expect(img.getAttribute("loading")).toBe("lazy");
    expect(items()[0].querySelector(".pf-shot-picker__label")!.textContent).toBe("Game 1");
    expect(items()[0].getAttribute("aria-pressed")).toBe("false");
    expect(addBtn().textContent).toBe("Add screenshots");
    expect(addBtn().disabled).toBe(true);
    // Initial focus: the first enabled item.
    expect(document.activeElement).toBe(items()[0]);
  });

  it("selecting toggles aria-pressed and updates the room text and the Add label", async () => {
    const { items, room, addBtn } = await setup({ room: 3 });
    expect(room()).toBe("You can add 3 more images.");
    fireEvent.click(items()[1]);
    expect(items()[1].getAttribute("aria-pressed")).toBe("true");
    expect(room()).toBe("You can add 2 more images.");
    expect(addBtn().textContent).toBe("Add 1 screenshot");
    expect(addBtn().disabled).toBe(false);
    fireEvent.click(items()[0]);
    expect(room()).toBe("You can add 1 more image.");
    expect(addBtn().textContent).toBe("Add 2 screenshots");
    fireEvent.click(items()[1]);
    expect(items()[1].getAttribute("aria-pressed")).toBe("false");
    expect(addBtn().textContent).toBe("Add 1 screenshot");
  });

  it("at room 0 unselected items are aria-disabled; selected ones can still be unselected", async () => {
    const { items, room } = await setup({ room: 1 });
    fireEvent.click(items()[0]);
    expect(room()).toBe("No more images fit in this post.");
    expect(items()[1].getAttribute("aria-disabled")).toBe("true");
    expect(items()[2].getAttribute("aria-disabled")).toBe("true");
    expect(items()[0].hasAttribute("aria-disabled")).toBe(false);
    fireEvent.click(items()[1]);
    expect(items()[1].getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(items()[0]);
    expect(items()[0].getAttribute("aria-pressed")).toBe("false");
    expect(items()[1].hasAttribute("aria-disabled")).toBe(false);
  });

  it("screenshots already in the composer show Added and can't be selected; focus starts on the first enabled one", async () => {
    const { items } = await setup({ addedIds: ["s1"] });
    expect(items()[0].getAttribute("aria-disabled")).toBe("true");
    const badge = items()[0].querySelector("span.pf-badge")!;
    expect(badge.textContent).toBe("Added");
    fireEvent.click(items()[0]);
    expect(items()[0].getAttribute("aria-pressed")).toBe("false");
    expect(document.activeElement).toBe(items()[1]);
  });

  it("Add 2 screenshots calls back in selection order, closes, and focus returns to the opener", async () => {
    const { items, addBtn, onAdd, opener } = await setup();
    fireEvent.click(items()[2]);
    fireEvent.click(items()[0]);
    await act(async () => {
      fireEvent.click(addBtn());
    });
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onAdd).toHaveBeenCalledWith([
      { id: "s3", thumbUrl: "/media/screenshots/s3_t.jpg" },
      { id: "s1", thumbUrl: "/media/screenshots/s1_t.jpg" },
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("Cancel and Escape close without adding; focus returns to the opener", async () => {
    const { dialog, onAdd, opener } = await setup();
    await act(async () => {
      fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
    await act(async () => {
      fireEvent.click(opener);
    });
    await act(async () => {});
    await act(async () => {
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(onAdd).not.toHaveBeenCalled();
  });

  it("loading shows the spinner; empty shows the text and focus goes to Cancel", async () => {
    const d = deferred<Page<UserScreenshot>>();
    const { dialog } = await setup({ pages: () => d.promise });
    expect(within(dialog()).getByRole("status", { name: "Loading your screenshots" })).toBeTruthy();
    await act(async () => {
      d.resolve(pageOf([]));
    });
    expect(within(dialog()).getByText(
      "You haven't shared any screenshots yet. Press the camera button under a game while you play, then post the shot to the game page.",
    ).className).toBe("pf-muted");
    expect(document.activeElement).toBe(within(dialog()).getByRole("button", { name: "Cancel" }));
  });

  it("a first-page error shows Couldn't load your screenshots. with Retry", async () => {
    let fail = true;
    const { dialog, list, items } = await setup({
      pages: async () => {
        if (fail) throw new ApiError("internal", "boom", 500);
        return pageOf([shot(1)]);
      },
    });
    expect(within(dialog()).getByText("Couldn't load your screenshots.")).toBeTruthy();
    fail = false;
    await act(async () => {
      fireEvent.click(within(dialog()).getByRole("button", { name: "Retry" }));
    });
    expect(list).toHaveBeenCalledTimes(2);
    expect(items()).toHaveLength(1);
  });

  it("Load more requests the next page, appends and dedupes; invalid items are dropped", async () => {
    const calls: number[] = [];
    const { dialog, items } = await setup({
      pages: async (p) => {
        calls.push(p);
        if (p === 1) return pageOf([shot(1), shot(2), { id: 7 }, shot(9, { game: null as never })], 30);
        return pageOf([shot(2), shot(3)], 30, 2);
      },
    });
    expect(items()).toHaveLength(2);
    const more = within(dialog()).getByRole("button", { name: "Load more" });
    expect(more.className).toBe("pf-btn pf-btn--sm");
    await act(async () => {
      fireEvent.click(more);
    });
    expect(calls).toEqual([1, 2]);
    expect(items().map((b) => b.getAttribute("aria-label"))).toEqual(["Screenshot of Game 1", "Screenshot of Game 2", "Screenshot of Game 3"]);
  });

  it("a Load more failure shows Couldn't load more: {message} with Retry", async () => {
    const { dialog, items } = await setup({
      pages: async (p) => {
        if (p === 1) return pageOf([shot(1)], 30);
        throw new ApiError("internal", "Server exploded", 500);
      },
    });
    await act(async () => {
      fireEvent.click(within(dialog()).getByRole("button", { name: "Load more" }));
    });
    expect(within(dialog()).getByText("Couldn't load more: Server exploded")).toBeTruthy();
    expect(within(dialog()).getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(items()).toHaveLength(1);
  });
});
