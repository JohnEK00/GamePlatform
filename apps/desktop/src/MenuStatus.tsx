import { useEffect } from "react";
import { useToast } from "@webgame/ui";
import { MENU_STATUS_EVENT } from "./nativeMenu";

/**
 * Review 17, D3: shows native-menu status messages (`MENU_STATUS_EVENT`, detail = text, e.g. "Open a game first")
 * as info toasts. Info toasts are `role="status"` inside the polite `.pf-toasts` region, so they are announced
 * politely. Renders nothing; must be mounted inside `WebGameProviders` (its `ToastProvider`).
 */
export function MenuStatusToasts() {
  const toast = useToast();
  useEffect(() => {
    const onStatus = (e: Event) => {
      const text = (e as CustomEvent<unknown>).detail;
      if (typeof text === "string" && text) toast.info(text);
    };
    window.addEventListener(MENU_STATUS_EVENT, onStatus);
    return () => window.removeEventListener(MENU_STATUS_EVENT, onStatus);
  }, [toast]);
  return null;
}
