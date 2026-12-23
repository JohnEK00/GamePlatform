// F051 sections 0.4-0.7: screenshot tiles in the composer, From screenshots, and `?screenshot=` (mocked client).
// Kept ASCII-only.
import { act, fireEvent, screen, within } from "@testing-library/react";
import { useSearchParams } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { Game, Page, PostImageUpload, ScreenshotPostImage, UserScreenshot } from "../api/types";
import { PostComposer } from "../components/PostComposer";
import { writePostDraft } from "../postDraft";
import { postPendingKey, readPendingImages } from "../postPending";
import { parseAttachParam } from "../posts";
import { parseScreenshotParam } from "../screenshotShare";
import { deferred, game } from "./collectionFixtures";
import { miaRef, miaUser, post } from "./postFixtures";
import { currentLocation, makeClient, renderWith } from "./postRender";

const ELLIPSIS = String.fromCodePoint(0x2026);

const origCreate = URL.createObjectURL;
const origRevoke = URL.revokeObjectURL;
beforeEach(() => {
  let n = 0;
  URL.createObjectURL = vi.fn(() => `blob:local-${++n}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  URL.createObjectURL = origCreate;
  URL.revokeObjectURL = origRevoke;
  vi.restoreAllMocks();
});

const shared = (id: string, over: Partial<ScreenshotPostImage> = {}): ScreenshotPostImage => ({
  id,
  imageUrl: `/media/post-images/${id}.png`,
  thumbUrl: `/media/post-images/${id}_t.jpg`,
  width: 1600,
  height: 900,
  expiresAt: "2026-12-24T12:00:00.000Z",
  alt: "",
  gameId: null,
  ...over,
});

const shot = (i: number, caption = ""): UserScreenshot => ({
  id: `s${i}`,
  gameId: `g${i}`,
  author: miaRef,
  caption,
  imageUrl: `/media/screenshots/s${i}.png`,
  thumbUrl: `/media/screenshots/s${i}_t.jpg`,
  width: 1280,
  height: 720,
  gameVersion: 1,
  createdAt: "2026-12-20T10:00:00Z",
  canDelete: true,
  game: { id: `g${i}`, title: `Game ${i}` },
});

const fullGame = (over: Partial<Game> = {}): Game =>
  ({ ...game("g1", "Kiln Clash"), width: 640, height: 360, version: 1, entry: "index.html", playUrl: "/play/g1", myRating: null, isOwner: false, isFavorite: false, achievements: [], leaderboard: { order: "desc", format: "number", label: "" }, ...over }) as Game;

/** The Posts section's wiring: the composer reads `?attach=` and `?screenshot=` from the URL. */
function Wired() {
  const [params] = useSearchParams();
  return <PostComposer initialAttach={parseAttachParam(params.get("attach"))} initialScreenshot={parseScreenshotParam(params.get("screenshot"))} />;
}

type Share = { id: string; d: ReturnType<typeof deferred<ScreenshotPostImage>> };

async function setup(url = "/u/mia/posts", opts: { shots?: UserScreenshot[] } = {}) {
  const client = makeClient(miaUser);
  const shares: Share[] = [];
  const share = vi.spyOn(client, "postImageFromScreenshot").mockImplementation((id) => {
    const d = deferred<ScreenshotPostImage>();
    shares.push({ id, d });
    return d.promise;
  });
  const uploads: ReturnType<typeof deferred<PostImageUpload>>[] = [];
  const upload = vi.spyOn(client, "uploadPostImage").mockImplementation(() => {
    const d = deferred<PostImageUpload>();
    uploads.push(d);
    return d.promise;
  });
  const list = vi
    .spyOn(client, "listUserScreenshots")
    .mockImplementation(async (): Promise<Page<UserScreenshot>> => {
      const items = opts.shots ?? [shot(1, "Boss down"), shot(2), shot(3)];
      return { items, total: items.length, page: 1, perPage: 24 };
    });
  const del = vi.spyOn(client, "deletePostImage").mockResolvedValue(undefined);
  const create = vi.spyOn(client, "createPost").mockImplementation(async (req) => post("new", { body: req.body, author: miaRef, canDelete: true }));
  const getGame = vi.spyOn(client, "getGame").mockResolvedValue(fullGame());
  const utils = await renderWith(client, <Wired />, url, miaUser);
  const form = screen.getByRole("form", { name: "New post" });
  const input = screen.getByLabelText("Post text") as HTMLTextAreaElement;
  const fromShots = within(form).getByRole("button", { name: /From screenshots/ });
  const tiles = () => Array.from(form.querySelectorAll<HTMLElement>("li.pf-post-composer__image"));
  const alertText = () => within(form).queryByRole("alert")?.textContent ?? null;
  const resolveShare = async (i: number, res: ScreenshotPostImage) => {
    await act(async () => {
      shares[i].d.resolve(res);
    });
  };
  const rejectShare = async (i: number, e: unknown) => {
    await act(async () => {
      shares[i].d.reject(e);
    });
  };
  const openPicker = async () => {
    fromShots.focus();
    await act(async () => {
      fireEvent.click(fromShots);
    });
    await act(async () => {});
    return screen.getByRole("dialog", { name: "Add from your screenshots" });
  };
  const pickShots = async (...indexes: number[]) => {
    const dialog = await openPicker();
    const items = Array.from(dialog.querySelectorAll<HTMLButtonElement>("button.pf-shot-picker__item"));
    for (const i of indexes) fireEvent.click(items[i]);
    const add = within(dialog).getAllByRole("button").find((b) => b.className.includes("pf-btn--primary"))!;
    await act(async () => {
      fireEvent.click(add);
    });
  };
  return { client, share, shares, upload, uploads, list, del, create, getGame, utils, form, input, fromShots, tiles, alertText, resolveShare, rejectShare, openPicker, pickShots };
}

describe("PostComposer F051: From screenshots", () => {
  it("the button: ghost, small, aria-haspopup=dialog, a decorative camera, after Attach", async () => {
    const { fromShots, form } = await setup();
    expect(fromShots.className).toBe("pf-btn pf-btn--ghost pf-btn--sm");
    expect(fromShots.getAttribute("aria-haspopup")).toBe("dialog");
    const glyph = fromShots.querySelector("span[aria-hidden=true]")!;
    expect(glyph.textContent).toBe(String.fromCodePoint(0x1f4f7));
    const tools = Array.from(form.querySelectorAll(".pf-post-composer__tools button"));
    expect(tools.indexOf(fromShots)).toBe(2);
  });

  it("adding 2 makes 2 tiles that call postImageFromScreenshot in order, one at a time, read Adding..., then show the thumbnail", async () => {
    const { pickShots, tiles, share, shares, resolveShare, fromShots } = await setup();
    await pickShots(2, 0);
    // Focus returns to the opener.
    expect(document.activeElement).toBe(fromShots);
    expect(tiles()).toHaveLength(2);
    expect(share).toHaveBeenCalledTimes(1);
    expect(shares[0].id).toBe("s3");
    const [t1, t2] = tiles();
    expect(t1.getAttribute("data-state")).toBe("uploading");
    expect(t1.querySelector(".pf-post-composer__state")!.textContent).toBe(`Adding${ELLIPSIS}`);
    expect(t1.querySelector(".pf-post-composer__progress")).toBeNull();
    expect(t1.textContent).not.toContain("%");
    // The screenshot's thumbnail until ready.
    expect(t1.querySelector("img")!.getAttribute("src")).toBe("http://api.test/media/screenshots/s3_t.jpg");
    expect(t2.getAttribute("data-state")).toBe("queued");
    expect(t2.textContent).toContain(`Waiting${ELLIPSIS}`);
    await resolveShare(0, shared("p3"));
    expect(tiles()[0].getAttribute("data-state")).toBe("ready");
    expect(tiles()[0].querySelector("img")!.getAttribute("src")).toBe("http://api.test/media/post-images/p3_t.jpg");
    expect(share).toHaveBeenCalledTimes(2);
    expect(shares[1].id).toBe("s1");
    expect(tiles()[1].querySelector(".pf-post-composer__state")!.textContent).toBe(`Adding${ELLIPSIS}`);
  });

  it("the caption becomes the alt (ALT badge, Edit description); a typed alt isn't overwritten", async () => {
    const { pickShots, tiles, resolveShare } = await setup();
    await pickShots(0, 1);
    await resolveShare(0, shared("p1", { alt: "Boss down" }));
    const t = tiles()[0];
    expect(t.querySelector(".pf-post-composer__alt")!.textContent).toBe("ALT");
    expect(within(t).getByRole("button", { name: "Edit description of image 1" }).textContent).toBe("Edit description");
    // No caption: no default description.
    await resolveShare(1, shared("p2", { alt: "" }));
    expect(tiles()[1].querySelector(".pf-post-composer__alt")).toBeNull();
    expect(within(tiles()[1]).getByRole("button", { name: "Add description to image 2" })).toBeTruthy();
  });

  it("a typed alt isn't overwritten when the tile is shared again (expired, then Retry)", async () => {
    const { pickShots, tiles, resolveShare, shares, form, create, del } = await setup();
    await pickShots(0);
    await resolveShare(0, shared("p1", { alt: "Boss down" }));
    await act(async () => {
      fireEvent.click(within(tiles()[0]).getByRole("button", { name: "Edit description of image 1" }));
    });
    const dialog = screen.getByRole("dialog", { name: "Describe image 1" });
    expect((within(dialog).getByLabelText("Description") as HTMLTextAreaElement).value).toBe("Boss down");
    fireEvent.change(within(dialog).getByLabelText("Description"), { target: { value: "My words" } });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    });
    // The server dropped it: the tile goes back to failed with Retry (the F038 expire rule).
    create.mockRejectedValueOnce(new ApiError("validation", "Image 1 is no longer available; upload it again", 422));
    await act(async () => {
      fireEvent.submit(form);
    });
    expect(del).toHaveBeenCalledWith("p1");
    expect(tiles()[0].getAttribute("data-state")).toBe("failed");
    expect(tiles()[0].textContent).toContain("Image 1 is no longer available");
    await act(async () => {
      fireEvent.click(within(tiles()[0]).getByRole("button", { name: "Retry uploading image 1" }));
    });
    expect(shares).toHaveLength(2);
    expect(shares[1].id).toBe("s1");
    await resolveShare(1, shared("p9", { alt: "Boss down" }));
    await act(async () => {
      fireEvent.submit(form);
    });
    expect(create).toHaveBeenLastCalledWith({ body: "", images: [{ id: "p9", alt: "My words" }] });
  });

  it("posting sends images with the shared ids and alts", async () => {
    const { pickShots, resolveShare, form, create, input } = await setup();
    await pickShots(0, 1);
    await resolveShare(0, shared("p1", { alt: "Boss down" }));
    await resolveShare(1, shared("p2"));
    fireEvent.change(input, { target: { value: "Look" } });
    await act(async () => {
      fireEvent.submit(form);
    });
    expect(create).toHaveBeenCalledWith({ body: "Look", images: [{ id: "p1", alt: "Boss down" }, { id: "p2", alt: "" }] });
  });

  it("a failure shows the error and Retry, which calls the endpoint again", async () => {
    const { pickShots, rejectShare, resolveShare, tiles, share } = await setup();
    await pickShots(0);
    await rejectShare(0, new ApiError("not_found", "Screenshot not found", 404));
    const t = tiles()[0];
    expect(t.getAttribute("data-state")).toBe("failed");
    expect(t.textContent).toContain("Screenshot not found");
    await act(async () => {
      fireEvent.click(within(t).getByRole("button", { name: "Retry uploading image 1" }));
    });
    expect(share).toHaveBeenCalledTimes(2);
    expect(share.mock.calls[1][0]).toBe("s1");
    await resolveShare(1, shared("p1"));
    expect(tiles()[0].getAttribute("data-state")).toBe("ready");
  });

  it("with 4 tiles the button is aria-disabled and shows the full message; the picker marks added screenshots", async () => {
    const { pickShots, openPicker, fromShots, alertText, tiles } = await setup("/u/mia/posts", { shots: [shot(1), shot(2), shot(3), shot(4), shot(5)] });
    await pickShots(0, 1);
    const dialog = await openPicker();
    const items = Array.from(dialog.querySelectorAll<HTMLButtonElement>("button.pf-shot-picker__item"));
    expect(items[0].getAttribute("aria-disabled")).toBe("true");
    expect(items[0].querySelector(".pf-badge")!.textContent).toBe("Added");
    expect(dialog.querySelector("#pf-shot-picker-room")!.textContent).toBe("You can add 2 more images.");
    fireEvent.click(items[2]);
    fireEvent.click(items[3]);
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Add 2 screenshots" }));
    });
    expect(tiles()).toHaveLength(4);
    expect(fromShots.getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      fireEvent.click(fromShots);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(alertText()).toBe("You can add up to 4 images.");
  });

  it("unmount deletes ready shared uploads; the pending store records them", async () => {
    const { pickShots, resolveShare, utils, del } = await setup();
    await pickShots(0);
    await resolveShare(0, shared("p1"));
    expect(readPendingImages(miaUser.id).map((e) => e.id)).toEqual(["p1"]);
    expect(localStorage.getItem(postPendingKey(miaUser.id))).toContain("p1");
    utils.unmount();
    expect(del).toHaveBeenCalledWith("p1");
  });

  it("file and screenshot tiles share the queue, one at a time in order", async () => {
    const { pickShots, form, upload, share, uploads, resolveShare } = await setup();
    const fileInput = form.querySelector<HTMLInputElement>('input[type="file"]')!;
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [new File([new Uint8Array(4)], "a.png", { type: "image/png" })] } });
    });
    await pickShots(0);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(share).not.toHaveBeenCalled();
    await act(async () => {
      uploads[0].resolve({ id: "f1", imageUrl: "/a.png", thumbUrl: "/a_t.jpg", width: 1, height: 1, expiresAt: "x" });
    });
    expect(share).toHaveBeenCalledTimes(1);
    await resolveShare(0, shared("p1"));
  });
});

describe("PostComposer F051: ?screenshot=", () => {
  it("adds one tile with no image, removes the parameter with replace, focuses the textarea", async () => {
    const { tiles, share, input } = await setup("/u/mia/posts?screenshot=s1&x=1");
    expect(share).toHaveBeenCalledTimes(1);
    expect(share.mock.calls[0][0]).toBe("s1");
    expect(tiles()).toHaveLength(1);
    expect(tiles()[0].querySelector("img")).toBeNull();
    expect(tiles()[0].querySelector(".pf-post-composer__state")!.textContent).toBe(`Adding${ELLIPSIS}`);
    expect(currentLocation()).toBe("/u/mia/posts?x=1");
    expect(document.activeElement).toBe(input);
  });

  it("with gameId and no attachment, the game is loaded and attached", async () => {
    const { resolveShare, getGame, form } = await setup("/u/mia/posts?screenshot=s1");
    expect(getGame).not.toHaveBeenCalled();
    await resolveShare(0, shared("p1", { gameId: "g1", alt: "Boss down" }));
    await act(async () => {});
    expect(getGame).toHaveBeenCalledWith("g1");
    expect(within(form).getByRole("button", { name: "Remove attachment" })).toBeTruthy();
    expect(form.querySelector(".pf-post-composer__attachment")!.textContent).toContain("Kiln Clash");
  });

  it("with ?attach= the screenshot's game isn't attached", async () => {
    const { resolveShare, getGame } = await setup("/u/mia/posts?attach=game:g7&screenshot=s1");
    expect(getGame).toHaveBeenCalledTimes(1);
    expect(getGame).toHaveBeenCalledWith("g7");
    await resolveShare(0, shared("p1", { gameId: "g1" }));
    await act(async () => {});
    expect(getGame).toHaveBeenCalledTimes(1);
  });

  it("with an existing attachment (a restored draft's) the screenshot's game isn't attached", async () => {
    writePostDraft(miaUser.id, { body: "Draft text", attach: { type: "game", id: "g5" } });
    const { resolveShare, getGame, form, input } = await setup("/u/mia/posts?screenshot=s1");
    expect(input.value).toBe("Draft text");
    expect(getGame).toHaveBeenCalledTimes(1);
    expect(getGame).toHaveBeenCalledWith("g5");
    expect(form.querySelector(".pf-post-composer__attachment")).not.toBeNull();
    await resolveShare(0, shared("p1", { gameId: "g1" }));
    await act(async () => {});
    expect(getGame).toHaveBeenCalledTimes(1);
  });

  it("with gameId: null nothing is attached", async () => {
    const { resolveShare, getGame, form } = await setup("/u/mia/posts?screenshot=s1");
    await resolveShare(0, shared("p1", { gameId: null }));
    await act(async () => {});
    expect(getGame).not.toHaveBeenCalled();
    expect(form.querySelector(".pf-post-composer__attachment")).toBeNull();
  });

  it("a failed game load shows no message and attaches nothing", async () => {
    const { resolveShare, getGame, form, alertText } = await setup("/u/mia/posts?screenshot=s1");
    getGame.mockRejectedValue(new ApiError("not_found", "Game not found", 404));
    await resolveShare(0, shared("p1", { gameId: "g1" }));
    await act(async () => {});
    expect(getGame).toHaveBeenCalledWith("g1");
    expect(alertText()).toBeNull();
    expect(form.querySelector(".pf-post-composer__attachment")).toBeNull();
  });

  it("a failed share shows the error with Retry and Remove image 1", async () => {
    const { rejectShare, tiles } = await setup("/u/mia/posts?screenshot=s1");
    await rejectShare(0, new ApiError("not_found", "Screenshot not found", 404));
    const t = tiles()[0];
    expect(t.textContent).toContain("Screenshot not found");
    expect(within(t).getByRole("button", { name: "Retry uploading image 1" })).toBeTruthy();
    expect(within(t).getByRole("button", { name: "Remove image 1" })).toBeTruthy();
  });
});
