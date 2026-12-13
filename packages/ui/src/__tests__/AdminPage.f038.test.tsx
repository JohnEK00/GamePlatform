// F038 section 0.15: the first image on admin post report rows. Kept ASCII-only.
import { act, render, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import type { Report } from "../api/types";
import { AdminPage } from "../pages/AdminPage";
import { WebGameProviders } from "../WebGameApp";
import { adminUser, sam } from "./collectionFixtures";

const report = (over: Partial<Report> = {}): Report => ({
  id: "rep1",
  targetType: "post",
  targetId: "p1",
  targetPreview: "Image post",
  targetGameId: null,
  targetPostId: null,
  reason: "offensive",
  details: "",
  reporter: sam,
  status: "open",
  resolution: null,
  createdAt: "2026-11-15T10:00:00Z",
  resolvedAt: null,
  targetImageUrl: "/media/post-images/i1_t.jpg",
  targetImageFullUrl: "/media/post-images/i1.png",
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

describe("AdminPage post reports with images (F038 section 0.15)", () => {
  it("a post report with targetImageUrl shows the thumbnail link before the quote", async () => {
    await setup([report()]);
    const row = document.querySelector<HTMLElement>(".pf-report-row")!;
    const link = row.querySelector<HTMLAnchorElement>("a.pf-report-row__thumb")!;
    expect(link.getAttribute("href")).toBe("http://api.test/media/post-images/i1.png");
    expect(link.getAttribute("target")).toBe("_blank");
    const img = link.querySelector("img")!;
    expect(img.getAttribute("src")).toBe("http://api.test/media/post-images/i1_t.jpg");
    expect(img.getAttribute("alt")).toBe("Reported post image");
    expect(img.getAttribute("width")).toBe("120");
    const quote = row.querySelector("blockquote.pf-report-row__quote")!;
    expect(quote.textContent).toBe("Image post");
    expect(link.compareDocumentPosition(quote) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(row).getByRole("link", { name: `View post ${String.fromCodePoint(0x2192)}` }).getAttribute("href")).toBe("/p/p1");
  });

  it("a post report without an image is unchanged", async () => {
    await setup([report({ targetPreview: "Rude words", targetImageUrl: null, targetImageFullUrl: null })]);
    const row = document.querySelector<HTMLElement>(".pf-report-row")!;
    expect(row.querySelector(".pf-report-row__thumb")).toBeNull();
    expect(row.querySelector(".pf-report-row__shot")).toBeNull();
    expect(row.querySelector("blockquote.pf-report-row__quote")!.textContent).toBe("Rude words");
  });
});
