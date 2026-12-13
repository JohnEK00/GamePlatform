// F038 section 0.11: composer 2 image tiles (mocked uploadPostImage with progress). Kept ASCII-only.
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { PostImageUpload, UploadProgress } from "../api/types";
import { PostComposer } from "../components/PostComposer";
import { deferred } from "./collectionFixtures";
import { miaRef, miaUser, post } from "./postFixtures";
import { makeClient, renderWith } from "./postRender";

const ELLIPSIS = String.fromCodePoint(0x2026);
const NBSP = String.fromCodePoint(0xa0);

const origCreate = URL.createObjectURL;
const origRevoke = URL.revokeObjectURL;
let urlSeq = 0;
beforeEach(() => {
  urlSeq = 0;
  URL.createObjectURL = vi.fn(() => `blob:local-${++urlSeq}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  URL.createObjectURL = origCreate;
  URL.revokeObjectURL = origRevoke;
  vi.restoreAllMocks();
});

const up = (id: string): PostImageUpload => ({
  id,
  imageUrl: `/media/post-images/${id}.png`,
  thumbUrl: `/media/post-images/${id}_t.jpg`,
  width: 800,
  height: 600,
  expiresAt: "2026-12-14T12:00:00.000Z",
});

const png = (name: string, size = 10) => new File([new Uint8Array(size)], name, { type: "image/png" });

type Call = { file: Blob; progress?: UploadProgress; d: ReturnType<typeof deferred<PostImageUpload>> };

async function setup() {
  const client = makeClient(miaUser);
  const calls: Call[] = [];
  const upload = vi.spyOn(client, "uploadPostImage").mockImplementation((file, progress) => {
    const d = deferred<PostImageUpload>();
    calls.push({ file, progress, d });
    return d.promise;
  });
  const del = vi.spyOn(client, "deletePostImage").mockResolvedValue(undefined);
  const create = vi.spyOn(client, "createPost").mockImplementation(async (req) => post("new", { body: req.body, author: miaRef, canDelete: true }));
  const utils = await renderWith(client, <PostComposer />, "/u/mia/posts", miaUser);
  const form = screen.getByRole("form", { name: "New post" });
  const input = screen.getByLabelText("Post text") as HTMLTextAreaElement;
  const fileInput = form.querySelector<HTMLInputElement>('input[type="file"]')!;
  const submit = within(form).getByRole("button", { name: "Post" }) as HTMLButtonElement;
  const addBtn = within(form).getByRole("button", { name: /Add images/ });
  const tiles = () => Array.from(form.querySelectorAll<HTMLElement>("li.pf-post-composer__image"));
  // The live region alternates a trailing no-break space so repeats are announced; strip it.
  const status = () => form.lastElementChild!.textContent!.split(NBSP).join("");
  const alertText = () => within(form).queryByRole("alert")?.textContent ?? null;
  const pick = async (...files: File[]) => {
    await act(async () => {
      fireEvent.change(fileInput, { target: { files } });
    });
  };
  const resolve = async (i: number, id: string) => {
    await act(async () => {
      calls[i].d.resolve(up(id));
    });
  };
  const reject = async (i: number, e: unknown) => {
    await act(async () => {
      calls[i].d.reject(e);
    });
  };
  return { client, calls, upload, del, create, utils, form, input, fileInput, submit, addBtn, tiles, status, alertText, pick, resolve, reject };
}

describe("PostComposer F038: adding and uploading", () => {
  it("the file input clicks through from Add images", async () => {
    const { fileInput, addBtn } = await setup();
    const click = vi.spyOn(fileInput, "click").mockImplementation(() => {});
    fireEvent.click(addBtn);
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("two files make two tiles; uploads run one at a time with progress, then the thumbnail and the announcement", async () => {
    const { pick, tiles, calls, upload, resolve, status, form, fileInput } = await setup();
    await pick(png("a.png"), png("b.png"));
    expect(fileInput.value).toBe("");
    expect(tiles()).toHaveLength(2);
    expect(form.querySelector("ul.pf-post-composer__images")!.getAttribute("aria-label")).toBe("Images");
    expect(upload).toHaveBeenCalledTimes(1);
    expect((calls[0].file as File).name).toBe("a.png");
    const [t1, t2] = tiles();
    expect(t1.getAttribute("data-state")).toBe("uploading");
    expect(t1.textContent).toContain(`Uploading${ELLIPSIS} 0%`);
    expect(t2.getAttribute("data-state")).toBe("queued");
    expect(t2.textContent).toContain(`Waiting${ELLIPSIS}`);
    expect(t1.querySelector("img")!.getAttribute("src")).toBe("blob:local-1");
    expect(t1.querySelector("img")!.getAttribute("alt")).toBe("");
    await act(async () => {
      calls[0].progress!({ loaded: 5, total: 10, fraction: 0.5 });
    });
    expect(tiles()[0].textContent).toContain(`Uploading${ELLIPSIS} 50%`);
    await resolve(0, "i1");
    expect(tiles()[0].getAttribute("data-state")).toBe("ready");
    expect(tiles()[0].querySelector("img")!.getAttribute("src")).toBe("http://api.test/media/post-images/i1_t.jpg");
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:local-1");
    expect(status()).toBe("Image 1 uploaded.");
    expect(upload).toHaveBeenCalledTimes(2);
    expect(tiles()[1].getAttribute("data-state")).toBe("uploading");
    await resolve(1, "i2");
    expect(status()).toBe("Image 2 uploaded.");
    const t = tiles()[0];
    expect(within(t).getByRole("button", { name: "Add description to image 1" }).getAttribute("aria-haspopup")).toBe("dialog");
    expect(within(t).getByRole("button", { name: "Remove image 1" }).textContent).toBe(String.fromCodePoint(0x2715));
  });

  it("the type, size and fifth-file messages; the files that fit are still added", async () => {
    const { pick, tiles, alertText } = await setup();
    await pick(new File(["x"], "dance.gif", { type: "image/gif" }), png("ok.png"));
    expect(alertText()).toBe("dance.gif isn't a PNG, JPEG or WebP image.");
    expect(tiles()).toHaveLength(1);
    await pick(png("big.png", 2097153), png("ok2.png"));
    expect(alertText()).toBe("big.png is larger than 2 MB.");
    expect(tiles()).toHaveLength(2);
    await pick(png("c.png"), png("d.png"), png("e.png"));
    expect(alertText()).toBe("You can add up to 4 images.");
    expect(tiles()).toHaveLength(4);
  });

  it("Add images is aria-disabled (not disabled) at 4 and pressing it shows the limit", async () => {
    const { pick, addBtn, fileInput, alertText } = await setup();
    await pick(png("a.png"), png("b.png"), png("c.png"));
    expect(addBtn.hasAttribute("aria-disabled")).toBe(false);
    await pick(png("d.png"));
    expect(addBtn.getAttribute("aria-disabled")).toBe("true");
    expect((addBtn as HTMLButtonElement).disabled).toBe(false);
    const click = vi.spyOn(fileInput, "click").mockImplementation(() => {});
    fireEvent.click(addBtn);
    expect(click).not.toHaveBeenCalled();
    expect(alertText()).toBe("You can add up to 4 images.");
  });

  it("pasting an image file adds a tile (default prevented); text only doesn't", async () => {
    const { input, tiles } = await setup();
    const ev1 = await act(async () => fireEvent.paste(input, { clipboardData: { files: [png("shot.png")], getData: () => "" } }));
    expect(ev1).toBe(false);
    expect(tiles()).toHaveLength(1);
    const ev2 = await act(async () => fireEvent.paste(input, { clipboardData: { files: [], getData: () => "hello" } }));
    expect(ev2).toBe(true);
    expect(tiles()).toHaveLength(1);
    // A mixed clipboard keeps the text paste and still adds the file.
    const ev3 = await act(async () => fireEvent.paste(input, { clipboardData: { files: [png("two.png")], getData: () => "caption" } }));
    expect(ev3).toBe(true);
    expect(tiles()).toHaveLength(2);
  });
});

describe("PostComposer F038: failures, posting and removal", () => {
  it("a failed upload shows the message and Retry; Post with a failed tile is refused", async () => {
    const { pick, reject, tiles, status, input, form, create, calls, resolve } = await setup();
    await pick(png("a.png"));
    await reject(0, new ApiError("unavailable", "The server is busy, try again in a few seconds", 503, 5));
    const t = tiles()[0];
    expect(t.getAttribute("data-state")).toBe("failed");
    expect(t.textContent).toContain("The server is busy, try again in a few seconds");
    expect(status()).toBe("Image 1 didn't upload: The server is busy, try again in a few seconds");
    fireEvent.change(input, { target: { value: "hello" } });
    await act(async () => {
      fireEvent.submit(form);
    });
    expect(within(form).getByRole("alert").textContent).toBe("Remove or retry the images that didn't upload.");
    expect(create).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(within(t).getByRole("button", { name: "Retry uploading image 1" }));
    });
    expect(calls).toHaveLength(2);
    expect(tiles()[0].getAttribute("data-state")).toBe("uploading");
    await resolve(1, "i1");
    expect(tiles()[0].getAttribute("data-state")).toBe("ready");
  });

  it("Post is disabled while uploading, and enabled with an empty body and one ready image", async () => {
    const { pick, submit, resolve, input } = await setup();
    await pick(png("a.png"));
    expect(submit.disabled).toBe(true);
    fireEvent.change(input, { target: { value: "text" } });
    expect(submit.disabled).toBe(true);
    fireEvent.change(input, { target: { value: "" } });
    await resolve(0, "i1");
    expect(submit.disabled).toBe(false);
  });

  it("the request has images [{ id, alt }] in order; success clears the tiles without server deletes", async () => {
    const { pick, resolve, form, create, del, tiles } = await setup();
    await pick(png("a.png"), png("b.png"));
    await resolve(0, "i1");
    await resolve(1, "i2");
    // Describe image 2.
    await act(async () => {
      fireEvent.click(within(tiles()[1]).getByRole("button", { name: "Add description to image 2" }));
    });
    const dialog = screen.getByRole("dialog", { name: "Describe image 2" });
    fireEvent.change(within(dialog).getByLabelText("Description"), { target: { value: "Boss arena" } });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    });
    expect(within(tiles()[1]).getByRole("button", { name: "Edit description of image 2" }).textContent).toBe("Edit description");
    expect(tiles()[1].querySelector(".pf-post-composer__alt")!.textContent).toBe("ALT");
    expect(tiles()[0].querySelector(".pf-post-composer__alt")).toBeNull();
    await act(async () => {
      fireEvent.submit(form);
    });
    expect(create).toHaveBeenCalledWith({ body: "", images: [{ id: "i1", alt: "" }, { id: "i2", alt: "Boss arena" }] });
    expect(tiles()).toHaveLength(0);
    expect(del).not.toHaveBeenCalled();
  });

  it("no images: the request has no images key", async () => {
    const { input, form, create } = await setup();
    fireEvent.change(input, { target: { value: "Plain" } });
    await act(async () => {
      fireEvent.submit(form);
    });
    expect(create).toHaveBeenCalledWith({ body: "Plain" });
  });

  it("a server error keeps the tiles and shows the message", async () => {
    const { pick, resolve, form, create, tiles } = await setup();
    create.mockRejectedValueOnce(new ApiError("validation", "Image 1 is no longer available; upload it again", 422));
    await pick(png("a.png"));
    await resolve(0, "i1");
    await act(async () => {
      fireEvent.submit(form);
    });
    expect(within(form).getByRole("alert").textContent).toBe("Image 1 is no longer available; upload it again");
    expect(tiles()).toHaveLength(1);
  });

  it("the hint goes away with images", async () => {
    const { pick, form, input } = await setup();
    expect(within(form).queryByText("Add up to 4 images and attach a game or collection.")).not.toBeNull();
    await pick(png("a.png"));
    expect(within(form).queryByText("Add up to 4 images and attach a game or collection.")).toBeNull();
    expect(input.getAttribute("aria-describedby")!.split(" ")).toHaveLength(1);
  });

  it("Remove deletes a ready tile on the server and moves focus by the rule", async () => {
    const { pick, resolve, tiles, del, addBtn, form } = await setup();
    await pick(png("a.png"), png("b.png"), png("c.png"));
    await resolve(0, "i1");
    await resolve(1, "i2");
    await resolve(2, "i3");
    // Remove the middle one: focus goes to the tile now at that position (old image 3).
    await act(async () => {
      fireEvent.click(within(tiles()[1]).getByRole("button", { name: "Remove image 2" }));
    });
    expect(del).toHaveBeenCalledWith("i2");
    expect(tiles()).toHaveLength(2);
    expect(document.activeElement).toBe(within(tiles()[1]).getByRole("button", { name: "Remove image 2" }));
    // Remove the last: focus goes to the previous tile's remove button.
    await act(async () => {
      fireEvent.click(within(tiles()[1]).getByRole("button", { name: "Remove image 2" }));
    });
    expect(document.activeElement).toBe(within(tiles()[0]).getByRole("button", { name: "Remove image 1" }));
    // Remove the only one: focus goes to Add images.
    await act(async () => {
      fireEvent.click(within(tiles()[0]).getByRole("button", { name: "Remove image 1" }));
    });
    expect(form.querySelector("ul.pf-post-composer__images")).toBeNull();
    expect(document.activeElement).toBe(addBtn);
    expect(del.mock.calls.map((c) => c[0])).toEqual(["i2", "i3", "i1"]);
  });

  it("removing an uploading tile deletes the image once its upload resolves", async () => {
    const { pick, tiles, resolve, del, upload } = await setup();
    await pick(png("a.png"), png("b.png"));
    await act(async () => {
      fireEvent.click(within(tiles()[0]).getByRole("button", { name: "Remove image 1" }));
    });
    expect(del).not.toHaveBeenCalled();
    await resolve(0, "late");
    expect(del).toHaveBeenCalledWith("late");
    // The queue moves on to the next tile.
    expect(upload).toHaveBeenCalledTimes(2);
    expect(tiles()[0].getAttribute("data-state")).toBe("uploading");
  });

  it("unmount deletes ready tiles, and an uploading one once it resolves", async () => {
    const { pick, resolve, del, utils, calls } = await setup();
    await pick(png("a.png"), png("b.png"));
    await resolve(0, "i1");
    utils.unmount();
    expect(del).toHaveBeenCalledWith("i1");
    await act(async () => {
      calls[1].d.resolve(up("i2"));
    });
    expect(del).toHaveBeenCalledWith("i2");
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:local-2");
  });
});
