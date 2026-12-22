// Test seam for a local Bittensor fork. Accepted only for a loopback address, so no setting
// can send a payment anywhere else. Unset in production.

function checked(name: string, pattern: RegExp, example: string): string | null {
  const value = process.env[name]?.trim()
  if (!value) return null
  if (!pattern.test(value)) throw new Error(name + ' must be ' + example + '.')
  return value.replace(/\/+$/, '')
}

/** CIA_TEST_BITTENSOR_NODE: ws://127.0.0.1:<port> or ws://localhost:<port>. */
export function testBittensorNode(): string | null {
  return checked(
    'CIA_TEST_BITTENSOR_NODE',
    /^ws:\/\/(127\.0\.0\.1|localhost):\d{1,5}\/?$/,
    'ws://127.0.0.1:<port> or ws://localhost:<port>'
  )
}

