// F042 section 0.12: the blocked-profile notice and the View profile gate. ASCII only.
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { leoUser, miaUser } from "./postFixtures";
import { Go, profileOf, renderProfile } from "./blockRender";
import { samRef, samUser } from "./blockFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const tabs = () => screen.queryByRole("navigation", { name: "Profile sections" });

describe("ProfilePage F042", () => {
  it("a blocked profile shows the notice and no section tabs; View profile shows them, uncollapsed", async () => {
    await renderProfile("/u/sam/posts", { me: miaUser, ids: [samRef.id], profiles: { sam: profileOf(samUser, { blocked: true }) } });
    const notice = document.querySelector<HTMLElement>("section.pf-blocked-notice")!;
    const h2 = screen.getByRole("heading", { level: 2, name: "You blocked @sam" });
    expect(notice.getAttribute("aria-labelledby")).toBe(h2.id);
    expect(h2.getAttribute("tabindex")).toBe("-1");
    expect(notice.querySelector("p")!.textContent).toBe("Their posts, replies and comments are hidden from you. Viewing their profile won't unblock them.");
    // Between the header and the sections.
    expect(notice.previousElementSibling!.classList.contains("pf-profile")).toBe(true);
    expect(tabs()).toBeNull();
    expect(document.querySelector("article.pf-post")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "View profile" }));
    });
    await act(async () => {});
    expect(tabs()).not.toBeNull();
    expect(screen.queryByRole("button", { name: "View profile" })).toBeNull();
    // Inside BlockRevealProvider: Sam's posts aren't collapsed.
    expect(document.querySelectorAll("article.pf-post").length).toBeGreaterThan(0);
    expect(document.querySelector(".pf-blocked-item")).toBeNull();
    expect(document.activeElement?.closest("nav")).toBe(tabs());
  });

  it("navigating to another profile and back resets the choice", async () => {
    const profiles = { sam: profileOf(samUser, { blocked: true }), leo: profileOf(leoUser, { blocked: false }) };
    await renderProfile("/u/sam", {
      me: miaUser,
      ids: [samRef.id],
      profiles,
      extra: (
        <>
          <Go to="/u/leo" />
          <Go to="/u/sam" />
        </>
      ),
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "View profile" }));
    });
    expect(tabs()).not.toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "go /u/leo" }));
    });
    await act(async () => {});
    expect(screen.queryByRole("heading", { name: /You blocked/ })).toBeNull();
    expect(tabs()).not.toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "go /u/sam" }));
    });
    await act(async () => {});
    expect(screen.getByRole("heading", { name: "You blocked @sam" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "View profile" })).toBeTruthy();
    expect(tabs()).toBeNull();
  });

  it("not blocked, yourself and signed out: no notice", async () => {
    const r = await renderProfile("/u/sam", { me: miaUser, profiles: { sam: profileOf(samUser, { blocked: false }) } });
    expect(document.querySelector(".pf-blocked-notice")).toBeNull();
    expect(tabs()).not.toBeNull();
    r.unmount();
    localStorage.clear();
    // `blocked` is only ever the viewer's own block; signed out it is ignored even if sent.
    await renderProfile("/u/sam", { me: null, profiles: { sam: profileOf(samUser, { blocked: true }) } });
    expect(document.querySelector(".pf-blocked-notice")).toBeNull();
    expect(tabs()).not.toBeNull();
  });

  it("after Unblock the sections come back", async () => {
    await renderProfile("/u/sam", { me: miaUser, ids: [samRef.id], profiles: { sam: profileOf(samUser, { blocked: true }) } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Unblock @sam" }));
    });
    expect(document.querySelector(".pf-blocked-notice")).toBeNull();
    expect(tabs()).not.toBeNull();
  });
});
