// src/mcp/receipt.ts
// A receipt is a signed note from the hosted server that a recorded call was
// really served, so a recorded session can be proven later. The proxy asks
// for receipts only while mining is on, and keeps each one beside the call
// it belongs to in the local session file.
//
// The receipt's fields, the canonical form and the three check steps are a
// public contract, written down in docs/mcp-proxy.md ("Receipts"). Nothing
// here signs: a receipt is checked with the server's public key alone.
import { createHash, createPublicKey, verify } from 'node:crypto'

export const RECEIPT_SCHEMA = 'tool-receipt/v1'
/** Where a receipt travels in a tool answer's `_meta`. */
export const RECEIPT_META_KEY = 'chain-insights/receipt'
/** The request header that asks the hosted server for receipts. */
export const RECEIPT_HEADER = 'X-CIA-Receipt'
/** The tool whose answer carries one receipt per member. */
const BATCH_TOOL = 'graph_query_batch'

export interface ToolReceipt {
  schema: typeof RECEIPT_SCHEMA
  nonce: string
  tool: string
  arguments_sha256: string
  answer_sha256: string
  wallet: string
  tools_release: string
  answered_at: number
  charged: boolean
  key_id: string
  signature: string
}

/** One call the hosted server answered, as the session file keeps it. */
export interface ServedCall {
  tool: string
  arguments: unknown
  receipt: ToolReceipt | null
}

/** One public key of the hosted server, as `GET /receipt-keys` lists it. */
export interface ReceiptKey {
  key_id: string
  public_key: string
  began: string | null
  retired: string | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * The canonical form of a JSON value (RFC 8785): keys sorted by UTF-16 code
 * units, no spaces, numbers and strings as JSON.stringify writes them.
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item ?? null)).join(',')}]`
  if (isRecord(value)) {
    const fields = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    return `{${fields.join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** The SHA-256 of a call's arguments in the canonical form. */
export function argumentsSha256(args: unknown): string {
  return sha256Hex(canonicalJson(args ?? {}))
}

/** The text a receipt's signature is over: every field but `signature`. */
export function receiptSignedText(receipt: ToolReceipt): string {
  const { signature: _signature, ...signed } = receipt
  return canonicalJson(signed)
}

const HEX_64 = /^[0-9a-f]{64}$/

/** Reads a receipt from outside input. Anything that is not one reads as null. */
export function parseReceipt(value: unknown): ToolReceipt | null {
  if (!isRecord(value) || value.schema !== RECEIPT_SCHEMA) return null
  const text = (key: string) => (typeof value[key] === 'string' ? (value[key] as string) : null)
  const nonce = text('nonce')
  const tool = text('tool')
  const argumentsHash = text('arguments_sha256')
  const answerHash = text('answer_sha256')
  const wallet = text('wallet')
  const release = text('tools_release')
  const keyId = text('key_id')
  const signature = text('signature')
  if (
    nonce === null || tool === null || wallet === null || release === null || signature === null ||
    argumentsHash === null || !HEX_64.test(argumentsHash) ||
    answerHash === null || !HEX_64.test(answerHash) ||
    keyId === null || !/^[0-9a-f]{16}$/.test(keyId) ||
    !Number.isSafeInteger(value.answered_at) || typeof value.charged !== 'boolean'
  ) {
    return null
  }
  return {
    schema: RECEIPT_SCHEMA,
    nonce,
    tool,
    arguments_sha256: argumentsHash,
    answer_sha256: answerHash,
    wallet,
    tools_release: release,
    answered_at: value.answered_at as number,
    charged: value.charged,
    key_id: keyId,
    signature,
  }
}

/**
 * The served calls of one answer of the hosted server. A batch gives one
 * served call per member: its arguments are the batch's arguments with
 * `queries` cut down to that member, which is what the member's receipt is
 * over. Every other tool gives one served call.
 */
export function servedCalls(tool: string, args: unknown, result: unknown): ServedCall[] {
  // The arguments as they went over the wire.
  const sent: unknown = JSON.parse(JSON.stringify(args ?? {}))
  const meta = isRecord(result) && isRecord(result._meta) ? result._meta[RECEIPT_META_KEY] : undefined
  if (tool === BATCH_TOOL && isRecord(sent) && Array.isArray(sent.queries) && sent.queries.length > 0) {
    const receipts = Array.isArray(meta) ? meta : []
    return sent.queries.map((query, index) => ({
      tool,
      arguments: { ...sent, queries: [query] },
      receipt: parseReceipt(receipts[index]),
    }))
  }
  return [{ tool, arguments: sent, receipt: parseReceipt(meta) }]
}

/** The key id of a public key: the first 16 hex characters of its SHA-256. */
export function receiptKeyId(publicKey: Buffer): string {
  return createHash('sha256').update(publicKey).digest('hex').slice(0, 16)
}

// The fixed start of an Ed25519 public key in the form node:crypto reads.
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')

/** The trusted public keys by key id. A listed key that is not 32 bytes is dropped. */
export function trustedKeys(keys: readonly ReceiptKey[]): Map<string, Buffer> {
  const trusted = new Map<string, Buffer>()
  for (const key of keys) {
    const raw = Buffer.from(key.public_key, 'base64')
    if (raw.length === 32) trusted.set(receiptKeyId(raw), raw)
  }
  return trusted
}

export type ReceiptVerdict = 'valid' | 'no_receipt' | 'unknown_key' | 'bad_signature' | 'arguments_changed'

/**
 * The three check steps of one served call: the key is listed, the signature
 * holds over the canonical fields, and the stored arguments hash to
 * `arguments_sha256`.
 */
export function checkServedCall(served: ServedCall, trusted: ReadonlyMap<string, Buffer>): ReceiptVerdict {
  const receipt = parseReceipt(served.receipt)
  if (!receipt) return 'no_receipt'
  const publicKey = trusted.get(receipt.key_id)
  if (!publicKey) return 'unknown_key'
  let signed = false
  try {
    signed = verify(
      null,
      Buffer.from(receiptSignedText(receipt), 'utf8'),
      createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, publicKey]), format: 'der', type: 'spki' }),
      Buffer.from(receipt.signature, 'base64')
    )
  } catch {
    signed = false
  }
  if (!signed) return 'bad_signature'
  if (receipt.tool !== served.tool || argumentsSha256(served.arguments) !== receipt.arguments_sha256) {
    return 'arguments_changed'
  }
  return 'valid'
}

/** The public keys the hosted server lists, or null when they cannot be read. */
export async function fetchReceiptKeys(
  endpoint: string,
  send: typeof fetch = fetch
): Promise<ReceiptKey[] | null> {
  try {
    const response = await send(new URL('/receipt-keys', endpoint), {
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) return null
    const body: unknown = await response.json()
    if (!isRecord(body) || !Array.isArray(body.keys)) return null
    return body.keys.flatMap((key): ReceiptKey[] =>
      isRecord(key) && typeof key.key_id === 'string' && typeof key.public_key === 'string'
        ? [{
            key_id: key.key_id,
            public_key: key.public_key,
            began: typeof key.began === 'string' ? key.began : null,
            retired: typeof key.retired === 'string' ? key.retired : null,
          }]
        : []
    )
  } catch {
    return null
  }
}
