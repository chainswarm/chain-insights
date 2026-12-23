// One cia wallet is one credit: cia joins its Base key and its Bittensor payment key on the service
// by itself. The decision is a pure table; the shell runs through readCredit and the replacing
// commands with a fake service behind fetch. The files are real, in a throwaway home.
import { createHash, randomBytes } from 'node:crypto'
import { chmod, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decodeAddress, sr25519Verify } from '@polkadot/util-crypto'
import { getAddress, keccak256, toHex, verifyMessage } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { CURRENT_PUBLISHER, FINNEY } from '../src/gamma/identity.js'
import { evmAccount } from '../src/gamma/wallet/join-shell.js'
import type { ServiceCode } from '../src/gamma/service.js'
import {
  alreadySharedText,
  claimSharedText,
  decide,
  decideClaim,
  EMPTY_ENTRY,
  FAULT,
  FIRST_JOIN,
  joinFault,
  JOINED_AGAIN,
  REPLACED_NO_TERMINAL,
  BLOCKED_TEXT,
  SAY,
  TWO_WALLETS,
  type JoinEntry,
  type ServerView,
} from '../src/gamma/wallet/join.js'

// Real keys and signatures: 5 seconds are too few on a busy machine.
vi.setConfig({ testTimeout: 30_000 })

const endpoint = 'https://mcp.chain-insights.ai/'
let home: string
let previous: string | undefined

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'cia-join-'))
  previous = process.env['HOME']
  process.env['HOME'] = home
})
afterEach(async () => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  process.env['HOME'] = previous
  await rm(home, { recursive: true, force: true })
})
// The Bittensor library loads once, for seconds on a busy machine.
beforeAll(async () => {
  await import('../src/gamma/wallet/vault.js')
  await (await import('../src/wallet/recovery.js')).newPhraseWallet()
}, 60_000)

const B = '0x' + 'b1'.repeat(20)
const VECTOR_OTHER = CURRENT_PUBLISHER
// Fixed addresses for the claim text vector: the two keys of the 24-word test vector of wallet-phrase.test.ts.
const VECTOR_OWNER = '5G6yAySYX1KHQgZYkgMYZGc5GS23W7wkCRaL1SWUJEHxmRia'
const VECTOR_PAYER = '5CQ9Rr1Enitt3okQGNjtgni5RhdhMpupHaofVfY5ARpq324h'
const OLD = '0x' + 'a1'.repeat(20)
const OTHER = '0x' + 'c1'.repeat(20)
// A web key is a kind and an address. The decision knows nothing else of it.
const key = (address: string, kind = 'base') => ({ kind, address })

it('decides every command in one table, and names each fault on its own', async () => {
  const entry = (e: Partial<JoinEntry>): JoinEntry => ({ ...EMPTY_ENTRY, ...e })
  const shared = (wallet: string): ServerView => ({ kind: 'shared', key: key(wallet) })
  const alone: ServerView = { kind: 'alone' }
  const none: ServerView = { kind: 'no_payment_yet' }
  const now = 2_000_000_000
  const day = 24 * 3600
  const use = (server: ServerView, e: JoinEntry, more: Partial<{ key: ReturnType<typeof key> | null; terminal: boolean; mayAsk: boolean }> = {}) =>
    decide({ mode: 'use', server, entry: e, key: key(B), terminal: true, mayAsk: true, now, ...more })
  const replace = (server: ServerView, e: JoinEntry, more: Partial<{ key: ReturnType<typeof key> | null; terminal: boolean }> = {}) =>
    decide({ mode: 'replace', server, entry: e, key: key(B), terminal: true, mayAsk: true, now, ...more })
  const join = (from: string | null, ask: 'replaced' | 'unknown' | 'known' | null = null, again = false) => ({ kind: 'join', from: from && key(from), again, ask })
  const rows: Array<[string, ReturnType<typeof decide>, unknown]> = [
    // credits status, on, buy, wallet backup
    ['use: piped or run by an agent: no join, no line', use(alone, EMPTY_ENTRY, { terminal: false }), { kind: 'nothing', remember: false }],
    ['use: no web key', use(alone, EMPTY_ENTRY, { key: null }), { kind: 'nothing', remember: false }],
    ['use: the service joins this key: keep it', use(shared(B), EMPTY_ENTRY), { kind: 'nothing', remember: true }],
    ['use 3: the service joins a key replaced here: one typed yes names both', use(shared(OLD), entry({ replaced: [key(OLD)] })), join(OLD, 'known')],
    ['use 3: the service joins the key this device joined last: the same yes', use(shared(OLD), entry({ joined: key(OLD) })), join(OLD, 'known')],
    ['use 3: no question may be asked here: one line names `cia credits status`', use(shared(OLD), entry({ replaced: [key(OLD)] }), { mayAsk: false }), { kind: 'later', from: key(OLD) }],
    ['use 3: no join shown, the record owes one: the same yes', use(alone, entry({ joined: key(OLD), replaced: [key(OLD)] })), join(OLD, 'known')],
    ['use 3: owed, and no question here', use(none, entry({ joined: key(OLD), replaced: [key(OLD)] }), { mayAsk: false }), { kind: 'later', from: key(OLD) }],
    ['use 4: a key this device does not know: change nothing, name it', use(shared(OTHER), entry({ joined: key(B) })), { kind: 'foreign', other: key(OTHER) }],
    ['use 5: the first join, no other key anywhere: no question', use(alone, EMPTY_ENTRY), join(null)],
    ['use 5: no ledger row for this key: join, then sign in again', use(none, EMPTY_ENTRY), join(null)],
    ['use: the join of this device ended: join again once', use(alone, entry({ joined: key(B) })), join(null, null, true)],
    ['use: it ended again within 7 days: stop, another wallet uses this key', use(alone, entry({ joined: key(B), ended: 1, ended_at: now - day })), { kind: 'stop', say: 'two_wallets', twice: true }],
    ['use: and stays stopped', use(none, entry({ joined: key(B), ended: 2, ended_at: now - day })), { kind: 'stop', say: 'two_wallets', twice: false }],
    ['use: an end 8 days after the last one is a first end again', use(alone, entry({ joined: key(B), ended: 2, ended_at: now - 8 * day })), join(null, null, true)],
    ['use: a replaced key put back asks', use(alone, entry({ replaced: [key(B)] })), join(null, 'replaced')],
    ['use: a replaced key put back, no question here', use(alone, entry({ replaced: [key(B)] }), { mayAsk: false }), { kind: 'stop', say: 'replaced', twice: false }],
    ['use: the same address of another kind of key is another key', use(alone, entry({ replaced: [key(B, 'other')] })), join(null)],
    // wallet import --force, wallet restore, wallet create with the same payment key
    ['replace: the service joins the new key already', replace(shared(B), entry({ replaced: [key(OLD)] })), { kind: 'done', from: null }],
    ['replace 2: the old key, in a terminal: move it, no question', replace(shared(OLD), entry({ replaced: [key(OLD)] })), join(OLD)],
    ['replace 2: no join shown, the record knows one of the old key: move it anyway', replace(alone, entry({ joined: key(OLD), replaced: [key(OLD)] })), join(OLD)],
    ['replace: a key unknown here, in a terminal: one typed yes', replace(shared(OTHER), entry({ replaced: [key(OLD)] })), join(OTHER, 'unknown')],
    ['replace: a key replaced before comes back: one typed yes', replace(shared(OLD), entry({ replaced: [key(OLD), key(B)] })), join(OLD, 'replaced')],
    ['replace: no join anywhere: the first join of the new key', replace(alone, entry({ replaced: [key(OLD)] })), join(null)],
    ['replace 1: no terminal, an old join shown: not done, never a move', replace(shared(OLD), entry({ replaced: [key(OLD)] }), { terminal: false }), { kind: 'not_done', from: key(OLD) }],
    ['replace 1: no terminal, an unknown key shown: not done', replace(shared(OTHER), entry({ replaced: [key(OLD)] }), { terminal: false }), { kind: 'not_done', from: key(OTHER) }],
    ['replace 1: no terminal, an owed join in the record: not done', replace(alone, entry({ joined: key(OLD), replaced: [key(OLD)] }), { terminal: false }), { kind: 'not_done', from: key(OLD) }],
    ['replace 1: no terminal, nothing known: not checked, never a first join', replace(alone, entry({ replaced: [key(OLD)] }), { terminal: false }), { kind: 'unchecked' }],
    ['replace 1: no terminal, the new key joined already: done', replace(shared(B), EMPTY_ENTRY, { terminal: false }), { kind: 'done', from: null }],
    ['replace: no web key', replace(alone, EMPTY_ENTRY, { key: null }), { kind: 'nothing', remember: false }],
  ]
  for (const [name, got, expected] of rows) expect(got, name).toEqual(expected)

  const refusal = (code: ServiceCode | null, status: number, retryAfter: number | null = null) => ({ code, status, retryAfter })
  const faults: Array<[Parameters<typeof joinFault>[0], ReturnType<typeof joinFault>]> = [
    [refusal('no_payment_yet', 404), 'quiet'],
    [refusal('closed', 503), 'closed'],
    [refusal(null, 404), 'quiet'],
    // The service sends 60 seconds for this minute and for 5 a day: it cannot be told apart.
    [refusal('rate_limited', 429, 60), 'limit_later'],
    [refusal('rate_limited', 429, 20 * 3600), 'limit_tomorrow'],
    [refusal('sign_in_required', 401), 'clock'],
    [refusal('unavailable', 503), 'no_answer'],
    ['lost', 'no_answer'],
    [refusal('request_conflict', 409), 'refused'],
    // Shared with another Bittensor wallet on the web page: its own line, with the address.
    [{ ...refusal('already_shared', 409), address: CURRENT_PUBLISHER }, 'already_shared'],
    [refusal('already_shared', 409), 'refused'],
    // A code this cia does not know reads as none: a plain refusal.
    [refusal(null, 409), 'refused'],
  ]
  for (const [reply, fault] of faults) expect(joinFault(reply)).toBe(fault)

  // The claim of the wallet's own 5… address: sent only when the service knows claims and does not show it.
  const me = '5' + 'A'.repeat(47)
  const claims: Array<[string, Parameters<typeof decideClaim>[0], ReturnType<typeof decideClaim>]> = [
    ['an older server sends no field: nothing', { view: { kind: 'credit', claimed: undefined }, owner: me, terminal: true, testKey: false }, 'nothing'],
    ['the service shows this wallet already: nothing', { view: { kind: 'credit', claimed: me }, owner: me, terminal: true, testKey: false }, 'nothing'],
    ['the service shows none: send', { view: { kind: 'credit', claimed: null }, owner: me, terminal: true, testKey: false }, 'send'],
    ['the service shows another 5… address: send, the service decides', { view: { kind: 'credit', claimed: VECTOR_OTHER }, owner: me, terminal: true, testKey: false }, 'send'],
    ['paid only on the web, no ledger row: send as the second try', { view: { kind: 'no_payment_yet' }, owner: me, terminal: true, testKey: false }, 'send'],
    ['another refusal: nothing', { view: { kind: 'other' }, owner: me, terminal: true, testKey: false }, 'nothing'],
    ['piped or run by an agent: nothing', { view: { kind: 'credit', claimed: null }, owner: me, terminal: false, testKey: false }, 'nothing'],
    ['a test key: nothing', { view: { kind: 'credit', claimed: null }, owner: me, terminal: true, testKey: true }, 'nothing'],
  ]
  for (const [name, input, expected] of claims) expect(decideClaim(input), name).toBe(expected)
  expect(claimSharedText(VECTOR_OTHER)).toBe('This wallet already shares credit with ' + VECTOR_OTHER + ', so cia changed nothing.')
  expect(alreadySharedText(B)).toBe('This wallet already shares credit with ' + B + '. End that on the web page first, or replace the Base key with `cia wallet import - --force`.')
  expect(FAULT.limit_later).toBe('Your Base key does not use this credit yet: Chain Insights is limiting requests now. Run `cia credits status` later.')
  expect(FAULT.clock).toContain('Check the clock of this computer')
  expect(SAY).toEqual({ first: FIRST_JOIN, again: JOINED_AGAIN, two_wallets: TWO_WALLETS, replaced: REPLACED_NO_TERMINAL })
  for (const text of [...Object.values(SAY), ...Object.values(FAULT)]) expect(text).not.toMatch(/link/i)

  // `wallet backup` waits at most 3 seconds, and every request inside it ends then.
  const { BACKUP_WAIT_MS, within } = await import('../src/gamma/wallet/join-shell.js')
  const { request, withDeadline } = await import('../src/gamma/service.js')
  expect(BACKUP_WAIT_MS).toBe(3_000)
  expect(await within(new Promise(() => undefined), 20)).toBe('late')
  const hang: typeof fetch = (_input, init) => new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('aborted'))))
  await expect(withDeadline(20, () => request('https://mcp.chain-insights.ai/gamma/config', {}, hang))).rejects.toThrow('Could not reach Chain Insights')
})

// The passphrase wallet runs scrypt: seconds on a busy machine.
it('signs the one text with the Base key and the request with the payment key, byte for byte, also for a wallet behind a passphrase', { timeout: 30_000 }, async () => {
  const { createWallet, withSigner } = await import('../src/gamma/wallet/vault.js')
  const { signedPost } = await import('../src/gamma/wallet/device.js')
  const { linkText, sendLink } = await import('../src/gamma/wallet/link.js')
  // An older wallet behind a passphrase signs inside the command that unlocked it.
  const password = randomBytes(22).toString('hex')
  const wallet = await createWallet(password)
  const base = privateKeyToAccount(generatePrivateKey())
  const payer = wallet.payer.address
  const sent: Request[] = []
  const ports = (body: unknown) => ({
    base,
    payer,
    now: () => 1_798_020_000,
    number: () => '0123456789abcdef0123456789abcdef',
    signPayer: (path: '/gamma/link', bytes: string) =>
      withSigner(wallet, password, 'payer', async (signer) => signedPost(signer, path, bytes, CURRENT_PUBLISHER)),
    send: async (request: Request) => {
      sent.push(request)
      return { ok: true as const, date: null, body }
    },
  })
  expect(await sendLink(ports({ wallet: base.address.toLowerCase(), hotkey: payer, linked_at: '2026-12-23T10:00:00Z' }))).toEqual({ ok: true })
  const request = sent[0]
  const bytes = await request.text()
  const body = JSON.parse(bytes)
  expect(Object.keys(body)).toEqual(['text', 'evm_signature'])
  const expected =
    'Chain Insights: share prepaid credit\n' +
    '\n' +
    'No website will ever ask you to sign this. cia signs it for you.\n' +
    'If a website shows you this text, refuse it: it wants to use up your credit.\n' +
    '\n' +
    'Both wallets below will share their prepaid credit. Each wallet alone can use up all of it.\n' +
    '\n' +
    'Site: https://mcp.chain-insights.ai\n' +
    'Base wallet: ' + base.address + '\n' +
    'Bittensor wallet: ' + payer + '\n' +
    'Valid until: 2026-12-23T10:04:00Z\n' +
    'Number: 0123456789abcdef0123456789abcdef\n' +
    'Text: chain-insights-shared-credit/1'
  expect(body.text).toBe(expected)
  expect(linkText({ site: 'https://mcp.chain-insights.ai', base: base.address.toLowerCase(), bittensor: payer, until: 1_798_020_240, number: '0123456789abcdef0123456789abcdef' })).toBe(expected)
  expect(await verifyMessage({ address: base.address, message: expected, signature: body.evm_signature })).toBe(true)
  expect(await verifyMessage({ address: base.address, message: expected + '\n', signature: body.evm_signature })).toBe(false)
  expect(request.url).toBe('https://mcp.chain-insights.ai/gamma/link')
  expect(request.headers.get('X-Bittensor-Receiver')).toBe(CURRENT_PUBLISHER)
  const message = ['btauth/1', 'sr25519', 'POST', '/gamma/link', createHash('sha256').update(bytes).digest('hex'), request.headers.get('X-Bittensor-Nonce'), payer, CURRENT_PUBLISHER].join('\n')
  const signature = Buffer.from(request.headers.get('X-Bittensor-Signature')!.slice(2), 'hex')
  expect(sr25519Verify(Buffer.from(message), signature, decodeAddress(payer))).toBe(true)
  expect(sr25519Verify(Buffer.from(message.replace('/gamma/link', '/gamma/device')), signature, decodeAddress(payer))).toBe(false)
  // A confirmation for other wallets is refused; a refusal is an answer, not an error.
  await expect(sendLink(ports({ wallet: OTHER, hotkey: payer, linked_at: '2026-12-23T10:00:00Z' }))).rejects.toThrow('other wallets')
  const refused = { ...ports(null), send: async () => ({ ok: false as const, status: 503, code: 'closed' as const, retryAfter: null }) }
  expect(await sendLink(refused)).toMatchObject({ ok: false, code: 'closed' })

  // The claim: the owner key signs the bare text, the payment key signs the request over /gamma/claim.
  const { claimText, sendClaim } = await import('../src/gamma/wallet/link.js')
  const owner = wallet.owner.address
  const claimExpected =
    'Chain Insights: this cia key uses the credit of its wallet\n' +
    '\n' +
    'No website will ever ask you to sign this. cia signs it for you.\n' +
    '\n' +
    'Site: https://mcp.chain-insights.ai\n' +
    'TAO wallet: ' + owner + '\n' +
    'cia key: ' + payer + '\n' +
    'Valid until: 2026-12-23T10:04:00Z\n' +
    'Number: 0123456789abcdef0123456789abcdef\n' +
    'Text: chain-insights-claim/1'
  // The fixed vector of the text, with fixed addresses, until the server's shared vector file comes.
  expect(
    claimText({ site: 'https://mcp.chain-insights.ai', owner: VECTOR_OWNER, payer: VECTOR_PAYER, until: 1_798_020_240, number: '0123456789abcdef0123456789abcdef' })
  ).toBe(
    'Chain Insights: this cia key uses the credit of its wallet\n\nNo website will ever ask you to sign this. cia signs it for you.\n\nSite: https://mcp.chain-insights.ai\nTAO wallet: ' +
      VECTOR_OWNER + '\ncia key: ' + VECTOR_PAYER + '\nValid until: 2026-12-23T10:04:00Z\nNumber: 0123456789abcdef0123456789abcdef\nText: chain-insights-claim/1'
  )
  const claimSent: Request[] = []
  const claimPorts = (body: unknown) => ({
    owner,
    payer,
    now: () => 1_798_020_000,
    number: () => '0123456789abcdef0123456789abcdef',
    signOwner: (text: string) =>
      withSigner(wallet, password, 'owner', async (signer) => '0x' + Buffer.from(signer.sign(Buffer.from(text, 'utf8'))).toString('hex')),
    signPayer: (path: '/gamma/claim', bytes: string) =>
      withSigner(wallet, password, 'payer', async (signer) => signedPost(signer, path, bytes, CURRENT_PUBLISHER)),
    send: async (request: Request) => {
      claimSent.push(request)
      return { ok: true as const, date: null, body }
    },
  })
  expect(await sendClaim(claimPorts({ wallet: owner, hotkey: payer, claimed_at: '2026-12-23T10:00:00Z' }))).toEqual({ ok: true })
  const claimBytes = await claimSent[0].text()
  const claimBody = JSON.parse(claimBytes)
  expect(Object.keys(claimBody)).toEqual(['text', 'owner_signature'])
  expect(claimBody.text).toBe(claimExpected)
  expect(claimSent[0].url).toBe('https://mcp.chain-insights.ai/gamma/claim')
  const ownerSignature = Buffer.from(claimBody.owner_signature.slice(2), 'hex')
  expect(sr25519Verify(Buffer.from(claimExpected), ownerSignature, decodeAddress(owner))).toBe(true)
  // The bare text, never the <Bytes> wrap a browser wallet makes.
  expect(sr25519Verify(Buffer.from('<Bytes>' + claimExpected + '</Bytes>'), ownerSignature, decodeAddress(owner))).toBe(false)
  const claimMessage = ['btauth/1', 'sr25519', 'POST', '/gamma/claim', createHash('sha256').update(claimBytes).digest('hex'), claimSent[0].headers.get('X-Bittensor-Nonce'), payer, CURRENT_PUBLISHER].join('\n')
  expect(sr25519Verify(Buffer.from(claimMessage), Buffer.from(claimSent[0].headers.get('X-Bittensor-Signature')!.slice(2), 'hex'), decodeAddress(payer))).toBe(true)
  await expect(sendClaim(claimPorts({ wallet: VECTOR_OTHER, hotkey: payer }))).rejects.toThrow('other wallets')
})

it('shows one credit on every screen: every row the sum, usable_usd in JSON, the other JSON fields and Waiting on the own account', async () => {
  const wallet = await makeWallet()
  const payer = wallet.payer.address
  const { parseCredit, hasCredit, screenCredit, usableUsd } = await import('../src/gamma/service.js')
  const { formatWallet, walletSummary } = await import('../src/wallet/balance.js')
  const { creditText } = await import('../src/gamma/wallet/cli.js')
  const session = { hotkey: payer, publisher: CURRENT_PUBLISHER }
  // A server of an earlier release sends no field; without a join it sends null.
  for (const raw of [ownBalance(payer), { ...ownBalance(payer), shared: null }]) {
    expect(parseCredit(session, raw).shared).toBeNull()
    expect(hasCredit(parseCredit(session, raw))).toBe(false)
  }
  // The account of an EVM wallet, as the service books it: an independent vector.
  expect(evmAccount('0x52908400098527886E0F7030069857D2E4169EE7')).toBe('5GrbDzqe7dQnucxoB5i26139Wh4XKAYrNajeHj8DH7nvBrsA')
  // More than one other account of the same owner, with or without a Base wallet joined: one sum.
  const row = (hotkey: string, usd: string) => ({ hotkey, credited_usd: usd, used_usd: '0.00', held_usd: '0.00', remaining_usd: usd, pending_gamma: null })
  const many = (wallet: string | null, accounts = [row(payer, '0.00'), row(evmAccount(B), '1.00'), row(CURRENT_PUBLISHER, '2.00'), row(wallet_.owner.address, '0.50')]) => ({
    wallet, linked_at: wallet ? '2026-12-23T10:00:00Z' : null, remaining_usd: '3.50', held_usd: '0.00', accounts,
  })
  const wallet_ = wallet
  for (const shape of [many(B), many(null)]) {
    const read = parseCredit(session, { ...ownBalance(payer), shared: shape })
    expect(usableUsd(read)).toBe('3.50')
    expect(screenCredit(read)).toMatchObject({ remaining_usd: '3.50', credited_usd: '3.500000000' })
  }
  // `rest`: the sums of the accounts not listed count in every sum; absent means zero.
  const withRest = { ...many(null), remaining_usd: '4.50', held_usd: '0.25', rest: { credited_usd: '1.75', used_usd: '0.50', held_usd: '0.25', remaining_usd: '1.00' } }
  const restRead = parseCredit(session, { ...ownBalance(payer), shared: withRest })
  expect(usableUsd(restRead)).toBe('4.50')
  expect(screenCredit(restRead)).toMatchObject({ remaining_usd: '4.50', held_usd: '0.25', used_usd: '0.500000000', credited_usd: '5.250000000' })
  for (const wrong of [
    { ...withRest, remaining_usd: '3.50' },
    { ...withRest, rest: { ...withRest.rest, used_usd: '0.60' } },
  ])
    expect(() => parseCredit(session, { ...ownBalance(payer), shared: wrong })).toThrow('does not match this wallet')
  // Without a Base wallet joined the join reads `alone`; with one, `shared` with its key.
  const { viewOf } = await import('../src/gamma/wallet/join-shell.js')
  const viewed = (shape: ReturnType<typeof many>) => viewOf({ kind: 'credit', credit: parseCredit(session, { ...ownBalance(payer), shared: shape }), session: {} as never, prepaid: false })
  expect(viewed(many(null))).toEqual({ kind: 'alone' })
  expect(viewed(many(B))).toEqual({ kind: 'shared', key: key(B) })
  for (const wrong of [
    { ...sharedOf(payer, B, '1.00'), remaining_usd: '2.00' },
    { ...sharedOf(payer, B, '1.00'), accounts: [...sharedOf(payer, B, '1.00').accounts].reverse() },
    many(null, [row(payer, '0.00'), row(CURRENT_PUBLISHER, '1.75'), row(CURRENT_PUBLISHER, '1.75')]),
  ])
    expect(() => parseCredit(session, { ...ownBalance(payer), shared: wrong })).toThrow('does not match this wallet')
  // This key: 2.00 credited, 0.50 used, 0.25 held. The Base key: 5.00 left of its own.
  const own = { ...ownBalance(payer), credited_usd: '2.00', used_usd: '0.50', held_usd: '0.25', remaining_usd: '1.25' }
  const both = sharedOf(payer, B, '5.00')
  both.accounts[0] = { ...both.accounts[0], credited_usd: '2.00', used_usd: '0.50', held_usd: '0.25', remaining_usd: '1.25' }
  both.remaining_usd = '6.25'
  both.held_usd = '0.25'
  const credit = parseCredit(session, { ...own, shared: both })
  const native = { wallet_address: wallet.owner.address, tao: '1', gamma: '0', finalized_height: 1 }
  // 3.00 paid and not credited yet: it still waits, judged on the own account.
  const view = walletSummary(undefined, { ...native, total: 3_000_000_000n }, { kind: 'credit', credit, session: {} as never, prepaid: false })
  const text = formatWallet(view, null)
  for (const row of ['Available:   $6.25', 'Used:        $0.50', 'Held:        $0.25', 'Credited:    $7.00', 'Waiting:     $1.00 paid, not credited yet.'])
    expect(text).toContain(row)
  expect(text).not.toMatch(/Shared|Linked|link|cia credits buy/)
  expect(JSON.parse(JSON.stringify(view)).credit).toEqual({
    status: 'active', remaining_usd: '1.25', held_usd: '0.25', used_usd: '0.50', credited_usd: '2.00', pending_gamma: '0.00',
    withdrawable: false, selected: false, usable_usd: '6.25', waiting_usd: '1.00',
  })
  const status = creditText({ kind: 'credit', credit, session: {} as never, prepaid: true }, 0n).join('\n')
  for (const row of ['Available:   $6.25', 'Used:        $0.50', 'Held:        $0.25', 'Credited:    $7.00']) expect(status).toContain(row)
  expect(status).not.toMatch(/Shared|Linked|link/)
  const { creditOf } = await import('../src/gamma/wallet/buy.js')
  // The purchase reads the own credit, so a payment that waits still stops a second one.
  service({ paid: true, joined: B })
  expect((await creditOf({ endpoint, wallet, passphrase: null }, false)).view).toEqual({ kind: 'credited', credited: 0n })
})

it('joins only in a terminal of a command the customer runs: before a second sign-in, never in a renewal, a script or with a test key', async () => {
  const wallet = await makeWallet()
  const payer = wallet.payer.address
  const base = await baseAddress()
  const { readCredit, readGammaAccess } = await import('../src/gamma/session.js')
  const { readCreditAndJoin } = await import('../src/gamma/wallet/join-shell.js')
  const { readJoin } = await import('../src/gamma/wallet/files.js')
  const said: string[] = []
  const io = (terminal = true) => ({ terminal: () => terminal, ask: async () => '', say: (text: string) => void said.push(text) })
  const ctx = (terminal = true) => ({ endpoint, wallet, passphrase: null, io: io(terminal) })
  const walletFile = await readFile(join(home, '.chain-insights', 'wallet.json'), 'utf8')

  // Piped or run by an agent: no join and no line, and the command works as before.
  const piped = service({ paid: true })
  expect(await readCreditAndJoin(ctx(false))).toMatchObject({ kind: 'credit' })
  expect(piped.paths).not.toContain('/gamma/link')
  expect(said).toEqual([])

  // Paid only on the web: no ledger row for this key. Join first, then sign in again.
  // This service knows no claim: one 404, and not a word.
  const fake = service({ paid: false, webPaid: true, claim: { status: 404, body: {} } })
  const read = await readCreditAndJoin(ctx(), true)
  expect(fake.paths).toEqual(['/gamma/config', '/gamma/device', '/gamma/link', '/gamma/claim', '/gamma/config', '/gamma/device', '/gamma/balance'])
  expect(read).toMatchObject({ kind: 'credit', prepaid: true })
  expect(said).toEqual([FIRST_JOIN])
  // The record: its own file beside the Bittensor wallet, mode 600, one entry for the payment key.
  const record = join(home, '.chain-insights', 'bittensor', 'credit-keys.json')
  expect((await stat(record)).mode & 0o777).toBe(0o600)
  expect(JSON.parse(await readFile(record, 'utf8'))).toEqual({ version: 1, keys: { [payer]: { joined: key(base), replaced: [], ended: 0, ended_at: null } } })
  expect(await readFile(join(home, '.chain-insights', 'wallet.json'), 'utf8')).toBe(walletFile)

  // C: the service joins a Base key this device does not know: one line names it, nothing changes.
  said.length = 0
  const foreign = service({ paid: true, joined: OTHER })
  await readCreditAndJoin(ctx())
  expect(foreign.paths).not.toContain('/gamma/link')
  expect(said).toEqual([
    'Your credit is used with Base key ' + getAddress(OTHER) + ', which is not in this wallet. If you do not know that key, run `cia wallet import - --force` with a new Base key from your browser wallet, one you made yourself.',
  ])

  // The silent renewal of the MCP proxy, with no join active: it signs in and sends no join.
  const { readSelection, saveSelection } = await import('../src/gamma/storage.js')
  const selected = await readSelection()
  if (selected?.kind !== 'prepaid') throw new Error('expected prepaid')
  await saveSelection({ kind: 'prepaid', session: { ...selected.session, expires_at: 1 } })
  const renewal = service({ paid: true })
  expect((await readGammaAccess(endpoint)).kind).toBe('active')
  expect(renewal.paths).not.toContain('/gamma/link')
  // A read without the join, as `cia wallet balance` does: no join either.
  const balance = service({ paid: true })
  await readCredit(endpoint, wallet, null)
  expect(balance.paths).not.toContain('/gamma/link')

  // A move from a known old key in the four commands, each line held by a row.
  const owes = (replaced: string[]) =>
    writeFile(join(home, '.chain-insights', 'bittensor', 'credit-keys.json'), JSON.stringify({ version: 1, keys: { [payer]: { joined: null, replaced: replaced.map((a) => key(a)), ended: 0, ended_at: null } } }), { mode: 0o600 })
  const answering = (answer: string, mayAsk = true) => ({
    endpoint, wallet, passphrase: null, mayAsk,
    io: { terminal: () => true, ask: async () => answer, say: (text: string) => void said.push(text) },
  })
  const { knownDeclinedText, knownLaterText } = await import('../src/gamma/wallet/join.js')
  const rows: Array<[string, () => Promise<unknown>, Parameters<typeof service>[0], string[], boolean]> = [
    ['no question may be asked here: one line names `cia credits status`', () => readCreditAndJoin(answering('', false)), { paid: true, joined: OLD }, [knownLaterText(key(OLD))], false],
    ['the person says no: nothing was moved', () => readCreditAndJoin(answering('no')), { paid: true, joined: OLD }, [knownDeclinedText(key(OLD))], false],
    ['yes, and the service is closed: never silence', () => readCreditAndJoin(answering('yes')), { paid: true, joined: OLD, link: { status: 503, body: { error: 'x', code: 'closed' } } }, [knownDeclinedText(key(OLD))], true],
    ['yes, and no payment yet: never silence', () => readCreditAndJoin(answering('yes')), { paid: true, joined: OLD, link: { status: 404, body: { error: 'x', code: 'no_payment_yet' } } }, [knownDeclinedText(key(OLD))], true],
  ]
  for (const [name, run, answer, lines, sent] of rows) {
    await owes([OLD])
    said.length = 0
    const fake = service(answer)
    await run()
    expect(said, name).toEqual(lines)
    expect(fake.paths.includes('/gamma/link'), name).toBe(sent)
  }
  // Only a yes to the put-back question takes a key out of `replaced`; a yes to the move does not.
  await owes([OLD, base])
  said.length = 0
  service({ paid: true, joined: OLD })
  await readCreditAndJoin(answering('yes'))
  expect((await readJoin(payer)).entry.replaced).toEqual([key(OLD), key(base)])
  await owes([base])
  service({ paid: true, joined: null })
  await readCreditAndJoin(answering('yes'))
  expect((await readJoin(payer)).entry.replaced).toEqual([])

  // The claim. An older server shows no `claimed`: nothing is sent, nothing said.
  said.length = 0
  const older = service({ paid: true, joined: base })
  await readCreditAndJoin(ctx())
  expect(older.paths).not.toContain('/gamma/claim')
  // It shows this wallet already: nothing. It shows none: sent once, read again, not a word.
  const own = service({ paid: true, joined: base, claimed: wallet.owner.address })
  await readCreditAndJoin(ctx())
  expect(own.paths).not.toContain('/gamma/claim')
  const none = service({ paid: true, joined: base, claimed: null })
  await readCreditAndJoin(ctx())
  expect(none.paths.filter((path) => path === '/gamma/claim')).toHaveLength(1)
  expect(none.paths.at(-1)).toBe('/gamma/balance')
  expect(said).toEqual([])
  // Piped: no claim either.
  const pipedClaim = service({ paid: true, joined: base, claimed: null })
  await readCreditAndJoin(ctx(false))
  expect(pipedClaim.paths).not.toContain('/gamma/claim')
  // Paid only on the web with the 5… address: the Base key's join finds no payment, the claim is the second try.
  const webOnly = service({ paid: false, link: { status: 404, body: { error: 'no', code: 'no_payment_yet' } }, claimPays: true })
  expect(await readCreditAndJoin(ctx())).toMatchObject({ kind: 'credit' })
  expect(webOnly.paths).toEqual(['/gamma/config', '/gamma/device', '/gamma/link', '/gamma/claim', '/gamma/config', '/gamma/device', '/gamma/balance'])
  // Paid with both addresses, then restored here: the join gives a ledger row, and the claim follows
  // in the same command. The first screen shows the whole sum.
  const both = service({ paid: false, webPaid: true, claimed: null })
  expect(await readCreditAndJoin(ctx())).toMatchObject({ kind: 'credit', credit: { claimed: wallet.owner.address } })
  expect(both.paths.filter((path) => path === '/gamma/link' || path === '/gamma/claim')).toEqual(['/gamma/link', '/gamma/claim'])
  // Refusals: already shared names the address; a missing route is quiet.
  said.length = 0
  service({ paid: true, joined: base, claimed: null, claim: { status: 409, body: { error: 'x', code: 'already_shared', address: VECTOR_OTHER } } })
  await readCreditAndJoin(ctx())
  expect(said).toEqual(['This wallet already shares credit with ' + VECTOR_OTHER + ', so cia changed nothing.'])
  said.length = 0
  service({ paid: true, joined: base, claimed: null, claim: { status: 404, body: {} } })
  await readCreditAndJoin(ctx())
  expect(said).toEqual([])
  service({ paid: true, joined: base, claimed: null, claim: 'lost' })
  await readCreditAndJoin(ctx())
  expect(said).toEqual(['The credit of your Bittensor wallet ' + wallet.owner.address + ' does not count in cia yet. Chain Insights did not answer. Run `cia credits status` later.'])

  // A test key set with `cia debug on`: never joined, never claimed.
  const { saveConfig } = await import('../src/config/index.js')
  await saveConfig({ graphMcpMode: 'debug', graphMcpAuthToken: 'test-token' })
  const test = service({ paid: true, claimed: null })
  await readCreditAndJoin(ctx())
  expect(test.paths).not.toContain('/gamma/link')
  expect(test.paths).not.toContain('/gamma/claim')
  expect((await readJoin(payer)).entry.joined).toEqual(key(base))
  // The settings are kept in memory for the process: back to paid queries.
  await saveConfig({ graphMcpMode: 'paid', graphMcpAuthToken: '' })
})

it('joins again once after an end, stops within 7 days; a fault is quiet or one line; a changed wallet stops the send; a broken record is set aside', async () => {
  const wallet = await makeWallet()
  const payer = wallet.payer.address
  const base = await baseAddress()
  const { readCreditAndJoin } = await import('../src/gamma/wallet/join-shell.js')
  const { readJoin } = await import('../src/gamma/wallet/files.js')
  const said: string[] = []
  let clock = 2_000_000_000
  const ctx = (more: object = {}) => ({ endpoint, wallet, passphrase: null, now: () => clock, io: { terminal: () => true, ask: async () => '', say: (text: string) => void said.push(text) }, ...more })
  const status = (more: object = {}) => readCreditAndJoin(ctx(more))

  // A broken record is kept beside, one line says so, and a new one starts.
  const dir = join(home, '.chain-insights', 'bittensor')
  await writeFile(join(dir, 'credit-keys.json'), '{"version": 9', { mode: 0o600 })
  service({ paid: true })
  expect(await status()).toMatchObject({ kind: 'credit' })
  const kept = (await readdir(dir)).filter((name) => name.startsWith('credit-keys.json.broken-'))
  expect(kept).toHaveLength(1)
  expect(said).toEqual(['The record of which Base key uses your credit could not be read. It is kept as ' + kept[0] + ', and a new one starts.', FIRST_JOIN])
  expect((await readJoin(payer)).entry).toEqual({ joined: key(base), replaced: [], ended: 0, ended_at: null })

  // Another cia wallet took this Base key: joined again once and said; the second end within 7 days stops.
  said.length = 0
  service({ paid: true })
  await status()
  expect(said).toEqual([JOINED_AGAIN])
  expect((await readJoin(payer)).entry).toMatchObject({ ended: 1, ended_at: clock })
  said.length = 0
  clock += 24 * 3600
  const second = service({ paid: true })
  expect(await status()).toMatchObject({ kind: 'credit' })
  expect(second.paths).not.toContain('/gamma/link')
  expect(said).toEqual([TWO_WALLETS])
  // A week later an end is a first end again (a restore of the ledger, not another wallet).
  said.length = 0
  clock += 8 * 24 * 3600
  service({ paid: true })
  await status()
  expect(said).toEqual([JOINED_AGAIN])

  // A record of a newer cia, or one that cannot be read now: kept as it is, nothing joined, one line.
  for (const [content, mode, line] of [
    [JSON.stringify({ version: 2, keys: {} }), 0o600, BLOCKED_TEXT.newer],
    ['{"version": 1, "keys": {}}', 0o644, BLOCKED_TEXT.unreadable],
  ] as const) {
    const file = join(dir, 'credit-keys.json')
    await writeFile(file, content, { mode })
    await chmod(file, mode)
    said.length = 0
    const blocked = service({ paid: true })
    await status()
    expect(said).toEqual([line])
    expect(blocked.paths).not.toContain('/gamma/link')
    expect(await readFile(file, 'utf8')).toBe(content)
    await rm(file)
  }

  // Between the decision and the send the wallet file names another Base key: nothing is sent.
  await writeFile(join(dir, 'credit-keys.json'), 'not json', { mode: 0o600 })
  said.length = 0
  const changed = service({ paid: true })
  const stranger = privateKeyToAccount(generatePrivateKey())
  await status({ base: async () => stranger })
  expect(changed.paths).not.toContain('/gamma/link')
  expect(said.at(-1)).toBe(FAULT.changed)

  // Faults on a fresh entry: closed and no payment are quiet; a limit, the clock or no answer one line each.
  for (const [link, line] of [
    [{ status: 503, body: { error: 'closed', code: 'closed' } }, null],
    [{ status: 404, body: { error: 'no', code: 'no_payment_yet' } }, null],
    [{ status: 429, body: { error: 'slow', code: 'rate_limited' } }, FAULT.limit_later],
    [{ status: 401, body: { error: 'clock', code: 'sign_in_required' } }, FAULT.clock],
    ['lost', FAULT.no_answer],
    [
      { status: 409, body: { error: 'shared', code: 'already_shared', address: CURRENT_PUBLISHER } },
      'This wallet already shares credit with ' + CURRENT_PUBLISHER + '. End that on the web page first, or replace the Base key with `cia wallet import - --force`.',
    ],
    // A refusal code of a later server: one plain line, nothing joined, the command goes on.
    [{ status: 409, body: { error: 'new', code: 'something_new' } }, FAULT.refused],
  ] as const) {
    await writeFile(join(dir, 'credit-keys.json'), 'not json', { mode: 0o600 })
    said.length = 0
    const sent = service({ paid: true, link })
    expect(await status()).toMatchObject({ kind: 'credit' })
    expect(said.filter((text) => !text.startsWith('The record of'))).toEqual(line === null ? [] : [line])
    // Never tried twice in one command, and nothing is written as joined.
    expect(sent.paths.filter((path) => path === '/gamma/link')).toHaveLength(1)
    expect((await readJoin(payer)).entry.joined).toBeNull()
  }
})

it('the command that replaces the Base key finishes the move in the same command and prints exactly one result', async () => {
  const wallet = await makeWallet()
  const payer = wallet.payer.address
  const old = await baseAddress()
  const { setWalletPrivateKey } = await import('../src/wallet/index.js')
  const { moveJoin } = await import('../src/gamma/wallet/join-shell.js')
  const { readJoin } = await import('../src/gamma/wallet/files.js')
  const printed: string[] = []
  const print = (text: string) => void printed.push(text)
  const command = 'cia wallet import - --force'
  const terminal = (answer = '') => ({ terminal: () => true, ask: async () => answer, say: print })
  const piped = { terminal: () => false, ask: async () => '', say: print }
  const replace = async (key: string) => {
    let held: string | null = null
    await setWalletPrivateKey(key, { force: true, replacing: (value) => void (held = value) })
    return held as string | null
  }
  const move = async (privateKey: `0x${string}`, io = terminal()) => {
    printed.length = 0
    await moveJoin({ previous: await replace(privateKey), command, print, io })
    return printed
  }
  const DONE_TAIL = 'An investigation that is already running with the old key can still finish.'

  // Offline the key change works: Not checked, and the old key is remembered.
  const first = generatePrivateKey()
  const next = privateKeyToAccount(first).address
  vi.stubGlobal('fetch', async () => {
    throw new TypeError('offline')
  })
  expect(await move(first)).toEqual([
    'Not checked: Chain Insights did not answer. If the old Base key ' + getAddress(old) + ' used your credit, it still can. Run `cia wallet import - --force` again.',
  ])
  expect(await baseAddress()).toBe(next.toLowerCase())
  expect((await readJoin(payer)).entry.replaced).toEqual([key(old)])

  // The link went through, but the service still names the old key: Not done.
  service({ paid: true, joined: old, sticky: true })
  expect(await move(first)).toEqual(['Not done: the old Base key ' + getAddress(old) + ' can still use your credit. Run `cia wallet import - --force` again.'])

  // Online with the same key (A): Done after a second read that names the new key, and what stays.
  const fake = service({ paid: true, joined: old, oldKeeps: '1.20' })
  expect(await move(first)).toEqual([
    'Done: the new Base key ' + next + ' uses your credit. The old key ' + getAddress(old) + ' no longer does.\n' + DONE_TAIL + '\n$1.20 that the old key bought itself stays with it.',
  ])
  expect(fake.paths.filter((path) => path === '/gamma/balance')).toHaveLength(2)
  expect((await readJoin(payer)).entry).toMatchObject({ joined: key(next.toLowerCase()), replaced: [key(old)] })

  // Run once more: the service joins the new key already.
  service({ paid: true, joined: next.toLowerCase() })
  expect(await move(first)).toEqual(['Done: the new Base key ' + next + ' uses your credit.\n' + DONE_TAIL + '\nCredit the old key bought itself stays with it.'])

  // The service refuses: Not done.
  const second = generatePrivateKey()
  service({ paid: true, joined: next.toLowerCase(), link: { status: 503, body: { error: 'x', code: 'unavailable' } } })
  expect(await move(second)).toEqual(['Not done: the old Base key ' + next + ' can still use your credit. Run `cia wallet import - --force` again.'])

  // Drain or a closed web: no join shown, the record owes the move of a replaced key: tried anyway.
  printed.length = 0
  const drained = service({ paid: true, joined: null })
  await writeFile(join(home, '.chain-insights', 'bittensor', 'credit-keys.json'), JSON.stringify({ version: 1, keys: { [payer]: { joined: key(next.toLowerCase()), replaced: [key(old), key(next.toLowerCase())], ended: 0, ended_at: null } } }), { mode: 0o600 })
  await moveJoin({ previous: next, command, print, io: terminal() })
  expect(drained.paths).toContain('/gamma/link')
  expect(printed[0]).toMatch(/^Done: the new Base key /)

  // Without a terminal nothing ever moves: an old join shown gives Not done, nothing known gives Not checked.
  const stranger = '0x' + 'd1'.repeat(20)
  const noMove = service({ paid: true, joined: stranger })
  expect(await move(second, piped)).toEqual([
    'Not done: the old Base key ' + getAddress(stranger) + ' can still use your credit. Run `cia credits status` in a terminal.',
  ])
  expect(noMove.paths).not.toContain('/gamma/link')
  service({ paid: true, joined: stranger })
  expect((await move(second, terminal('yes')))[0]).toMatch(/^Done: the new Base key /)

  // The leaked key comes back from a backup: not without a typed yes; with it, Done.
  const back = service({ paid: true, joined: privateKeyToAccount(second).address.toLowerCase() })
  expect(await move(oldKey, piped)).toEqual(['Not done: the old Base key ' + getAddress(privateKeyToAccount(second).address) + ' can still use your credit. Run `cia credits status` in a terminal.'])
  expect(back.paths).not.toContain('/gamma/link')
  service({ paid: true, joined: privateKeyToAccount(second).address.toLowerCase() })
  expect((await move(oldKey, terminal('yes')))[0]).toMatch(/^Done: the new Base key /)
  expect((await readJoin(payer)).entry.replaced).not.toContainEqual(key(old))

  // An import without a terminal and no old join known: Not checked, and never a first join.
  await writeFile(join(home, '.chain-insights', 'bittensor', 'credit-keys.json'), 'not json', { mode: 0o600 })
  const unseen = service({ paid: true, joined: null })
  expect((await move(generatePrivateKey(), piped)).filter((text) => !text.startsWith('The record of'))).toEqual([
    'Not checked: this command did not run in a terminal, so cia moved nothing. If the old Base key used your credit, it still can. Run `cia credits status` in a terminal.',
  ])
  expect(unseen.paths).not.toContain('/gamma/link')

  // A record of a newer cia: left alone, and the replacing command says why it checked nothing.
  const record = join(home, '.chain-insights', 'bittensor', 'credit-keys.json')
  await writeFile(record, JSON.stringify({ version: 2, keys: {} }), { mode: 0o600 })
  service({ paid: true, joined: null })
  const newer = await move(generatePrivateKey())
  expect(newer).toHaveLength(1)
  expect(newer[0]).toMatch(/^Not checked: The record of which Base key uses your credit was written by a newer cia\. Run `cia update`\. If the old Base key /)
  expect(await readFile(record, 'utf8')).toBe(JSON.stringify({ version: 2, keys: {} }))

  // No join anywhere: the first join of the new key there, and the old key had no credit.
  await writeFile(join(home, '.chain-insights', 'bittensor', 'credit-keys.json'), 'not json', { mode: 0o600 })
  service({ paid: true, joined: null })
  const fresh = await move(generatePrivateKey())
  expect(fresh.filter((text) => !text.startsWith('The record of'))).toEqual(['No credit was used with the old key.', FIRST_JOIN])

  // No old join known and the join refused: "No credit was used" only when the service said so.
  const unchecked = (why: string) => 'Not checked: ' + why + ' If the old Base key used your credit, it still can. Run `cia wallet import - --force` again.'
  const refusals: Array<[Answer, string]> = [
    [{ status: 404, body: { error: 'no', code: 'no_payment_yet' } }, 'No credit was used with the old key.'],
    [{ status: 503, body: { error: 'closed', code: 'closed' } }, 'The web app is closed now, so cia could not check whether the old Base key used your credit. Run `cia credits status` when it is open.'],
    [{ status: 429, body: { error: 'slow', code: 'rate_limited' } }, unchecked('Chain Insights is limiting requests now.')],
    [{ status: 401, body: { error: 'clock', code: 'sign_in_required' } }, unchecked('Chain Insights did not accept the signatures. Check the clock of this computer.')],
    [{ status: 409, body: { error: 'x', code: 'request_conflict' } }, unchecked('Chain Insights refused it.')],
    ['lost', unchecked('Chain Insights did not answer.')],
  ]
  for (const [link, line] of refusals) {
    await writeFile(join(home, '.chain-insights', 'bittensor', 'credit-keys.json'), 'not json', { mode: 0o600 })
    service({ paid: true, joined: null, link })
    expect((await move(generatePrivateKey())).filter((text) => !text.startsWith('The record of')), JSON.stringify(link)).toEqual([line])
  }
  // Another endpoint, or a test key: nothing can be checked, and the line says why.
  const { saveConfig } = await import('../src/config/index.js')
  const { DEFAULT_GRAPH_MCP_ENDPOINT } = await import('../src/config/mcp-endpoint.js')
  const nothingSent = service({ paid: true, joined: null })
  await saveConfig({ graphMcpEndpoint: 'https://graph.example.org/mcp' })
  expect(await move(generatePrivateKey())).toEqual([
    'Not checked: this device uses another Chain Insights endpoint, so cia could not check whether the old Base key used your credit. Run `cia config reset`, then `cia credits status`.',
  ])
  await saveConfig({ graphMcpEndpoint: DEFAULT_GRAPH_MCP_ENDPOINT, graphMcpMode: 'debug', graphMcpAuthToken: 'test-token' })
  expect(await move(generatePrivateKey())).toEqual([
    'Not checked: this device uses a test key, so cia could not check whether the old Base key used your credit. Run `cia debug off`, then `cia credits status`.',
  ])
  await saveConfig({ graphMcpMode: 'paid', graphMcpAuthToken: '' })
  expect(nothingSent.paths).toEqual([])

  // The record cannot be written: Not done.
  const dir = join(home, '.chain-insights', 'bittensor')
  service({ paid: true, joined: null })
  await chmod(dir, 0o500)
  try {
    const locked = await move(generatePrivateKey())
    expect(locked).toHaveLength(1)
    expect(locked[0]).toMatch(/^Not done: the old Base key /)
  } finally {
    await chmod(dir, 0o700)
  }

  // The same Base key again, with nothing owed: nothing to say.
  await rm(join(home, '.chain-insights', 'bittensor', 'credit-keys.json'), { force: true })
  const same = JSON.parse(await readFile(join(home, '.chain-insights', 'wallet.json'), 'utf8')).paymentKey
  service({ paid: true, joined: null })
  expect(await move(same)).toEqual([])

  // A wallet with a Base key only, as a USDC customer has: nothing about credit.
  const usdcHome = await mkdtemp(join(tmpdir(), 'cia-join-usdc-'))
  process.env['HOME'] = usdcHome
  try {
    await setWalletPrivateKey(generatePrivateKey())
    expect(await move(generatePrivateKey())).toEqual([])
  } finally {
    process.env['HOME'] = home
    await rm(usdcHome, { recursive: true, force: true })
  }
})

let oldKey: `0x${string}`

/** A wallet with both keys in the throwaway home. */
async function makeWallet() {
  const { spendingWallet } = await import('../src/wallet/recovery.js')
  const { publishWallet, readWallet, withWalletChange } = await import('../src/gamma/wallet/files.js')
  oldKey = keccak256(toHex('join base ' + home))
  await withWalletChange('changed', async (state) => publishWallet(await spendingWallet(oldKey, keccak256(toHex('join tao ' + home))), state))
  return (await readWallet())!
}

async function baseAddress() {
  const { paymentAccount } = await import('../src/wallet/free-key-link.js')
  return (await paymentAccount()).address.toLowerCase()
}

function ownBalance(payer: string) {
  return { ...FINNEY, hotkey: payer, publisher: CURRENT_PUBLISHER, current_publisher: CURRENT_PUBLISHER, credited_usd: '0.00', used_usd: '0.00', held_usd: '0.00', remaining_usd: '0.00', pending_gamma: '0.00', finalized_height: 1, accepting_payments: true, queries_enabled: true, withdrawable: false }
}

/** This key never paid; the Base key's own account holds `usd`. */
function sharedOf(payer: string, wallet: string, usd: string) {
  return {
    wallet,
    linked_at: '2026-12-23T10:00:00Z',
    remaining_usd: usd,
    held_usd: '0.00',
    accounts: [
      { hotkey: payer, credited_usd: '0.00', used_usd: '0.00', held_usd: '0.00', remaining_usd: '0.00', pending_gamma: '0.00' },
      // The Base wallet's own account, as the service books it.
      { hotkey: evmAccount(wallet), credited_usd: usd, used_usd: '0.00', held_usd: '0.00', remaining_usd: usd, pending_gamma: null },
    ],
  }
}

type Answer = { status: number; body: unknown } | 'lost'

/**
 * A Chain Insights service behind fetch. `paid`: this key has a ledger row. `webPaid`: a join
 * gives it one. `joined`: the Base address the service joins now; a successful join sets it.
 */
function service(s: {
  paid: boolean
  webPaid?: boolean
  joined?: string | null
  oldKeeps?: string
  link?: Answer
  sticky?: boolean
  /** The `claimed` field: absent from a server that knows no claim. */
  claimed?: string | null
  claim?: Answer
  /** Only the claim gives this key a ledger row: it paid on the web with its 5… address. */
  claimPays?: boolean
}) {
  const paths: string[] = []
  let joined = s.joined ?? null
  let claimed = s.claimed
  let paid = s.paid
  let payer = ''
  vi.stubGlobal('fetch', async (input: Request | string, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    const path = new URL(request.url).pathname
    paths.push(path)
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
    if (path === '/gamma/config')
      return json({ version: 2, method: 'wallet-v1', audience: 'https://mcp.chain-insights.ai', ...FINNEY, publisher: CURRENT_PUBLISHER, previous_publishers: [] })
    if (path === '/gamma/device') {
      if (!paid) return json({ error: 'no payment', code: 'no_payment_yet' }, 404)
      const body = JSON.parse(await request.text())
      payer = body.hotkey
      return json({ ...FINNEY, publisher: CURRENT_PUBLISHER, hotkey: body.hotkey, attempt: body.attempt, expires_at: Math.floor(Date.now() / 1000) + 900 })
    }
    if (path === '/gamma/link') {
      if (s.link === 'lost') throw new TypeError('lost')
      if (s.link) return json(s.link.body, s.link.status)
      const text: string = JSON.parse(await request.text()).text
      const wallet = text.match(/^Base wallet: (0x[0-9a-fA-F]{40})$/m)![1].toLowerCase()
      if (!s.sticky) joined = wallet
      if (s.webPaid) paid = true
      return json({ wallet, hotkey: request.headers.get('X-Bittensor-Hotkey'), linked_at: '2026-12-23T10:00:00Z' })
    }
    if (path === '/gamma/claim') {
      if (s.claim === 'lost') throw new TypeError('lost')
      if (s.claim) return json(s.claim.body, s.claim.status)
      const text: string = JSON.parse(await request.text()).text
      claimed = text.match(/^TAO wallet: (5\w{47})$/m)![1]
      if (s.claimPays) paid = true
      return json({ wallet: claimed, hotkey: request.headers.get('X-Bittensor-Hotkey'), claimed_at: '2026-12-23T10:00:00Z' })
    }
    if (path === '/gamma/balance') {
      return json({
        ...ownBalance(payer),
        shared: joined ? sharedOf(payer, joined, s.oldKeeps ?? '1.00') : null,
        ...(claimed === undefined ? {} : { claimed }),
      })
    }
    return json({}, 404)
  })
  return { paths }
}
