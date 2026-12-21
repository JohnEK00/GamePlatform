// UI-POLISH-1 section 10: Upload form errors are tied to their fields and focus the first invalid one. Kept ASCII-only.
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UploadPage } from "../pages/UploadPage";
import { viewer } from "./creatorFixtures";
import { makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

async function setup() {
  const client = makeClient(viewer);
  const create = vi.spyOn(client, "createGame");
  await renderWith(client, <UploadPage />, "/upload", viewer);
  return { create };
}

const submit = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /Upload game/ }));
  });
};

describe("UploadPage UI-POLISH-1", () => {
  it("an empty title: focus goes to Title, which is invalid and described by its error", async () => {
    const { create } = await setup();
    await submit();
    expect(create).not.toHaveBeenCalled();
    const title = document.getElementById("pf-game-title") as HTMLInputElement;
    expect(document.activeElement).toBe(title);
    expect(title.getAttribute("aria-invalid")).toBe("true");
    expect(title.getAttribute("aria-describedby")).toBe("pf-game-title-error");
    expect(document.getElementById("pf-game-title-error")!.textContent).toBe("Title is required.");
  });

  it("a valid title and a 25-character tag: focus goes to Tags, described by its hint and error", async () => {
    await setup();
    fireEvent.change(document.getElementById("pf-game-title")!, { target: { value: "Space Dodge" } });
    const tags = document.getElementById("pf-game-tags") as HTMLInputElement;
    expect(tags.getAttribute("aria-describedby")).toBe("pf-game-tags-hint");
    fireEvent.change(tags, { target: { value: "a".repeat(25) } });
    await submit();
    expect(document.activeElement).toBe(tags);
    expect(tags.getAttribute("aria-invalid")).toBe("true");
    expect(tags.getAttribute("aria-describedby")).toBe("pf-game-tags-hint pf-game-tags-error");
    expect(document.getElementById("pf-game-tags-error")!.textContent).toBeTruthy();
    const title = document.getElementById("pf-game-title")!;
    expect(title.getAttribute("aria-describedby")).toBeNull();
    expect(title.getAttribute("aria-invalid")).toBeNull();
  });
});
