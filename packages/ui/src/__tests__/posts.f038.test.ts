// F038: pure post image helpers (spec sections 0.10-0.12). Kept ASCII-only.
import { describe, expect, it } from "vitest";
import type { PostImage } from "../api/types";
import {
  altTextLength,
  canSubmitPost,
  checkPostImageFile,
  normalizeAltText,
  POST_CHARS_MESSAGE,
  POST_COMPOSER_HINT,
  POST_IMAGE_ALT_MAX,
  POST_IMAGE_MAX_BYTES,
  POST_IMAGE_TYPES,
  POST_IMAGES_MAX,
  postImageFallbackAlt,
  postImageLabel,
  postImagesOf,
  singleImageRatio,
  validateAltText,
} from "../posts";

const img = (id: string, over: Partial<PostImage> = {}): PostImage => ({
  id,
  imageUrl: `/media/post-images/${id}.png`,
  thumbUrl: `/media/post-images/${id}_t.jpg`,
  width: 1600,
  height: 900,
  alt: "",
  ...over,
});

describe("F038 constants", () => {
  it("match the contract", () => {
    expect(POST_IMAGES_MAX).toBe(4);
    expect(POST_IMAGE_ALT_MAX).toBe(400);
    expect(POST_IMAGE_MAX_BYTES).toBe(2097152);
    expect(POST_IMAGE_TYPES).toEqual(["image/png", "image/jpeg", "image/webp"]);
    expect(POST_COMPOSER_HINT).toBe("Add up to 4 images and attach a game or collection.");
  });
});

describe("postImageLabel", () => {
  it("has the four forms", () => {
    expect(postImageLabel(1, 1, "")).toBe("View image");
    expect(postImageLabel(1, 1, "Boss arena")).toBe("View image: Boss arena");
    expect(postImageLabel(2, 3, "")).toBe("View image 2 of 3");
    expect(postImageLabel(1, 2, "Boss arena")).toBe("View image 1 of 2: Boss arena");
  });
});

describe("postImageFallbackAlt", () => {
  it("one image and several", () => {
    expect(postImageFallbackAlt(1, 1, "Mia")).toBe("Image from a post by Mia");
    expect(postImageFallbackAlt(3, 4, "Mia")).toBe("Image 3 of 4 from a post by Mia");
  });
});

describe("singleImageRatio", () => {
  it("clamps to 0.8-2", () => {
    expect(singleImageRatio(4000, 1000)).toBe(2);
    expect(singleImageRatio(1000, 4000)).toBe(0.8);
    expect(singleImageRatio(1600, 900)).toBeCloseTo(1.7777, 3);
  });
  it("unusable sizes give 1", () => {
    expect(singleImageRatio(0, 100)).toBe(1);
    expect(singleImageRatio(100, Number.NaN)).toBe(1);
  });
});

describe("checkPostImageFile", () => {
  const f = (name: string, type: string, size = 10) => ({ name, type, size });
  it("a GIF is refused", () => {
    expect(checkPostImageFile(f("dance.gif", "image/gif"))).toBe("dance.gif isn't a PNG, JPEG or WebP image.");
  });
  it("a 2,097,153-byte PNG is too large; 2,097,152 is fine", () => {
    expect(checkPostImageFile(f("big.png", "image/png", 2097153))).toBe("big.png is larger than 2 MB.");
    expect(checkPostImageFile(f("ok.png", "image/png", 2097152))).toBeNull();
  });
  it("an empty type falls back to the extension, case-insensitive", () => {
    expect(checkPostImageFile(f("PHOTO.JPG", ""))).toBeNull();
    expect(checkPostImageFile(f("a.Jpeg", ""))).toBeNull();
    expect(checkPostImageFile(f("a.webp", ""))).toBeNull();
    expect(checkPostImageFile(f("notes.txt", ""))).toBe("notes.txt isn't a PNG, JPEG or WebP image.");
  });
  it("the type wins over the extension when present", () => {
    expect(checkPostImageFile(f("x.png", "text/plain"))).toBe("x.png isn't a PNG, JPEG or WebP image.");
    expect(checkPostImageFile(f("x.bin", "image/webp"))).toBeNull();
  });
  it("the type check comes before the size check", () => {
    expect(checkPostImageFile(f("huge.gif", "image/gif", 9999999))).toBe("huge.gif isn't a PNG, JPEG or WebP image.");
  });
});

describe("normalizeAltText / validateAltText / altTextLength", () => {
  it("line breaks become spaces", () => {
    expect(normalizeAltText("a\r\nb")).toBe("a b");
    expect(normalizeAltText("a\rb\nc")).toBe("a b c");
  });
  it("validateAltText rejects the forbidden set, LF included", () => {
    expect(validateAltText("A boss arena at dusk")).toBeNull();
    expect(validateAltText("")).toBeNull();
    expect(validateAltText("a\tb")).toBe(POST_CHARS_MESSAGE);
    expect(validateAltText("a\nb")).toBe(POST_CHARS_MESSAGE);
    expect(validateAltText(`a${String.fromCodePoint(0x202e)}b`)).toBe(POST_CHARS_MESSAGE);
    expect(validateAltText(`a${String.fromCodePoint(0x200b)}b`)).toBe(POST_CHARS_MESSAGE);
  });
  it("altTextLength counts code points of the trimmed text", () => {
    expect(altTextLength("  ab  ")).toBe(2);
    expect(altTextLength(String.fromCodePoint(0x1f600).repeat(3))).toBe(3);
  });
});

describe("postImagesOf", () => {
  it("absent or not an array gives []", () => {
    expect(postImagesOf({})).toEqual([]);
    expect(postImagesOf({ images: null as unknown as PostImage[] })).toEqual([]);
    expect(postImagesOf(null)).toEqual([]);
  });
  it("drops invalid entries and caps at 4", () => {
    const bad = [
      null,
      5,
      { ...img("x1"), id: 7 },
      { ...img("x2"), thumbUrl: null },
      { ...img("x3"), alt: undefined },
      img("x4", { width: 0 }),
      img("x5", { height: -3 }),
      { ...img("x6"), width: "10" },
    ] as unknown as PostImage[];
    const good = ["a", "b", "c", "d", "e"].map((id) => img(id));
    const out = postImagesOf({ images: [bad[0], good[0], ...bad.slice(1), good[1], good[2], good[3], good[4]] });
    expect(out.map((i) => i.id)).toEqual(["a", "b", "c", "d"]);
  });
});

describe("canSubmitPost", () => {
  const base = { length: 0, ready: 0, pending: 0, busy: false, attaching: false };
  it("needs text or a ready image", () => {
    expect(canSubmitPost(base)).toBe(false);
    expect(canSubmitPost({ ...base, length: 1 })).toBe(true);
    expect(canSubmitPost({ ...base, ready: 1 })).toBe(true);
  });
  it("blocks over 500, busy, attaching and pending uploads", () => {
    expect(canSubmitPost({ ...base, length: 500 })).toBe(true);
    expect(canSubmitPost({ ...base, length: 501 })).toBe(false);
    expect(canSubmitPost({ ...base, length: 3, busy: true })).toBe(false);
    expect(canSubmitPost({ ...base, length: 3, attaching: true })).toBe(false);
    expect(canSubmitPost({ ...base, length: 3, ready: 1, pending: 1 })).toBe(false);
  });
});
