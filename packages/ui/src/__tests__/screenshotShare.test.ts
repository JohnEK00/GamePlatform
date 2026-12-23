// F051: pure helpers and texts of screenshotShare.ts (spec section 0). Kept ASCII-only.
import { describe, expect, it } from "vitest";
import * as ui from "../index";
import {
  isPickableScreenshot,
  isValidScreenshotPostImage,
  parseScreenshotParam,
  postShareScreenshotPath,
  SCREENSHOT_PARAM,
  SCREENSHOT_SHARE_HELP_ANSWER,
  SCREENSHOT_SHARE_HELP_QUESTION,
  SHARE_AS_POST_LABEL,
  SHOT_PICKER_EMPTY,
  SHOT_PICKER_ERROR,
  SHOT_PICKER_PER_PAGE,
  SHOT_PICKER_TITLE,
  SHOT_TILE_ADDING,
  shotPickerAddLabel,
  shotPickerItemLabel,
  shotPickerRoomText,
} from "../screenshotShare";

describe("screenshotShare F051", () => {
  it("constants", () => {
    expect(SHOT_PICKER_PER_PAGE).toBe(24);
    expect(SCREENSHOT_PARAM).toBe("screenshot");
  });

  it("parseScreenshotParam: null, empty and over 100 characters are null", () => {
    expect(parseScreenshotParam(null)).toBeNull();
    expect(parseScreenshotParam(undefined)).toBeNull();
    expect(parseScreenshotParam("")).toBeNull();
    expect(parseScreenshotParam("x".repeat(101))).toBeNull();
    expect(parseScreenshotParam("x".repeat(100))).toBe("x".repeat(100));
    expect(parseScreenshotParam("s1")).toBe("s1");
  });

  it("postShareScreenshotPath encodes the username and the id", () => {
    expect(postShareScreenshotPath("mia", "s1")).toBe("/u/mia/posts?screenshot=s1");
    expect(postShareScreenshotPath("a b", "x/y?z&w")).toBe("/u/a%20b/posts?screenshot=x%2Fy%3Fz%26w");
  });

  it("texts verbatim", () => {
    expect(shotPickerRoomText(0)).toBe("No more images fit in this post.");
    expect(shotPickerRoomText(1)).toBe("You can add 1 more image.");
    expect(shotPickerRoomText(3)).toBe("You can add 3 more images.");
    expect(shotPickerRoomText(-2)).toBe("No more images fit in this post.");
    expect(shotPickerAddLabel(0)).toBe("Add screenshots");
    expect(shotPickerAddLabel(1)).toBe("Add 1 screenshot");
    expect(shotPickerAddLabel(2)).toBe("Add 2 screenshots");
    expect(SHOT_PICKER_TITLE).toBe("Add from your screenshots");
    expect(SHOT_PICKER_EMPTY).toBe(
      "You haven't shared any screenshots yet. Press the camera button under a game while you play, then post the shot to the game page.",
    );
    expect(SHOT_PICKER_ERROR).toBe("Couldn't load your screenshots.");
    expect(SHARE_AS_POST_LABEL).toBe("Share as a post");
    expect(SHOT_TILE_ADDING).toBe(`Adding${String.fromCodePoint(0x2026)}`);
    expect(SCREENSHOT_SHARE_HELP_QUESTION).toBe("Can I share a screenshot in a post?");
    expect(SCREENSHOT_SHARE_HELP_ANSWER).toBe(
      "Yes. Open one of your screenshots and choose Share as a post, or choose From screenshots in the post composer. Its caption becomes the image description, which you can change before posting. The post gets a copy: deleting the screenshot later doesn't change the post.",
    );
  });

  it("shotPickerItemLabel with and without a caption", () => {
    expect(shotPickerItemLabel({ caption: "", game: { title: "Kiln Clash" } })).toBe("Screenshot of Kiln Clash");
    expect(shotPickerItemLabel({ caption: "  ", game: { title: "Kiln Clash" } })).toBe("Screenshot of Kiln Clash");
    expect(shotPickerItemLabel({ caption: "Boss down", game: { title: "Kiln Clash" } })).toBe("Screenshot of Kiln Clash: Boss down");
  });

  it("isValidScreenshotPostImage", () => {
    const ok = { id: "p1", imageUrl: "/media/post-images/p1.png", thumbUrl: "/media/post-images/p1_t.jpg", width: 1, height: 1, expiresAt: "x", alt: "", gameId: null };
    expect(isValidScreenshotPostImage(ok)).toBe(true);
    expect(isValidScreenshotPostImage({ ...ok, gameId: "g1", alt: "Boss" })).toBe(true);
    expect(isValidScreenshotPostImage({ ...ok, gameId: 3 })).toBe(false);
    expect(isValidScreenshotPostImage({ ...ok, alt: undefined })).toBe(false);
    expect(isValidScreenshotPostImage({ ...ok, id: "" })).toBe(false);
    expect(isValidScreenshotPostImage({ ...ok, thumbUrl: null })).toBe(false);
    expect(isValidScreenshotPostImage(null)).toBe(false);
    expect(isValidScreenshotPostImage("x")).toBe(false);
  });

  it("isPickableScreenshot needs id, thumbUrl and game.title", () => {
    const ok = { id: "s1", thumbUrl: "/t.jpg", game: { id: "g1", title: "Kiln Clash" } };
    expect(isPickableScreenshot(ok)).toBe(true);
    expect(isPickableScreenshot({ ...ok, id: 1 })).toBe(false);
    expect(isPickableScreenshot({ ...ok, thumbUrl: null })).toBe(false);
    expect(isPickableScreenshot({ ...ok, game: null })).toBe(false);
    expect(isPickableScreenshot({ ...ok, game: { id: "g1" } })).toBe(false);
    expect(isPickableScreenshot(undefined)).toBe(false);
  });

  it("is exported from the package", () => {
    expect(ui.parseScreenshotParam).toBe(parseScreenshotParam);
    expect(ui.postShareScreenshotPath).toBe(postShareScreenshotPath);
    expect(typeof ui.ScreenshotPickerDialog).toBe("function");
  });
});
