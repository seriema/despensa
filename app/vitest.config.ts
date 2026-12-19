// Tests: `npm test`. Kept separate from vite.config.ts (no single-file build plugin needed here).
import { defineConfig } from 'vitest/config'

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  test: { include: ['tests/**/*.test.{ts,tsx}'] },
})
