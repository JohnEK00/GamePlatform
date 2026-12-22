// F056 section 0.5: the item actions menu's texts. Kept ASCII-only.
import { describe, expect, it } from "vitest";
import {
  COPY_LINK_TEXT,
  itemMenuLabel,
  LINK_COPIED_TOAST,
  MORE_ACTIONS_GLYPH,
  moreActionsLabel,
  reportItemLabel,
  reportItemText,
} from "../itemMenu";
import * as ui from "../index";

describe("itemMenu.ts (F056 section 0.5)", () => {
  it("label builders, verbatim", () => {
    expect(moreActionsLabel("reply", "Kai")).toBe("More actions for reply by Kai");
    expect(moreActionsLabel("post", "Mia")).toBe("More actions for post by Mia");
    expect(itemMenuLabel("comment", "Sam")).toBe("Actions for comment by Sam");
    expect(reportItemText("post")).toBe("Report post");
    expect(reportItemText("reply")).toBe("Report reply");
    expect(reportItemText("comment")).toBe("Report comment");
    expect(reportItemLabel("reply", "Kai")).toBe("Report reply by Kai");
  });

  it("the glyph is U+22EF and the copy texts", () => {
    expect(MORE_ACTIONS_GLYPH).toBe("\u22ef");
    expect(COPY_LINK_TEXT).toBe("Copy link");
    expect(LINK_COPIED_TOAST).toBe("Link copied");
  });

  it("index exports the F056 modules (the desktop tests gate on `ItemMenu`)", () => {
    expect("ItemMenu" in ui).toBe(true);
    for (const name of [
      "useMenuButton",
      "useCopyLink",
      "useBlockItemAction",
      "useReportPrompt",
      "MORE_ACTIONS_GLYPH",
      "moreActionsLabel",
      "itemMenuLabel",
      "reportItemText",
      "reportItemLabel",
      "COPY_LINK_TEXT",
      "LINK_COPIED_TOAST",
    ])
      expect(name in ui).toBe(true);
  });
});
