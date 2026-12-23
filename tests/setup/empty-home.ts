import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

/**
 * Every test run gets its own empty home folder, set before the first test process starts.
 * The real one holds a wallet: a test must never read it, write it or depend on it.
 */
export default function emptyHome() {
  const real = process.env.HOME
  const home = mkdtempSync(path.join(tmpdir(), 'chain-insights-test-home-'))
  process.env.HOME = home
  process.env.USERPROFILE = home
  return () => {
    if (real === undefined) delete process.env.HOME
    else process.env.HOME = real
    rmSync(home, { recursive: true, force: true })
  }
}
