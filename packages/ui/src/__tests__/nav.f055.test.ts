// F055 section 0.10: Saved posts in ACCOUNT_ITEMS and accountLinkCurrent. ASCII only.
import { describe, expect, it } from "vitest";
import { ACCOUNT_ITEMS, accountLinkCurrent } from "../nav";

describe("nav.ts F055", () => {
  it("Saved posts follows Play history", () => {
    const ids = ACCOUNT_ITEMS.map((i) => i.id);
    expect(ids.indexOf("saved")).toBe(ids.indexOf("history") + 1);
    expect(ACCOUNT_ITEMS.find((i) => i.id === "saved")).toEqual({ id: "saved", label: "Saved posts", to: "/me/saved" });
  });

  it("accountLinkCurrent for saved", () => {
    expect(accountLinkCurrent("saved", "/me/saved", "mia")).toBe(true);
    expect(accountLinkCurrent("saved", "/ME/Saved", "mia")).toBe(true);
    expect(accountLinkCurrent("saved", "/me", "mia")).toBe(false);
    expect(accountLinkCurrent("saved", "/me/history", "mia")).toBe(false);
    expect(accountLinkCurrent("history", "/me/saved", "mia")).toBe(false);
    expect(accountLinkCurrent("profile", "/me/saved", "mia")).toBe(false);
  });
});
