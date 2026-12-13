import { describe, expect, it } from "vitest";
import {
  isEditableElement,
  pageAnnouncement,
  PROFILE_SECTIONS,
  profileShellUser,
  ROUTE_ANNOUNCE_DELAY_MS,
  ROUTE_FOCUS_WAIT_MS,
  routeChangeKind,
  routeOutletKey,
} from "../routeFocus";

const DOT = String.fromCharCode(0xb7);

describe("routeFocus (F048)", () => {
  it("constants", () => {
    expect(ROUTE_FOCUS_WAIT_MS).toBe(5000);
    expect(ROUTE_ANNOUNCE_DELAY_MS).toBe(100);
    expect([...PROFILE_SECTIONS]).toEqual(["posts", "games", "screenshots", "collections"]);
  });

  it("profileShellUser", () => {
    expect(profileShellUser("/u/mia")).toBe("mia");
    expect(profileShellUser("/u/Mia/posts/")).toBe("mia");
    expect(profileShellUser("/u/mia/collections")).toBe("mia");
    expect(profileShellUser("/u/mia/")).toBe("mia");
    expect(profileShellUser("/u/MIA/Games")).toBe("mia");
    expect(profileShellUser("/u/mia/screenshots")).toBe("mia");
    expect(profileShellUser("/u/mia/followers")).toBeNull();
    expect(profileShellUser("/u/mia/following")).toBeNull();
    expect(profileShellUser("/u/mia/posts/x")).toBeNull();
    expect(profileShellUser("/u/")).toBeNull();
    expect(profileShellUser("/me")).toBeNull();
    expect(profileShellUser("/users/mia")).toBeNull();
  });

  it("routeChangeKind", () => {
    expect(routeChangeKind("/browse", "/browse")).toBe("none");
    expect(routeChangeKind("/u/mia", "/u/MIA/games")).toBe("section");
    expect(routeChangeKind("/u/mia/posts", "/u/mia")).toBe("section");
    expect(routeChangeKind("/u/Mia", "/u/mia")).toBe("section");
    expect(routeChangeKind("/u/mia", "/u/tom")).toBe("page");
    expect(routeChangeKind("/u/mia", "/u/mia/followers")).toBe("page");
    expect(routeChangeKind("/browse", "/tags/x")).toBe("page");
    expect(routeChangeKind("/games/a", "/games/b")).toBe("page");
  });

  it("routeOutletKey", () => {
    const k = routeOutletKey("/u/mia");
    expect(k).toBe("/u/mia");
    for (const p of ["/u/Mia", "/u/mia/posts", "/u/MIA/collections/", "/u/mia/games", "/u/mia/screenshots"]) expect(routeOutletKey(p)).toBe(k);
    expect(routeOutletKey("/u/mia/followers")).toBe("/u/mia/followers");
    expect(routeOutletKey("/u/tom")).not.toBe(k);
    expect(routeOutletKey("/games/a")).toBe("/games/a");
    expect(routeOutletKey("/games/b")).not.toBe(routeOutletKey("/games/a"));
  });

  it("pageAnnouncement", () => {
    expect(pageAnnouncement(`Space Dodge ${DOT} Pixelforge Arcade`)).toBe("Space Dodge");
    expect(pageAnnouncement("Pixelforge Arcade")).toBe("Pixelforge Arcade");
    expect(pageAnnouncement("")).toBe("Pixelforge Arcade");
    expect(pageAnnouncement(`Posts ${DOT} Mia ${DOT} Pixelforge Arcade`)).toBe(`Posts ${DOT} Mia`);
    expect(pageAnnouncement(`Log in ${DOT} Pixelforge Arcade`)).toBe("Log in");
    expect(pageAnnouncement("Something else")).toBe("Something else");
  });

  it("isEditableElement", () => {
    const el = (html: string) => {
      const d = document.createElement("div");
      d.innerHTML = html;
      return d.firstElementChild;
    };
    expect(isEditableElement(el("<input>"))).toBe(true);
    expect(isEditableElement(el('<input type="search">'))).toBe(true);
    expect(isEditableElement(el('<input type="hidden">'))).toBe(false);
    expect(isEditableElement(el("<textarea></textarea>"))).toBe(true);
    expect(isEditableElement(el("<select></select>"))).toBe(true);
    expect(isEditableElement(el('<div contenteditable="true"></div>'))).toBe(true);
    expect(isEditableElement(el('<div contenteditable="false"></div>'))).toBe(false);
    expect(isEditableElement(el("<button>x</button>"))).toBe(false);
    expect(isEditableElement(el("<a href='/x'>x</a>"))).toBe(false);
    expect(isEditableElement(null)).toBe(false);
  });
});
