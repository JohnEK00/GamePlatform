// F038 section 0.10: the post image grid and its lightbox. Kept ASCII-only.
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PostImage } from "../api/types";
import { PostImages } from "../components/PostImages";
import { miaRef, post } from "./postFixtures";
import { makeClient, renderWith } from "./postRender";

afterEach(() => vi.restoreAllMocks());

const postImage =(id: string, over: Partial<PostImage> = {}): PostImage => ({
  id,
  imageUrl: `/media/post-images/${id}.png`,
  thumbUrl: `/media/post-images/${id}_t.jpg`,
  width: 1600,
  height: 900,
  alt: "",
  ...over,
});

async function show(images: PostImage[]) {
  const client = makeClient(null);
  const utils = await renderWith(client, <PostImages post={post("p1", { images })} />);
  return { grid: utils.container.querySelector<HTMLElement>(".pf-post-images"), container: utils.container };
}

const cells = (grid: HTMLElement) => Array.from(grid.querySelectorAll<HTMLElement>(".pf-post-images__cell"));
const dialog = () => screen.queryByRole("dialog");

describe("PostImages grid", () => {
  it("no images renders nothing", async () => {
    expect((await show([])).grid).toBeNull();
    const client = makeClient(null);
    const utils = await renderWith(client, <PostImages post={{ author: miaRef }} />);
    expect(utils.container.querySelector(".pf-post-images")).toBeNull();
  });

  it.each([1, 2, 3, 4])("%i image(s): data-count and one button cell each", async (n) => {
    const images = Array.from({ length: n }, (_, i) => postImage(`i${i + 1}`));
    const { grid } = await show(images);
    expect(grid!.getAttribute("data-count")).toBe(String(n));
    const list = cells(grid!);
    expect(list).toHaveLength(n);
    for (const c of list) {
      expect(c.tagName).toBe("BUTTON");
      expect(c.getAttribute("type")).toBe("button");
    }
    if (n > 1) expect(list[0].style.aspectRatio).toBe("");
  });

  it("a single image carries its clamped ratio inline", async () => {
    // jsdom serialises a bare ratio `r` as `r / 1`.
    const ratio = (el: HTMLElement) => Number(el.style.aspectRatio.split("/")[0].trim());
    const { grid } = await show([postImage("i1", { width: 4000, height: 1000 })]);
    expect(ratio(cells(grid!)[0])).toBe(2);
    const tall = await show([postImage("i2", { width: 1000, height: 4000 })]);
    expect(ratio(cells(tall.grid!)[0])).toBe(0.8);
    const wide = await show([postImage("i3", { width: 1600, height: 900 })]);
    expect(ratio(cells(wide.grid!)[0])).toBeCloseTo(1.7777, 3);
  });

  it("cell images: the thumbnail on the server, alt empty, lazy, async, with the size", async () => {
    const { grid } = await show([postImage("i1")]);
    const img = cells(grid!)[0].querySelector("img")!;
    expect(img.getAttribute("src")).toBe("http://api.test/media/post-images/i1_t.jpg");
    expect(img.getAttribute("alt")).toBe("");
    expect(img.getAttribute("loading")).toBe("lazy");
    expect(img.getAttribute("decoding")).toBe("async");
    expect(img.getAttribute("width")).toBe("1600");
    expect(img.getAttribute("height")).toBe("900");
  });

  it("labels, and the ALT badge only with alt", async () => {
    const { grid } = await show([postImage("i1", { alt: "Boss arena" }), postImage("i2")]);
    const [a, b] = cells(grid!);
    expect(a.getAttribute("aria-label")).toBe("View image 1 of 2: Boss arena");
    expect(b.getAttribute("aria-label")).toBe("View image 2 of 2");
    const badge = a.querySelector(".pf-post-images__alt")!;
    expect(badge.textContent).toBe("ALT");
    expect(badge.getAttribute("aria-hidden")).toBe("true");
    expect(b.querySelector(".pf-post-images__alt")).toBeNull();
    const single = await show([postImage("i3", { alt: "Title screen" })]);
    expect(cells(single.grid!)[0].getAttribute("aria-label")).toBe("View image: Title screen");
  });

  it("onError turns the cell into a plain `Image unavailable` box", async () => {
    const { grid } = await show([postImage("i1"), postImage("i2")]);
    fireEvent.error(cells(grid!)[1].querySelector("img")!);
    const [a, b] = cells(grid!);
    expect(a.tagName).toBe("BUTTON");
    expect(b.tagName).toBe("DIV");
    expect(b.className).toBe("pf-post-images__cell is-broken");
    const text = b.querySelector("span")!;
    expect(text.className).toBe("pf-muted pf-small");
    expect(text.textContent).toBe("Image unavailable");
    expect(b.querySelector("img")).toBeNull();
  });
});

describe("PostImageLightbox", () => {
  it("opens at the clicked image, with the h2, the alt, the caption and the actions", async () => {
    const { grid } = await show([postImage("i1", { alt: "Boss arena" }), postImage("i2"), postImage("i3")]);
    const first = cells(grid!)[0];
    first.focus();
    fireEvent.click(first);
    const d = dialog()!;
    expect(d.className).toBe("pf-modal pf-modal--wide pf-lightbox");
    expect(d.getAttribute("aria-modal")).toBe("true");
    const h2 = d.querySelector("h2")!;
    expect(h2.className).toBe("pf-sr-only");
    expect(h2.textContent).toBe("Image 1 of 3");
    expect(d.getAttribute("aria-labelledby")).toBe(h2.id);
    expect(d.parentElement!.className).toBe("pf-modal-backdrop");
    const img = d.querySelector("figure.pf-lightbox__figure img")!;
    expect(img.getAttribute("src")).toBe("http://api.test/media/post-images/i1.png");
    expect(img.getAttribute("alt")).toBe("Boss arena");
    expect(img.getAttribute("width")).toBe("1600");
    expect(d.querySelector("figcaption.pf-lightbox__caption")!.textContent).toBe("Boss arena");
    const actions = d.querySelector(".pf-shot-dialog__actions")!;
    const open = within(actions).getByRole("link", { name: "Open image" });
    expect(open.getAttribute("href")).toBe("http://api.test/media/post-images/i1.png");
    expect(open.getAttribute("target")).toBe("_blank");
    expect(open.getAttribute("rel")).toBe("noopener");
    expect(within(actions).getByRole("button", { name: "Close" })).toBeTruthy();
    // No delete or report in the lightbox.
    expect(within(d).queryByRole("button", { name: /Delete|Report/ })).toBeNull();
  });

  it("the fallback alt without a description, and no caption", async () => {
    const { grid } = await show([postImage("i1"), postImage("i2")]);
    fireEvent.click(cells(grid!)[1]);
    const d = dialog()!;
    expect(d.querySelector("h2")!.textContent).toBe("Image 2 of 2");
    expect(d.querySelector("figure img")!.getAttribute("alt")).toBe("Image 2 of 2 from a post by Mia");
    expect(d.querySelector("figcaption")).toBeNull();
  });

  it("one image: the h2 is `Image`, the fallback has no number, and there are no arrows", async () => {
    const { grid } = await show([postImage("i1")]);
    fireEvent.click(cells(grid!)[0]);
    const d = dialog()!;
    expect(d.querySelector("h2")!.textContent).toBe("Image");
    expect(d.querySelector("figure img")!.getAttribute("alt")).toBe("Image from a post by Mia");
    expect(within(d).queryByRole("button", { name: "Previous image" })).toBeNull();
    expect(within(d).queryByRole("button", { name: "Next image" })).toBeNull();
  });

  it("the arrows: buttons and keys, aria-disabled at the ends", async () => {
    const { grid } = await show([postImage("i1"), postImage("i2"), postImage("i3")]);
    fireEvent.click(cells(grid!)[0]);
    const d = dialog()!;
    const prev = within(d).getByRole("button", { name: "Previous image" });
    const next = within(d).getByRole("button", { name: "Next image" });
    const title = () => d.querySelector("h2")!.textContent;
    expect(prev.getAttribute("aria-disabled")).toBe("true");
    expect(next.getAttribute("aria-disabled")).toBe("false");
    fireEvent.click(prev);
    expect(title()).toBe("Image 1 of 3");
    fireEvent.click(next);
    expect(title()).toBe("Image 2 of 3");
    fireEvent.keyDown(d, { key: "ArrowRight" });
    expect(title()).toBe("Image 3 of 3");
    expect(next.getAttribute("aria-disabled")).toBe("true");
    fireEvent.keyDown(d, { key: "ArrowRight" });
    fireEvent.click(next);
    expect(title()).toBe("Image 3 of 3");
    fireEvent.keyDown(d, { key: "ArrowLeft" });
    expect(title()).toBe("Image 2 of 3");
    expect(d.querySelector("figure img")!.getAttribute("src")).toBe("http://api.test/media/post-images/i2.png");
  });

  it("Escape closes and focus returns to the cell; Close and the backdrop close too", async () => {
    const { grid } = await show([postImage("i1"), postImage("i2")]);
    const second = cells(grid!)[1];
    second.focus();
    fireEvent.click(second);
    expect(dialog()).not.toBeNull();
    await act(async () => {
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    });
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(second);

    second.focus();
    fireEvent.click(second);
    fireEvent.click(within(dialog()!).getByRole("button", { name: "Close" }));
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(second);

    fireEvent.click(second);
    const backdrop = dialog()!.parentElement!;
    fireEvent.mouseDown(backdrop);
    expect(dialog()).toBeNull();
  });

  it("a broken image reached by the arrows shows `Image unavailable` in the figure", async () => {
    const { grid } = await show([postImage("i1"), postImage("i2")]);
    fireEvent.error(cells(grid!)[1].querySelector("img")!);
    fireEvent.click(cells(grid!)[0]);
    const d = dialog()!;
    fireEvent.click(within(d).getByRole("button", { name: "Next image" }));
    const figure = d.querySelector("figure.pf-lightbox__figure")!;
    expect(figure.querySelector("img")).toBeNull();
    expect(figure.textContent).toBe("Image unavailable");
  });

  it("a full image that fails in the lightbox shows `Image unavailable`", async () => {
    const { grid } = await show([postImage("i1")]);
    fireEvent.click(cells(grid!)[0]);
    fireEvent.error(dialog()!.querySelector("figure img")!);
    expect(dialog()!.querySelector("figure")!.textContent).toBe("Image unavailable");
  });
});
