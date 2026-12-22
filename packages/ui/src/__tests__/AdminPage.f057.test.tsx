// F057 section 0.19: comment report rows quote targetText and note later edits. ASCII only.
import { act, render, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import type { Report } from "../api/types";
import { AdminPage } from "../pages/AdminPage";
import { WebGameProviders } from "../WebGameApp";
import { adminUser, sam } from "./collectionFixtures";

const NOTE = "Edited after it was reported. The quote is the reported text; View in context shows the current one.";

const report = (over: Partial<Report> = {}): Report => ({
  id: "rep1",
  targetType: "comment",
  targetId: "c1",
  targetPreview: "Short preview",
  targetGameId: "g1",
  targetPostId: null,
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
const note = (row: HTMLElement) => row.querySelector<HTMLElement>(".pf-report-row__edited");

describe("AdminPage F057: comment reports", () => {
  it("quotes targetText (longer than the preview), else falls back to targetPreview", async () => {
    const whole = "x".repeat(300);
    await setup([report({ targetText: whole, targetPreview: "x".repeat(140) }), report({ id: "rep2", targetText: null }), report({ id: "rep3", targetText: "" })]);
    const [a, b, c] = rows();
    expect(quote(a)).toBe(whole);
    expect(quote(b)).toBe("Short preview");
    expect(quote(c)).toBe("Short preview");
  });

  it("the note with View in context only when targetEditedAt is later than createdAt, right after the quote", async () => {
    await setup([
      report({ id: "a", targetText: "Old", targetEditedAt: "2026-12-18T11:00:00.000Z" }),
      report({ id: "b", targetEditedAt: "2026-12-18T09:00:00.000Z" }),
      report({ id: "c", targetEditedAt: null }),
    ]);
    const [a, b, c] = rows();
    const n = note(a)!;
    expect(n.textContent).toBe(NOTE);
    expect(n.className).toBe("pf-report-row__edited pf-small pf-muted");
    expect(a.querySelector("blockquote")!.nextElementSibling).toBe(n);
    expect(note(b)).toBeNull();
    expect(note(c)).toBeNull();
    // The permalink is still there.
    expect(a.querySelector('a[href="/games/g1?comment=c1"]')).not.toBeNull();
  });
});
