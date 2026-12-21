// The polkadot library logs through the console as "<date> <ORIGIN>: …", for example
// "RPC-CORE: getFinalizedHead(): … WebSocket is not connected" and "Failed WS Request: {…}".
// Those lines never reach the customer's terminal: cia says what happens in its own words, and
// every error of ours is thrown and printed by cia, never in this format.

const DATE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/
const ORIGIN = /^\s*[A-Z0-9/-]+:$/
let installed = false

/** True for one console call made by the polkadot logger. */
export function isLibraryLog(args: readonly unknown[]): boolean {
  return typeof args[0] === 'string' && DATE.test(args[0]) && typeof args[1] === 'string' && ORIGIN.test(args[1])
}

/** Keep the library's own logging off the terminal, in every command that loads it. Idempotent. */
export function quietLibraryLogs() {
  if (installed) return
  installed = true
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    const original = console[method].bind(console)
    console[method] = (...args: unknown[]) => {
      if (!isLibraryLog(args)) original(...args)
    }
  }
}

export const RECONNECTING = 'Lost the connection to Bittensor. Reconnecting…'
