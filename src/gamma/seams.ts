// Test seams for a local Bittensor fork and a local service. Accepted only for loopback
// addresses, so no setting can send a payment or a sign-in anywhere else. Unset in production.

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

/** CIA_TEST_SERVICE_ORIGIN: http://127.0.0.1:<port>. */
export function testServiceOrigin(): string | null {
  return checked('CIA_TEST_SERVICE_ORIGIN', /^http:\/\/127\.0\.0\.1:\d{1,5}\/?$/, 'http://127.0.0.1:<port>')
}
