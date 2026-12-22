// UI-POLISH-2 sections 3 and 4.2 (M3, L1): comment Delete and Report names, and the Report heading. Kept ASCII-only.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import type { Comment, User } from "../api/types";
import { CommentItem, type CommentItemProps } from "../components/CommentItem";
import { WebGameProviders } from "../WebGameApp";
import { menuItem } from "./itemMenuHelpers";

const me: User = { id: "u1", username: "bob", displayName: "Bob", avatarUrl: null, bio: "", createdAt: "2026-01-01T00:00:00Z", role: "user" };
const sam = { id: "u2", username: "sam", displayName: "Sam", avatarUrl: null };

function cm(over: Partial<Comment> = {}): Comment {
  return {
    id: "c1",
    gameId: "g1",
    author: sam,
    body: "Hello",
    createdAt: "2026-11-15T10:00:00Z",
    parentId: null,
    replyTo: null,
    isCreator: false,
    hearts: 0,
    myHeart: false,
    creatorHeart: false,
    canDelete: true,
    ...over,
  };
}

async function renderItem(props: Partial<CommentItemProps> = {}) {
  localStorage.setItem("webgame.token", "tok");
  const client = new ApiClient({ baseUrl: "http://api.test" });
  vi.spyOn(client, "me").mockResolvedValue(me);
  const utils = render(
    <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={client}>
      <MemoryRouter>
        <CommentItem comment={cm()} viewerId="u1" threadId="c1" onDelete={() => {}} {...props} />
      </MemoryRouter>
    </WebGameProviders>,
  );
  await waitFor(() => expect(client.me).toHaveBeenCalled());
  await act(async () => {});
  return utils;
}

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("CommentItem action names (UI-POLISH-2 section 3)", () => {
  it("someone else's comment with canDelete: Delete and Report name the author and keep the visible word", async () => {
    await renderItem();
    const del = screen.getByRole("button", { name: "Delete comment by Sam" });
    expect(del.textContent).toBe("Delete");
    expect(del.hasAttribute("aria-busy")).toBe(false);
    // F056: Report is a More actions item; its visible text names the kind and starts the name.
    const rep = menuItem("More actions for comment by Sam", "Report comment by Sam");
    expect(rep.textContent).toBe("Report comment");
  });

  it("deleting: the name reads Deleting and the button is busy", async () => {
    await renderItem({ deleting: true });
    const del = screen.getByRole("button", { name: "Deleting comment by Sam" });
    expect(del.getAttribute("aria-busy")).toBe("true");
  });

  it("Report opens a dialog headed 'Report comment by Sam'", async () => {
    await renderItem();
    const item = menuItem("More actions for comment by Sam", "Report comment by Sam");
    await act(async () => fireEvent.click(item));
    const dialog = screen.getByRole("dialog", { name: "Report comment by Sam" });
    expect(within(dialog).getByRole("heading", { level: 2 }).textContent).toBe("Report comment by Sam");
  });
});
