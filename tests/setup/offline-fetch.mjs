// No test leaves the machine.
//
// This module replaces globalThis.fetch with one that answers loopback
// addresses only. A call to any other host is refused with an error, and is
// written to the file named by CHAIN_INSIGHTS_TEST_OUTSIDE_CALLS, so the test
// that caused it fails (tests/setup/offline.ts reads the file after each test).
//
// It loads in the test worker (from tests/setup/offline.ts) and in every
// `node` child a test spawns (through NODE_OPTIONS=--import), because a CLI
// run in a child process sends its requests from the child.
import { appendFileSync } from 'node:fs'

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1', '0.0.0.0'])

function isLoopback(hostname) {
  return LOOPBACK_HOSTS.has(hostname) || hostname.startsWith('127.') || hostname.endsWith('.localhost')
}

function requestUrl(input) {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  if (input && typeof input.url === 'string') return input.url
  return String(input)
}

const realFetch = globalThis.fetch
if (realFetch && !realFetch.__offlineGuard) {
  const guarded = async function offlineFetch(input, init) {
    const href = requestUrl(input)
    let hostname = ''
    try {
      hostname = new URL(href).hostname
    } catch {
      return realFetch(input, init)
    }
    if (isLoopback(hostname)) return realFetch(input, init)
    const log = process.env.CHAIN_INSIGHTS_TEST_OUTSIDE_CALLS
    if (log) {
      try {
        appendFileSync(log, `${href}\n`)
      } catch {
        // The log is best effort; the refusal below still holds.
      }
    }
    throw new TypeError(`fetch failed: tests never leave the machine (${href})`)
  }
  guarded.__offlineGuard = true
  globalThis.fetch = guarded
}
