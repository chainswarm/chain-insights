// Fails any test that sends a request to a host other than this machine.
//
// offline-fetch.mjs refuses the request in this worker and in every node
// child a test spawns, and writes its address to a file per worker. After
// each test the file is read: an address in it fails that test by name.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterAll, afterEach } from 'vitest'
import './offline-fetch.mjs'

const guard = pathToFileURL(fileURLToPath(new URL('./offline-fetch.mjs', import.meta.url))).href
const dir = mkdtempSync(join(tmpdir(), 'chain-insights-offline-'))
const log = join(dir, 'outside-calls.log')
writeFileSync(log, '')

process.env['CHAIN_INSIGHTS_TEST_OUTSIDE_CALLS'] = log
const importFlag = `--import=${guard}`
const nodeOptions = process.env['NODE_OPTIONS'] ?? ''
if (!nodeOptions.includes(importFlag)) {
  process.env['NODE_OPTIONS'] = `${nodeOptions} ${importFlag}`.trim()
}

afterEach((context) => {
  const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean)
  if (calls.length === 0) return
  writeFileSync(log, '')
  throw new Error(
    `"${context.task.name}" sent ${calls.length} request(s) off this machine; ` +
      `use a local stand-in server or an injected fetch:\n  ${calls.join('\n  ')}`
  )
})

afterAll(() => rmSync(dir, { recursive: true, force: true }))
