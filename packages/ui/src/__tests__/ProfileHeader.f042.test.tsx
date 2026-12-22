// F042 section 0.12: the profile Block / Unblock controls. ASCII only.
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import { miaUser } from "./postFixtures";
import { profileOf, renderProfile } from "./blockRender";
import { samRef, samUser } from "./blockFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

/** The profile Report button text (U+2691 flag). */
const REPORT = `${String.fromCodePoint(0x2691)} Report`;

/** The actions row, as the accessible names (else the text) of its direct controls. */
const actions = () =>
  Array.from(document.querySelectorAll<HTMLElement>(".pf-profile__actions > button, .pf-profile__actions > a, .pf-profile__actions > * > button")).map(
    (el) => el.getAttribute("aria-label") ?? el.textContent!.trim(),
  );

describe("ProfileHeader F042", () => {
  it("not blocked: Follow, Copy link, Block (ghost small), then Report (UI-POLISH-2 section 7)", async () => {
    await renderProfile("/u/sam", { me: miaUser, profiles: { sam: profileOf(samUser, { blocked: false }) } });
    const names = actions();
    expect(names[0]).toBe("Follow Sam");
    expect(names.slice(-2)).toEqual(["Block @sam", REPORT]);
    // UI-POLISH-1 section 9.4: the flag is aria-hidden, so the accessible name is just "Report".
    expect(screen.getByRole("button", { name: "Report" }).textContent).toBe(REPORT);
    const b =screen.getByRole("button", { name: "Block @sam" });
    expect(b.textContent).toBe("Block");
    expect(b.className).toContain("pf-btn--ghost");
    expect(b.className).toContain("pf-btn--sm");
  });

  it("blocked: Unblock first, no Follow and no Block", async () => {
    await renderProfile("/u/sam", { me: miaUser, profiles: { sam: profileOf(samUser, { blocked: true }) } });
    const names = actions();
    expect(names[0]).toBe("Unblock @sam");
    expect(names[names.length - 1]).toBe(REPORT);
    expect(screen.queryByRole("button", { name: /^Follow/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Block @sam" })).toBeNull();
    expect(screen.getByRole("button", { name: "Unblock @sam" }).textContent).toBe("Unblock");
  });

  it("the ids list alone doesn't override a fresh profile.blocked false", async () => {
    await renderProfile("/u/sam", { me: miaUser, ids: [samRef.id], profiles: { sam: profileOf(samUser, { blocked: false }) } });
    expect(screen.getByRole("button", { name: "Block @sam" })).toBeTruthy();
  });

  it("hidden for yourself, signed out and when unsupported", async () => {
    const r1 = await renderProfile("/u/mia", { me: miaUser, profiles: { mia: profileOf(miaUser, { blocked: false }) } });
    expect(screen.queryByRole("button", { name: /^Block @/ })).toBeNull();
    r1.unmount();
    localStorage.clear();
    const r2 = await renderProfile("/u/sam", { me: null, profiles: { sam: profileOf(samUser, { blocked: false }) } });
    expect(screen.getByRole("button", { name: "Follow Sam" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Block @sam" })).toBeNull();
    r2.unmount();
    await renderProfile("/u/sam", {
      me: miaUser,
      ids: async () => Promise.reject(new ApiError("not_found", "Not found", 404)),
      profiles: { sam: profileOf(samUser) },
    });
    expect(screen.getByRole("button", { name: "Follow Sam" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Block @sam" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "You blocked @sam" })).toBeNull();
  });

  it("Unblock: no confirmation, the toast, the normal view, focus on Block", async () => {
    const { unblock } = await renderProfile("/u/sam", { me: miaUser, profiles: { sam: profileOf(samUser, { blocked: true }) } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Unblock @sam" }));
    });
    expect(unblock).toHaveBeenCalledWith("sam");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText("Unblocked @sam.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Follow Sam" })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Block @sam" }));
    expect(screen.queryByRole("heading", { name: "You blocked @sam" })).toBeNull();
  });

  it("Unblock error toasts Couldn't unblock with the message and keeps the blocked view", async () => {
    const { unblock } = await renderProfile("/u/sam", { me: miaUser, profiles: { sam: profileOf(samUser, { blocked: true }) } });
    unblock.mockRejectedValueOnce(new ApiError("internal", "Boom", 500));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Unblock @sam" }));
    });
    expect(await screen.findByText("Couldn't unblock")).toBeTruthy();
    expect(screen.getByText("Boom")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Unblock @sam" })).toBeTruthy();
  });
});
