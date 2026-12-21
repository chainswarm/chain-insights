import { createHash, createPrivateKey, randomUUID, sign } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { recoverMessageAddress } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { saveConfig } from '../src/config/index.js'
import { DEFAULT_GRAPH_MCP_ENDPOINT } from '../src/config/mcp-endpoint.js'
import { createConfiguredGraphMcpFetch } from '../src/mcp/client.js'
import { parseBindWallet, signBinding } from '../src/mcp/mining-bind.js'
import {
  MINING_FORMAT_VERSION, answerSummary, createMiningRecorder, formatSessionReceipts, listSessions,
  miningDir, noteServed, parseSessionId, readSession, runCollectingServed, sessionReceipts,
} from '../src/mcp/mining.js'
import {
  RECEIPT_HEADER, RECEIPT_META_KEY, argumentsSha256, canonicalJson, checkServedCall, fetchReceiptKeys,
  parseReceipt, receiptSignedText, trustedKeys, type ReceiptKey, type ServedCall, type ToolReceipt,
} from '../src/mcp/receipt.js'
import { createProxySession } from '../src/mcp/session-context.js'
import { freeKeyAddress } from '../src/wallet/free-key.js'
import { encryptKey } from '../src/wallet/index.js'

// The test vector of the receipt. The hosted server's own test holds the same
// values, so the two implementations are checked against each other. The seed
// is a public test value: the bytes 0x00 to 0x1f.
const vector = {
  seed: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=',
  publicKey: 'A6EHv/POEL4dcN0Y50vAmWfk1jCbpQ1fHdyGZBJVMbg=',
  keyId: '56475aa75463474c',
  arguments: { query: 'MATCH (a:Address {address: $a}) RETURN a LIMIT 1', network: 'robinhood', timeout_seconds: 5 },
  texts: ['first part', 'second part'],
  signedText:
    '{"answer_sha256":"db0660a1820100ad2971570b31a7a8ee35daff64ab580c2926abb6c3b20a6357","answered_at":1797090000,' +
    '"arguments_sha256":"aafebc1b59d5cac3fe8cd13a697a4b111987c406b95d7bf4194c4a028aba1b11","charged":true,' +
    '"key_id":"56475aa75463474c","nonce":"000102030405060708090a0b0c0d0e0f","schema":"tool-receipt/v1",' +
    '"tool":"graph_query","tools_release":"test-release","wallet":"0x00000000000000000000000000000000000000aa"}',
  signature: '6/4YKRNuBwmXV4UXNZLTEmwkmfCE+tx51ektdXgsEiPYrFUlwcFgGxZbAP3c+BJigMWzdsaU/FnUMmIoQYX+BA==',
} as const

const receipt: ToolReceipt = {
  schema: 'tool-receipt/v1',
  nonce: '000102030405060708090a0b0c0d0e0f',
  tool: 'graph_query',
  arguments_sha256: argumentsSha256(vector.arguments),
  answer_sha256: createHash('sha256').update(vector.texts.join('\n')).digest('hex'),
  wallet: '0x00000000000000000000000000000000000000aa',
  tools_release: 'test-release',
  answered_at: 1797090000,
  charged: true,
  key_id: vector.keyId,
  signature: vector.signature,
}
// The second test vector: a receipt with `rows_sha256`. The hosted server's
// own test holds the same values. `rows_sha256` is the SHA-256 of the answer
// without the keys that report time and the bill, in the canonical form.
const rowsVector = {
  reply:
    '{"schema":"chain-insights.result.v1","tool":"graph_query","hint":null,"facts":{"subject":{"network":"robinhood"},' +
    '"query":{"results":[{"a":"0x01","n":1}],"count":1,"elapsed_ms":12,"billable_units":1,"billed_units":3,' +
    '"billed_by":"time","timeout_seconds":5,"truncated":false}}}',
  rowsText:
    '{"facts":{"query":{"billable_units":1,"count":1,"results":[{"a":"0x01","n":1}],"truncated":false},' +
    '"subject":{"network":"robinhood"}},"hint":null,"schema":"chain-insights.result.v1","tool":"graph_query"}',
  signedText:
    '{"answer_sha256":"bfed1aa6d737c8c5c45f70c243b97046e5fa562f88d4413cc4cef998776873d2","answered_at":1797090000,' +
    '"arguments_sha256":"aafebc1b59d5cac3fe8cd13a697a4b111987c406b95d7bf4194c4a028aba1b11","charged":true,' +
    '"key_id":"56475aa75463474c","nonce":"000102030405060708090a0b0c0d0e0f",' +
    '"rows_sha256":"fae3cd6f1dd77d106d1a11d97257cf4ab2d8ccf1a30d960f4d9227d448a1f5a3","schema":"tool-receipt/v1",' +
    '"tool":"graph_query","tools_release":"test-release","wallet":"0x00000000000000000000000000000000000000aa"}',
  signature: 'fQscTjmEZo4i+tlF60KRnDltht8bs3mf8SgxMUf8PWf/CkGGsLaC0URbCI8+oqOWjoh1I1mwCjSRhJpi3teJAg==',
} as const
const rowsReceipt: ToolReceipt = {
  ...receipt,
  answer_sha256: createHash('sha256').update(rowsVector.reply).digest('hex'),
  rows_sha256: createHash('sha256').update(rowsVector.rowsText).digest('hex'),
  signature: rowsVector.signature,
}
const testKey = createPrivateKey({
  key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(vector.seed, 'base64')]),
  format: 'der',
  type: 'pkcs8',
})
/** Signs a receipt with the test key, over every field but `signature`. */
function signed(fields: Omit<ToolReceipt, 'signature'>): ToolReceipt {
  const unsigned = { ...fields, signature: '' }
  return { ...unsigned, signature: sign(null, Buffer.from(receiptSignedText(unsigned)), testKey).toString('base64') }
}

const keys: ReceiptKey[] = [{ key_id: vector.keyId, public_key: vector.publicKey, began: '2026-12-12', retired: null }]
const served: ServedCall = { tool: 'graph_query', arguments: vector.arguments, receipt }
const answer = {
  content: vector.texts.map((text) => ({ type: 'text', text })),
  _meta: { [RECEIPT_META_KEY]: receipt },
}

const request = vi.fn<typeof fetch>()
let home: string

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'mining-receipts-'))
  vi.stubEnv('HOME', home)
  vi.stubGlobal('fetch', request.mockReset().mockResolvedValue(new Response(null, { status: 204 })))
})

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await rm(home, { recursive: true, force: true })
})

describe('receipts in mining mode', () => {
  it('agrees with the hosted server on the canonical form and the signature', () => {
    expect(receiptSignedText(receipt)).toBe(vector.signedText)
    // Ed25519 is deterministic: signing the same text with the same seed gives the same bytes.
    const key = createPrivateKey({
      key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(vector.seed, 'base64')]),
      format: 'der',
      type: 'pkcs8',
    })
    expect(sign(null, Buffer.from(vector.signedText), key).toString('base64')).toBe(vector.signature)
    expect(checkServedCall(served, trustedKeys(keys))).toBe('valid')

    for (const [input, canonical] of [
      ['{"b":1,"a":[true,null,"x"]}', '{"a":[true,null,"x"],"b":1}'],
      [
        '{ "n" : 1.0, "big": 1e21, "small": 0.000001, "tiny": 1e-7, "frac": 12.50, "neg": -0 }',
        '{"big":1e+21,"frac":12.5,"n":1,"neg":0,"small":0.000001,"tiny":1e-7}',
      ],
      [
        '{"text":"line\\nbreak \\"quoted\\" \\u0001 \\u00e9 <tag> \\u2028"}',
        '{"text":"line\\nbreak \\"quoted\\" \\u0001 é <tag>  "}',
      ],
      ['{"\\ud83d\\ude00":1,"\\uffee":2,"a":3}', '{"a":3,"\u{1F600}":1,"￮":2}'],
    ] as const) {
      expect(canonicalJson(JSON.parse(input))).toBe(canonical)
    }
  })

  it('asks for receipts only while mining is on', async () => {
    const send = await createConfiguredGraphMcpFetch({ graphMcpMode: 'debug', graphMcpAuthToken: 'test' }, createProxySession())
    const asked = async () => {
      await send(DEFAULT_GRAPH_MCP_ENDPOINT)
      return new Headers(request.mock.lastCall?.[1]?.headers).get(RECEIPT_HEADER)
    }
    expect(await asked()).toBeNull()
    await saveConfig({ mining: 'on' })
    expect(await asked()).toBe('2')
    await saveConfig({ mining: 'off' })
    expect(await asked()).toBeNull()
  })

  it('writes format 2: each call lists the server calls behind it with their receipts', async () => {
    await saveConfig({ mining: 'on' })
    const id = randomUUID()
    const recorder = createMiningRecorder({ id, host: () => undefined }, () => 'test-release', (error) => { throw error })
    // Two tool calls at the same time: each collects only its own server calls.
    const toolCall = async (network: string) => {
      const collected: ServedCall[] = []
      const result = await runCollectingServed(collected, async () => {
        await new Promise((resolve) => setTimeout(resolve, 1))
        noteServed('risk_view_pin', {}, answer)
        noteServed('risk_view_read', { pin: { token: 'lease-value' } }, answer)
        expect(collected).toEqual([])
        noteServed('graph_query', { ...vector.arguments, network }, network === 'robinhood' ? answer : { content: [], isError: true })
        return answer
      })
      await recorder.call({
        tool: 'meta_evm_token_lookup', arguments: { network }, outcome: 'ok', answer: answerSummary(result),
        durationMs: 3, served: collected,
      })
    }
    await Promise.all([toolCall('robinhood'), toolCall('base')])
    noteServed('graph_query', vector.arguments, answer) // outside a tool call: kept nowhere

    const events = await readSession(parseSessionId(id))
    expect(MINING_FORMAT_VERSION).toBe(3)
    expect(events[0]).toMatchObject({ event: 'header', format_version: 3 })
    const calls = events.filter((event) => event.event === 'call')
    expect(calls.map((call) => call.served)).toEqual([
      [{ tool: 'graph_query', arguments: vector.arguments, receipt }],
      [{ tool: 'graph_query', arguments: { ...vector.arguments, network: 'base' }, receipt: null }],
    ])
    expect((await listSessions())[0]).toMatchObject({ session: id, format_version: 3, calls: 2 })

    // One valid receipt of two served calls: a refused call has none.
    const checked = sessionReceipts(events, keys)
    expect(checked).toEqual({ checked: true, valid: 1, total: 2, wallets: { [receipt.wallet]: 1 } })
    expect(formatSessionReceipts(checked)).toBe(`receipts: 1 of 2 valid\nwallet: ${receipt.wallet}`)
    expect(formatSessionReceipts(sessionReceipts(events, null))).toBe(
      `receipts: not checked (keys unavailable)\nwallet: ${receipt.wallet}`
    )
    // A session whose keys cannot be fetched is not an error.
    request.mockRejectedValueOnce(new Error('offline'))
    expect(await fetchReceiptKeys(DEFAULT_GRAPH_MCP_ENDPOINT)).toBeNull()
  })

  it('gives a batch one served call per member', async () => {
    const batch = { network: 'robinhood', queries: [{ id: 'a', query: 'one' }, { id: 'b', query: 'two' }] }
    const collected: ServedCall[] = []
    await runCollectingServed(collected, async () =>
      noteServed('graph_query_batch', batch, { content: [], _meta: { [RECEIPT_META_KEY]: [null, { ...receipt, tool: 'graph_query_batch' }] } })
    )
    expect(collected).toEqual([
      { tool: 'graph_query_batch', arguments: { network: 'robinhood', queries: [batch.queries[0]] }, receipt: null },
      { tool: 'graph_query_batch', arguments: { network: 'robinhood', queries: [batch.queries[1]] }, receipt: { ...receipt, tool: 'graph_query_batch' } },
    ])
  })

  it('reads a changed argument, a changed signature and an unlisted key as invalid', () => {
    const trusted = trustedKeys(keys)
    expect(checkServedCall({ ...served, arguments: { ...vector.arguments, network: 'base' } }, trusted)).toBe('arguments_changed')
    expect(checkServedCall({ ...served, receipt: { ...receipt, wallet: '0x00000000000000000000000000000000000000bb' } }, trusted)).toBe('bad_signature')
    const flipped = Buffer.from(receipt.signature, 'base64')
    flipped[0] ^= 1
    expect(checkServedCall({ ...served, receipt: { ...receipt, signature: flipped.toString('base64') } }, trusted)).toBe('bad_signature')
    expect(checkServedCall(served, trustedKeys([]))).toBe('unknown_key')
    expect(checkServedCall({ ...served, receipt: null }, trusted)).toBe('no_receipt')
    // Spacing and key order of the stored arguments do not matter.
    expect(checkServedCall({ ...served, arguments: { timeout_seconds: 5, network: 'robinhood', query: vector.arguments.query } }, trusted)).toBe('valid')
  })

  it('keeps a receipt with rows_sha256 whole and checks every field the server signed', async () => {
    // The second vector agrees with the hosted server, byte for byte.
    expect(receiptSignedText(rowsReceipt)).toBe(rowsVector.signedText)
    expect(sign(null, Buffer.from(rowsVector.signedText), testKey).toString('base64')).toBe(rowsVector.signature)
    const trusted = trustedKeys(keys)
    const rowsServed: ServedCall = { tool: 'graph_query', arguments: vector.arguments, receipt: rowsReceipt }
    expect(checkServedCall(rowsServed, trusted)).toBe('valid')

    // Stored whole: the session file holds rows_sha256, and the stored receipt still checks.
    await saveConfig({ mining: 'on' })
    const id = randomUUID()
    const recorder = createMiningRecorder({ id, host: () => undefined }, () => 'test-release', (error) => { throw error })
    const collected: ServedCall[] = []
    const wire = JSON.parse(JSON.stringify({ content: [{ type: 'text', text: rowsVector.reply }], _meta: { [RECEIPT_META_KEY]: rowsReceipt } }))
    await runCollectingServed(collected, async () => noteServed('graph_query', vector.arguments, wire))
    await recorder.call({ tool: 'graph_query', arguments: vector.arguments, outcome: 'ok', answer: null, durationMs: 1, served: collected })
    const events = await readSession(parseSessionId(id))
    expect(events[0]).toMatchObject({ event: 'header', format_version: MINING_FORMAT_VERSION })
    expect(events.find((event) => event.event === 'call')).toMatchObject({ served: [{ receipt: rowsReceipt }] })
    expect(sessionReceipts(events, keys)).toMatchObject({ valid: 1, total: 1 })

    // A changed or removed rows_sha256 breaks the signature.
    const { rows_sha256: _rows, ...dropped } = rowsReceipt
    expect(checkServedCall({ ...rowsServed, receipt: { ...rowsReceipt, rows_sha256: '0'.repeat(64) } }, trusted)).toBe('bad_signature')
    expect(checkServedCall({ ...rowsServed, receipt: dropped as ToolReceipt }, trusted)).toBe('bad_signature')
    // A rows_sha256 that is not 64 hex characters is not a receipt.
    expect(parseReceipt({ ...rowsReceipt, rows_sha256: 'ABC' })).toBeNull()
    // The eleven-field receipt of the first vector still checks as before.
    expect(Object.keys(parseReceipt(receipt)!)).toHaveLength(11)
    expect(checkServedCall(served, trusted)).toBe('valid')
  })

  it('records a graph read that asked for column meanings exactly as before: its arguments hold no _meta, its receipt is kept whole and checks', async () => {
    // The server sends the meanings and leaves them out of its rows digest (a run key):
    // the reply's canonical form without them is the rows text the second vector signs.
    const withColumns = JSON.parse(rowsVector.reply) as { facts: { query: Record<string, unknown> } }
    withColumns.facts.query.columns = [{ name: 'a', meaning: 'address', source: 'server' }, { name: 'n', meaning: 'count', source: 'server' }]
    const runKeys = ['elapsed_ms', 'billed_units', 'billed_by', 'timeout_seconds', 'columns']
    const rowsOf = (reply: { facts: { query: Record<string, unknown> } }) => ({
      ...reply,
      facts: { ...reply.facts, query: Object.fromEntries(Object.entries(reply.facts.query).filter(([key]) => !runKeys.includes(key))) },
    })
    expect(canonicalJson(rowsOf(withColumns))).toBe(rowsVector.rowsText)

    await saveConfig({ mining: 'on' })
    const id = randomUUID()
    const recorder = createMiningRecorder({ id, host: () => undefined }, () => 'test-release', (error) => { throw error })
    const collected: ServedCall[] = []
    const text = JSON.stringify(withColumns)
    const wire = { content: [{ type: 'text', text }], _meta: { [RECEIPT_META_KEY]: rowsReceipt } }
    // The proxy notes the call's arguments; the _meta that asked for meanings is no argument.
    await runCollectingServed(collected, async () => noteServed('graph_query', vector.arguments, wire))
    await recorder.call({ tool: 'graph_query', arguments: vector.arguments, outcome: 'ok', answer: answerSummary(wire), durationMs: 1, served: collected })
    const events = await readSession(parseSessionId(id))
    const call = events.find((event) => event.event === 'call') as { served: ServedCall[]; answer: { sha256: string } }
    expect(call.served).toEqual([{ tool: 'graph_query', arguments: vector.arguments, receipt: rowsReceipt }])
    expect(argumentsSha256(call.served[0]!.arguments)).toBe(rowsReceipt.arguments_sha256)
    // The answer's fingerprint is taken as before: the SHA-256 of its text.
    expect(call.answer.sha256).toBe(createHash('sha256').update(text, 'utf8').digest('hex'))
    expect(sessionReceipts(events, keys)).toMatchObject({ valid: 1, total: 1 })
  })

  it('keeps a signed field it does not know, as the server sent it', () => {
    // As it comes off the wire: a nested value, a number in the canonical form and a key named __proto__.
    const extra = JSON.parse('{"later_field":{"z":[1,2.5,null,"é"],"a":true},"__proto__":"kept"}') as Record<string, unknown>
    const sent = signed({ ...rowsReceipt, ...extra } as Omit<ToolReceipt, 'signature'>)
    const parsed = parseReceipt(JSON.parse(JSON.stringify(sent)))!
    expect(parsed).toEqual(sent)
    expect(Object.hasOwn(parsed, '__proto__')).toBe(true)
    expect(receiptSignedText(parsed)).toContain('"__proto__":"kept"')
    expect(receiptSignedText(parsed)).toContain('"later_field":{"a":true,"z":[1,2.5,null,"é"]}')
    const trusted = trustedKeys(keys)
    expect(checkServedCall({ tool: 'graph_query', arguments: vector.arguments, receipt: parsed }, trusted)).toBe('valid')
    expect(checkServedCall({ tool: 'graph_query', arguments: vector.arguments, receipt: { ...parsed, later_field: 1 } }, trusted)).toBe('bad_signature')
    // A field JSON cannot carry makes the whole receipt unreadable.
    expect(parseReceipt({ ...sent, later_field: Number.NaN })).toBeNull()
  })

  it('still lists and shows a format 1 file', async () => {
    const id = randomUUID()
    await mkdir(miningDir(), { recursive: true })
    await writeFile(join(miningDir(), `${id}.jsonl`), [
      { event: 'header', format_version: 1, session: id, cia_version: '0.107.0', tools_release: '1.4.0', host: null, at: '2026-12-12T10:00:00.000Z' },
      { event: 'turn', turn: 1, request: 'Question', plan: null, model: null, skills: [], at: '2026-12-12T10:00:00.000Z' },
      { event: 'call', turn: 1, tool: 'graph_query', network: 'robinhood', arguments: { network: 'robinhood' }, outcome: 'ok', answer: { rows: 1, tokens: 3, sha256: 'x' }, duration_ms: 4, at: '2026-12-12T10:00:01.000Z' },
    ].map((line) => JSON.stringify(line) + '\n').join(''))
    expect(await listSessions()).toMatchObject([{ session: id, format_version: 1, turns: 1, calls: 1, networks: ['robinhood'] }])
    const events = await readSession(parseSessionId(id))
    expect(events).toHaveLength(3)
    expect(formatSessionReceipts(sessionReceipts(events, keys))).toBe('receipts: none recorded')
    expect(await readFile(join(miningDir(), `${id}.jsonl`), 'utf8')).toContain('"format_version":1')
  })
})

describe('cia mining bind', () => {
  it('signs a binding text with the key that is asked for, and refuses any other text', async () => {
    const text = 'mining-bind/example/1797090000'
    const signer = (binding: { text: string; signature: `0x${string}` }) =>
      recoverMessageAddress({ message: binding.text, signature: binding.signature })

    // No payment wallet: the free-tier key is made and signs.
    await expect(signBinding(text, 'payment')).rejects.toThrow(/No payment wallet/)
    const free = await signBinding(text)
    expect(free).toMatchObject({ text, signed_with: 'free', wallet: await freeKeyAddress() })
    expect(await signer(free)).toBe(free.wallet)

    // With a payment wallet it signs, unless the free-tier key is named.
    const paymentKey = generatePrivateKey()
    await encryptKey(paymentKey)
    const payment = await signBinding(text)
    expect(payment).toMatchObject({ signed_with: 'payment', wallet: privateKeyToAccount(paymentKey).address })
    expect(await signer(payment)).toBe(payment.wallet)
    expect(await signBinding(text, 'payment')).toEqual(payment)
    const named = await signBinding(text, parseBindWallet('free'))
    expect(named).toEqual(free)
    expect(JSON.stringify([free, payment])).not.toContain(paymentKey.slice(2))

    await expect(signBinding('Sign in to example.com')).rejects.toThrow(/must start with mining-bind\//)
    await expect(signBinding(`mining-bind/${'x'.repeat(200)}`)).rejects.toThrow(/longer than 200/)
    expect(() => parseBindWallet('other')).toThrow(/Use free or payment/)
  })
})
