// F053 section 0.9: admin report rows quote the reported text and note later edits. ASCII only.
import { act, render, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import type { Report } from "../api/types";
import { AdminPage } from "../pages/AdminPage";
import { WebGameProviders } from "../WebGameApp";
import { adminUser, sam } from "./collectionFixtures";

const POST_NOTE = "Edited after it was reported. The quote is the reported text; View post shows the current one.";
const REPLY_NOTE = "Edited after it was reported. The quote is the reported text; View in context shows the current one.";

const report = (over: Partial<Report> = {}): Report => ({
  id: "rep1",
  targetType: "post",
  targetId: "p1",
  targetPreview: "Short preview",
  targetGameId: null,
  targetPostId: "p1",
  reason: "offensive",
  details: "",
  reporter: sam,
  status: "open",
  resolution: null,
  createdAt: "2026-12-18T10:00:00.000Z",
  resolvedAt: null,
  targetImageUrl: null,
  targetImageFullUrl: null,
  targetText: null,
  targetEditedAt: null,
  ...over,
});

async function setup(reports: Report[]) {
  localStorage.setItem("webgame.token", "tok");
  const fetchMock = async () => new Response(JSON.stringify({ error: { code: "not_found", message: "nope" } }), { status: 404 });
  const client = new ApiClient({ baseUrl: "http://api.test", fetch: fetchMock as unknown as typeof fetch });
  vi.spyOn(client, "me").mockResolvedValue(adminUser);
  vi.spyOn(client, "listMyFavorites").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 100 });
  vi.spyOn(client, "unreadNotificationCount").mockResolvedValue({ unread: 0, latestAt: null, pollAfterSecs: 60 });
  vi.spyOn(client, "listReports").mockResolvedValue({ items: reports, total: reports.length, page: 1, perPage: 25 });
  render(
    <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={client}>
      <MemoryRouter initialEntries={["/admin"]}>
        <AdminPage />
      </MemoryRouter>
    </WebGameProviders>,
  );
  await waitFor(() => expect(client.listReports).toHaveBeenCalled());
  await act(async () => {});
}

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const rows = () => Array.from(document.querySelectorAll<HTMLElement>(".pf-report-row"));
const quote = (row: HTMLElement) => row.querySelector("blockquote.pf-report-row__quote")!.textContent;
const note = (row: HTMLElement) => row.querySelector(".pf-report-row__edited");

describe("AdminPage F053: reported text", () => {
  it("a post report quotes targetText (longer than the preview); null falls back to targetPreview", async () => {
    const long = "x".repeat(300);
    await setup([
      report({ id: "a", targetText: long, targetPreview: "x".repeat(140) }),
      report({ id: "b", targetId: "p2", targetText: null, targetPreview: "Only the preview" }),
      report({ id: "c", targetId: "p3", targetText: "", targetPreview: "Image post" }),
    ]);
    const [a, b, c] = rows();
    expect(quote(a)).toBe(long);
    expect(quote(b)).toBe("Only the preview");
    expect(quote(c)).toBe("Image post");
  });

  it("a reply report quotes targetText too", async () => {
    await setup([report({ targetType: "postReply", targetId: "r1", targetText: "The whole reply text", targetPreview: "The whole" })]);
    expect(quote(rows()[0])).toBe("The whole reply text");
  });

  // F057 section 0.19: comment rows now quote targetText too (AdminPage.f057.test.tsx); screenshots still don't.
  it("other types ignore targetText", async () => {
    await setup([report({ targetType: "screenshot", targetId: "s1", targetGameId: "g1", targetText: "should not show", targetPreview: "Screenshot caption" })]);
    expect(quote(rows()[0])).toBe("Screenshot caption");
  });
});

describe("AdminPage F053: edited after it was reported", () => {
  it("posts and replies get the note only when targetEditedAt is later than createdAt", async () => {
    await setup([
      report({ id: "a", targetEditedAt: "2026-12-18T11:00:00.000Z" }),
      report({ id: "b", targetId: "p2", targetEditedAt: "2026-12-18T09:00:00.000Z" }),
      report({ id: "c", targetId: "p3", targetEditedAt: null }),
      report({ id: "d", targetType: "postReply", targetId: "r1", targetEditedAt: "2026-12-18T12:00:00.000Z" }),
      report({ id: "e", targetType: "postReply", targetId: "r2", targetEditedAt: "2026-12-18T10:00:00.000Z" }),
    ]);
    const [a, b, c, d, e] = rows();
    const na = note(a)!;
    expect(na.tagName).toBe("P");
    expect(na.className).toBe("pf-report-row__edited pf-small pf-muted");
    expect(na.textContent).toBe(POST_NOTE);
    // Right after the quote.
    expect(a.querySelector("blockquote")!.nextElementSibling).toBe(na);
    expect(note(b)).toBeNull();
    expect(note(c)).toBeNull();
    expect(note(d)!.textContent).toBe(REPLY_NOTE);
    expect(note(e)).toBeNull();
  });

  it("a post report with an image gets the note too", async () => {
    await setup([
      report({ targetImageUrl: "/media/post-images/i1_t.jpg", targetImageFullUrl: "/media/post-images/i1.png", targetEditedAt: "2026-12-18T11:00:00.000Z" }),
    ]);
    expect(note(rows()[0])!.textContent).toBe(POST_NOTE);
  });

  it("other types never show it, and older servers (fields missing) don't either", async () => {
    const old = report({ id: "old" });
    delete (old as Partial<Report>).targetText;
    delete (old as Partial<Report>).targetEditedAt;
    await setup([report({ id: "g", targetType: "game", targetId: "g1", targetGameId: "g1", targetEditedAt: "2026-12-18T11:00:00.000Z" }), old]);
    expect(document.querySelector(".pf-report-row__edited")).toBeNull();
    expect(quote(rows()[1])).toBe("Short preview");
  });
});
