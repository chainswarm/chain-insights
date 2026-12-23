import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    // The real home folder holds a wallet: each run gets an empty one.
    globalSetup: ['tests/setup/empty-home.ts'],
    projects: [
      {
        test: {
          name: 'unit',
          // The proxy refreshes the skill copies in the real home when it
          // starts; a test run must never write there.
          // A test is never "inside an AI agent", also when an agent starts it: `cia wallet create`,
          // `restore` and `backup` refuse such a session (src/gamma/wallet/prompt.ts).
          env: { CHAIN_INSIGHTS_SKILL_REFRESH: '0', CLAUDECODE: '', AI_AGENT: '', CODEX_SANDBOX: '', CODEX_SANDBOX_NETWORK_DISABLED: '' },
          include: ['tests/**/*.test.ts'],
          // No test reaches a host other than this machine: a request to one
          // is refused and fails the test that sent it.
          setupFiles: ['tests/setup/offline.ts'],
        },
      },
    ],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/wallet/mcp-proxy/assets/**'],
      reporter: ['text', 'json-summary', 'lcov'],
      reportsDirectory: 'coverage',
      // Ratchet: measured 2026-08-14 (lines 73.3, statements 72.9,
      // functions 79.7, branches 69.7). Only raise these numbers.
      thresholds: {
        lines: 73,
        functions: 79,
        branches: 69,
        statements: 72,
      },
    },
  },
})
