import { GammaError } from './identity.js'

export function responseError(status?: number) {
  return new GammaError(
    status === 401
      ? 'Prepaid access is unavailable. Run cia credits status in your terminal.'
      : 'Could not verify the Gamma response. Check the service and try again.'
  )
}

/** Count JSON member separators outside strings. A duplicate key, even when
 * escaped, reduces the number of decoded members and makes the reply ambiguous. */
export function parseJson(text: string): unknown {
  const separators = text.replace(/"(?:\\.|[^"\\])*"/g, '').split(':').length - 1
  let keys = 0
  const result: unknown = JSON.parse(text, (_, value: unknown) => {
    if (value && typeof value === 'object' && !Array.isArray(value))
      keys += Object.keys(value).length
    return value
  })
  if (keys !== separators) throw responseError()
  return result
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
    return parseJson(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
  } catch (error) {
    if (error instanceof GammaError && error.message) throw error
    throw responseError()
  }
}
