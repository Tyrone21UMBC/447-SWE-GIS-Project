import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// Sent by `pnpm dev` and `pnpm preview`; a production web server needs the same headers.
// The CSP only limits framing, plugins, <base> and form targets: a script-src would also
// have to allow everything ArcGIS loads (tiles, workers, wasm) and needs testing in a browser.
const securityHeaders = {
  'Content-Security-Policy': "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'",
  'X-Frame-Options': 'DENY',                 // older browsers that ignore frame-ancestors
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: { headers: securityHeaders },
  preview: { headers: securityHeaders },
  test: {
    environment: "jsdom",
    setupFiles: "./src/tests/test-setup.ts"
  }
})
