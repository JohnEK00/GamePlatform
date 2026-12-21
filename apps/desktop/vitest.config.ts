import { defineConfig } from "vitest/config";

// Unit tests for the webview TypeScript (no Tauri runtime: @tauri-apps/api is mocked per test).
export default defineConfig({
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    restoreMocks: true,
    // review17.desktop.test.tsx reads desktop.css (`?raw`) to check the offline banner's positioning (D1).
    css: { include: [/desktop\.css/] },
  },
});
