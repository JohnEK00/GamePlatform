// F038 section 0.12: the description dialog. Kept ASCII-only apart from UI strings.
import { act, fireEvent, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AltTextDialog } from "../components/AltTextDialog";
import { POST_CHARS_MESSAGE } from "../posts";
import { makeClient, renderWith } from "./postRender";

afterEach(() => vi.restoreAllMocks());

function Harness({ initial = "", onSave }: { initial?: string; onSave: (alt: string) => void }) {
  const [open, setOpen] = useState(false);
  const [alt, setAlt] = useState(initial);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label={alt ? "Edit description of image 2" : "Add description to image 2"}>
        {alt ? "Edit description" : "Add description"}
      </button>
      {open && (
        <AltTextDialog
          index={2}
          previewUrl="blob:preview"
          initialAlt={alt}
          onSave={(a) => {
            setAlt(a);
            onSave(a);
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

async function setup(initial = "") {
  const onSave = vi.fn<(alt: string) => void>();
  await renderWith(makeClient(null), <Harness initial={initial} onSave={onSave} />);
  const opener = screen.getByRole("button", { name: /description/ });
  opener.focus();
  fireEvent.click(opener);
  const dialog = screen.getByRole("dialog");
  const field = within(dialog).getByLabelText("Description") as HTMLTextAreaElement;
  const save = within(dialog).getByRole("button", { name: "Save" }) as HTMLButtonElement;
  const count = () => dialog.querySelector<HTMLElement>(".pf-post-composer__count")!;
  return { onSave, opener, dialog, field, save, count };
}

describe("AltTextDialog", () => {
  it("the title, the preview, the label, the hint and the autofocused textarea", async () => {
    const { dialog, field, count } = await setup();
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const h2 = dialog.querySelector("h2")!;
    expect(h2.textContent).toBe("Describe image 2");
    expect(dialog.getAttribute("aria-labelledby")).toBe(h2.id);
    const preview = dialog.querySelector("img")!;
    expect(preview.getAttribute("src")).toBe("blob:preview");
    expect(preview.getAttribute("alt")).toBe("");
    expect(field.className).toBe("pf-input");
    expect(field.getAttribute("rows")).toBe("3");
    expect(document.activeElement).toBe(field);
    expect(within(dialog).getByText("Say what the image shows for people who can't see it. Up to 400 characters.")).toBeTruthy();
    expect(count().textContent).toBe("0 / 400");
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  it("the counter and the over state disable Save", async () => {
    const { field, count, save } = await setup();
    fireEvent.change(field, { target: { value: "x".repeat(400) } });
    expect(count().textContent).toBe("400 / 400");
    expect(save.disabled).toBe(false);
    fireEvent.change(field, { target: { value: "x".repeat(403) } });
    expect(count().textContent).toBe(`403 / 400 ${String.fromCodePoint(0xb7)} 3 too many`);
    expect(count().classList.contains("is-over")).toBe(true);
    expect(save.disabled).toBe(true);
  });

  it("typed or pasted newlines become spaces at once", async () => {
    const { field } = await setup();
    fireEvent.change(field, { target: { value: "Boss\r\narena\nat\rdusk" } });
    expect(field.value).toBe("Boss arena at dusk");
  });

  it("Enter without Shift saves the trimmed text and focus returns to the (relabelled) opener", async () => {
    const { field, onSave, opener } = await setup();
    fireEvent.change(field, { target: { value: "  Boss arena  " } });
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter" });
    });
    expect(onSave).toHaveBeenCalledWith("Boss arena");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(opener.getAttribute("aria-label")).toBe("Edit description of image 2");
  });

  it("Shift+Enter doesn't save", async () => {
    const { field, onSave } = await setup();
    fireEvent.change(field, { target: { value: "abc" } });
    fireEvent.keyDown(field, { key: "Enter", shiftKey: true });
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("a tab: the Alert shows POST_CHARS_MESSAGE and nothing is saved", async () => {
    const { field, save, onSave, dialog } = await setup();
    fireEvent.change(field, { target: { value: "a\tb" } });
    fireEvent.click(save);
    expect(within(dialog).getByRole("alert").textContent).toBe(POST_CHARS_MESSAGE);
    expect(POST_CHARS_MESSAGE).toBe("Remove tabs, control characters and invisible formatting characters.");
    expect(onSave).not.toHaveBeenCalled();
    // Editing clears the Alert.
    fireEvent.change(field, { target: { value: "ab" } });
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it("an empty save removes the description", async () => {
    const { field, save, onSave, opener } = await setup("Old text");
    expect(field.value).toBe("Old text");
    fireEvent.change(field, { target: { value: "   " } });
    await act(async () => {
      fireEvent.click(save);
    });
    expect(onSave).toHaveBeenCalledWith("");
    expect(opener.getAttribute("aria-label")).toBe("Add description to image 2");
  });

  it("Cancel and Escape close without saving; focus returns", async () => {
    const { onSave, opener, dialog } = await setup();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
    fireEvent.click(opener);
    await act(async () => {
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(onSave).not.toHaveBeenCalled();
  });
});
