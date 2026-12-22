// UI-POLISH-2 section 4 (M4, L1): the Report dialog's field-level Details error and its author heading. Kept ASCII-only.
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReportTargetType } from "../api/types";
import { REPORT_DETAILS_REQUIRED, ReportDialog } from "../components/Report";
import { leoUser } from "./postFixtures";
import { makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

async function open(props: { targetType?: ReportTargetType; targetLabel?: string; targetAuthor?: string } = {}) {
  const client = makeClient(leoUser);
  const create = vi.spyOn(client, "createReport");
  await renderWith(client, <ReportDialog open targetType={props.targetType ?? "post"} targetId="t1" targetLabel={props.targetLabel} targetAuthor={props.targetAuthor} onClose={() => {}} />, "/", leoUser);
  const dialog = screen.getByRole("dialog");
  const details = within(dialog).getByRole("textbox", { name: /Details/ }) as HTMLTextAreaElement;
  return { dialog, details, create };
}

const describedIds = (el: Element) => (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);

describe("Report dialog Details error (UI-POLISH-2 section 4.1)", () => {
  it("Other without details: focus moves to Details, which is invalid and described by the error; nothing is sent", async () => {
    const { dialog, details, create } = await open();
    fireEvent.click(within(dialog).getByRole("radio", { name: /Other/ }));
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Send report" })));
    expect(document.activeElement).toBe(details);
    expect(details.getAttribute("aria-invalid")).toBe("true");
    const texts = describedIds(details).map((id) => document.getElementById(id)!.textContent);
    expect(texts).toContain(REPORT_DETAILS_REQUIRED);
    expect(REPORT_DETAILS_REQUIRED).toBe("Describe the problem in Details.");
    expect(create).not.toHaveBeenCalled();
    // The form-level alert is for server errors only.
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it("typing clears the error", async () => {
    const { dialog, details } = await open();
    fireEvent.click(within(dialog).getByRole("radio", { name: /Other/ }));
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Send report" })));
    expect(details.getAttribute("aria-invalid")).toBe("true");
    fireEvent.change(details, { target: { value: "x" } });
    expect(details.hasAttribute("aria-invalid")).toBe(false);
    expect(within(dialog).queryByText(REPORT_DETAILS_REQUIRED)).toBeNull();
  });

  it("choosing another reason clears the error too", async () => {
    const { dialog, details } = await open();
    fireEvent.click(within(dialog).getByRole("radio", { name: /Other/ }));
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Send report" })));
    fireEvent.click(within(dialog).getByRole("radio", { name: /Spam/ }));
    expect(details.hasAttribute("aria-invalid")).toBe(false);
    expect(within(dialog).queryByText(REPORT_DETAILS_REQUIRED)).toBeNull();
  });

  it("the counter is always in the textarea's description", async () => {
    const { dialog, details } = await open();
    const counter = () => describedIds(details).map((id) => document.getElementById(id)!.textContent);
    expect(counter()).toEqual(["0/1000"]);
    fireEvent.click(within(dialog).getByRole("radio", { name: /Other/ }));
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Send report" })));
    expect(counter()).toEqual(["0/1000", REPORT_DETAILS_REQUIRED]);
  });
});

describe("Report dialog heading (UI-POLISH-2 section 4.2)", () => {
  it("names the author: Report post by Mia", async () => {
    await open({ targetType: "post", targetAuthor: "Mia" });
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Report post by Mia");
    expect(screen.getByRole("dialog", { name: "Report post by Mia" })).toBeTruthy();
  });

  it("keeps the label form: Report game: Space Dodge", async () => {
    await open({ targetType: "game", targetLabel: "Space Dodge" });
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Report game: Space Dodge");
  });
});
