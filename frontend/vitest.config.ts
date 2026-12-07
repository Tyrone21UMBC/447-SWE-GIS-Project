import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";   // use the same React plugin your vite.config.ts uses

// Contact.tsx must show Eastern time whatever the viewer's time zone; run the suite far away from it.
process.env.TZ = "Pacific/Auckland";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    setupFiles: ["./src/__tests__/setup.ts"],
    include: ["src/__tests__/**/*.test.{ts,tsx}"],
    css: false,
  },
});
