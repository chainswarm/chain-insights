import { GammaError } from './identity.js'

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
      await response.body?.cancel()
      throw new GammaError()
    }
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const chunk of response.body) {
      size += chunk.length
      if (size > 65536) throw new GammaError()
      chunks.push(chunk)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch {
    throw new GammaError('Could not verify the Gamma response. Check the service and try again.')
  }
}
