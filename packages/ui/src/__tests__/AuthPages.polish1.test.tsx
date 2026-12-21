// UI-POLISH-1 section 10.3: Register errors are tied to their fields and focus the first invalid one. Kept ASCII-only.
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RegisterPage } from "../pages/AuthPages";
import { makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const EN_DASH = String.fromCodePoint(0x2013);
const USERNAME_RULE = `3${EN_DASH}24 characters: letters, numbers and underscores.`;

async function setup() {
  const client = makeClient(null);
  const register = vi.spyOn(client, "register");
  await renderWith(client, <RegisterPage />, "/register");
  return { register };
}

const field = (id: string) => document.getElementById(id) as HTMLInputElement;
const describedText = (el: HTMLElement) =>
  (el.getAttribute("aria-describedby") ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)!.textContent)
    .join(" ");

const submit = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Sign up" }));
  });
};

describe("RegisterPage UI-POLISH-1", () => {
  it("submitted empty: focuses Username, described by the rule (now an error)", async () => {
    const { register } = await setup();
    await submit();
    expect(register).not.toHaveBeenCalled();
    const username = field("pf-reg-username");
    expect(document.activeElement).toBe(username);
    expect(username.getAttribute("aria-invalid")).toBe("true");
    expect(username.getAttribute("aria-describedby")).toBe("pf-reg-username-msg");
    expect(describedText(username)).toBe(USERNAME_RULE);
    expect(document.getElementById("pf-reg-username-msg")!.className).toBe("pf-field__error");
  });

  it("a valid username and the email 'x': focuses Email, described by its error", async () => {
    await setup();
    const email = field("pf-reg-email");
    expect(email.getAttribute("aria-describedby")).toBeNull();
    fireEvent.change(field("pf-reg-username"), { target: { value: "mia_88" } });
    fireEvent.change(email, { target: { value: "x" } });
    await submit();
    expect(document.activeElement).toBe(email);
    expect(email.getAttribute("aria-describedby")).toBe("pf-reg-email-error");
    expect(document.getElementById("pf-reg-email-error")!.textContent).toBe("Enter a valid email address.");
  });

  it("the password is always described by its message; a short one is focused last", async () => {
    await setup();
    const password = field("pf-reg-password");
    expect(password.getAttribute("aria-describedby")).toBe("pf-reg-password-msg");
    expect(describedText(password)).toBe("At least 8 characters.");
    fireEvent.change(field("pf-reg-username"), { target: { value: "mia_88" } });
    fireEvent.change(field("pf-reg-email"), { target: { value: "mia@example.com" } });
    fireEvent.change(password, { target: { value: "short" } });
    await submit();
    expect(document.activeElement).toBe(password);
    expect(password.getAttribute("aria-describedby")).toBe("pf-reg-password-msg");
    expect(password.getAttribute("aria-invalid")).toBe("true");
  });
});
