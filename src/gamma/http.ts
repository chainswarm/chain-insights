import { GammaError } from './identity.js'

export function responseError(status?: number) {
  return new GammaError(
    status === 401
      ? 'Sign in with the paying hotkey. Run cia login --gamma.'
      : 'Could not verify the Gamma response. Check the service and try again.'
  )
}

/** Only server-controlled URLs reach here, always with a deadline and without redirects. */
export async function readJson(
  input: string | Request,
  options: RequestInit = {},
  send: typeof fetch = fetch
): Promise<unknown> {
  try {
    const response = await send(input, {
      ...options,
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => undefined)
      throw responseError(response.status)
    }
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const chunk of response.body) {
      size += chunk.length
      if (size > 65536) throw new GammaError()
      chunks.push(chunk)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch (error) {
    if (error instanceof GammaError && error.message) throw error
    throw responseError()
  }
}
