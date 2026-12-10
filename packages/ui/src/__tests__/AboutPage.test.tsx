import { act, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AboutPage } from "../pages/AboutPage";
import { WebGameProviders } from "../WebGameApp";
import { makeClient } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
});

async function setup(aboutExtra?: ReactNode) {
  render(
    <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser", platform: { aboutExtra } }} client={makeClient(null)}>
      <MemoryRouter initialEntries={["/about"]}>
        <AboutPage />
      </MemoryRouter>
    </WebGameProviders>,
  );
  await act(async () => {});
}

describe("AboutPage (F037)", () => {
  it("h1, eyebrow, description and the four sections in order", async () => {
    await setup();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Pixelforge Arcade");
    expect(document.querySelector(".pf-pagehead .pf-eyebrow")!.textContent).toBe("About");
    expect(document.querySelector(".pf-pagehead .pf-muted")!.textContent).toMatch(/^A place to play, make and share small browser games\./);
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => [h.textContent, h.id])).toEqual([
      ["Play", "about-play"],
      ["Make", "about-make"],
      ["Share", "about-share"],
      ["Safety", "about-safety"],
    ]);
    for (const id of ["play", "make", "share", "safety"]) {
      const section = document.querySelector(`section[aria-labelledby="about-${id}"]`)!;
      expect(section.classList.contains("pf-panel")).toBe(true);
    }
    expect(document.querySelector(".pf-container.pf-page.pf-narrow.pf-about")).not.toBeNull();
  });

  it("every link target", async () => {
    await setup();
    const link = (name: string) => screen.getByRole("link", { name });
    expect(link("Browse games").getAttribute("href")).toBe("/browse");
    expect(link("Browse games").className).toBe("pf-btn pf-btn--primary");
    expect(link("Open the Studio").getAttribute("href")).toBe("/studio");
    expect(link("Read the creator docs").getAttribute("href")).toBe("/docs");
    expect(link("Explore creators").getAttribute("href")).toBe("/creators");
    expect(link("How reporting works").getAttribute("href")).toBe("/help?topic=reporting");
    expect(link("Help page").getAttribute("href")).toBe("/help");
    expect(link("Help page").closest("p")!.textContent).toBe("Questions? Visit the Help page.");
  });

  it("no This app section without aboutExtra", async () => {
    await setup();
    expect(screen.queryByRole("heading", { name: "This app" })).toBeNull();
    expect(document.getElementById("about-app")).toBeNull();
  });

  it("aboutExtra renders in a fifth section", async () => {
    await setup(<p>v9</p>);
    const h = screen.getByRole("heading", { level: 2, name: "This app" });
    expect(h.id).toBe("about-app");
    const section = h.closest("section")!;
    expect(section.getAttribute("aria-labelledby")).toBe("about-app");
    expect(within(section).getByText("v9")).toBeTruthy();
    expect(screen.getAllByRole("heading", { level: 2 }).map((x) => x.textContent)).toEqual(["Play", "Make", "Share", "Safety", "This app"]);
  });

  it("document title", async () => {
    await setup();
    expect(document.title).toBe("About · Pixelforge Arcade");
  });
});
