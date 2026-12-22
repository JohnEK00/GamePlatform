// F053 section 0.14: the permalink keeps notificationsMuted after an edit (the PATCH response has none). ASCII only.
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebGameRoutes } from "../WebGameApp";
import { miaUser } from "./postFixtures";
import { renderWith } from "./postRender";
import { socialPost } from "./postReplyFixtures";
import { blockClient } from "./blockFixtures";
import { chooseMenuItem, menuItem } from "./itemMenuHelpers";

const MORE = "More actions for post by Mia";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("PostPage F053", () => {
  it("Mute post keeps its state after saving an edit; the card shows the new text, Edited and focus on More actions", async () => {
    const { client } = blockClient(miaUser);
    const p = socialPost("p1", { body: "Helo world", canDelete: true, canEdit: true, editedAt: null, notificationsMuted: true });
    vi.spyOn(client, "getPost").mockResolvedValue(p);
    vi.spyOn(client, "listPostReplies").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 200 });
    const { notificationsMuted: _omit, ...rest } = p;
    void _omit;
    const edit = vi.spyOn(client, "editPost").mockImplementation(async (_id, req) => ({ ...rest, body: req.body, editedAt: "2026-12-18T15:04:00.000Z" }));
    await renderWith(client, <WebGameRoutes />, "/p/p1", miaUser);
    // F056: Edit is in the post's More actions menu.
    await screen.findByRole("button", { name: MORE });
    chooseMenuItem(MORE, "Edit your post");
    fireEvent.change(screen.getByRole("textbox", { name: "Post text" }), { target: { value: "Hello world" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    expect(edit).toHaveBeenCalledWith("p1", { body: "Hello world", baseEditedAt: null });
    expect(await screen.findByText("Post updated")).toBeTruthy();
    expect(document.querySelector("article.pf-post .pf-post__body")!.textContent).toBe("Hello world");
    expect(document.querySelector("article.pf-post .pf-post__edited")).not.toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: MORE }));
    expect(menuItem(MORE, "Unmute post by Mia").textContent).toBe("Unmute post");
  });
});
