// F047 section 0.14: the Moderation header links to Home picks; the route exists. Kept ASCII-only.
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AdminPage } from "../pages/AdminPage";
import { WebGameRoutes } from "../WebGameApp";
import { adminUser } from "./collectionFixtures";
import { currentLocation, makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("AdminPage F047", () => {
  it("the header has a Home picks link (ghost, small) to /admin/home-picks", async () => {
    const client = makeClient(adminUser);
    vi.spyOn(client, "listReports").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 25 });
    await renderWith(client, <AdminPage />, "/admin", adminUser);
    const link = screen.getByRole("link", { name: "Home picks" });
    expect(link.className).toBe("pf-btn pf-btn--ghost pf-btn--sm");
    expect(link.getAttribute("href")).toBe("/admin/home-picks");
    expect(link.closest(".pf-pagehead__actions")).not.toBeNull();
    expect(link.closest("header")!.className).toContain("pf-pagehead--row");
  });

  it("the link opens the Home picks page (route admin/home-picks)", async () => {
    const client = makeClient(adminUser);
    vi.spyOn(client, "listReports").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 25 });
    vi.spyOn(client, "adminHomePicks").mockResolvedValue({ items: [] });
    await renderWith(client, <WebGameRoutes />, "/admin", adminUser);
    await act(async () => {
      fireEvent.click(screen.getByRole("link", { name: "Home picks" }));
    });
    await act(async () => {});
    expect(currentLocation()).toBe("/admin/home-picks");
    expect(await screen.findByRole("heading", { level: 1, name: "Home picks" })).toBeTruthy();
  });
});
