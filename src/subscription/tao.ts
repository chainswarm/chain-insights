import { createHash, randomUUID } from 'node:crypto'
import { link, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { formatUnits } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { z } from 'zod'
import { loadConfig } from '../config/index.js'
import { requireOrdinaryWallet } from '../gamma/transport.js'
import { resolveGraphMcpEndpoint } from '../mcp/client.js'
import { createWalletProofFetch } from '../mcp/wallet-proof.js'
import { assertWalletKeyNotPublic, getWalletAccount } from '../wallet/tools.js'
import { MAX_DAYS_HELD } from './quote.js'

const ss58 = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{48}$/)
const hash = z.string().regex(/^0x[0-9a-f]{64}$/)
const id = z.string().regex(/^[0-9a-f]{32}$/)
const signature = z.string().regex(/^0x[0-9a-fA-F]{128}$/)
const quoteSchema = z.object({
  quote: z.string().min(1).max(8192),
  quote_id: id,
  payer: ss58,
  beneficiary: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  genesis_hash: hash,
  receiver: ss58,
  amount_rao: z.string().regex(/^[1-9][0-9]{0,19}$/),
  issued_at: z.iso.datetime(),
  expires_at: z.iso.datetime(),
  days: z.number().int().min(1).max(MAX_DAYS_HELD),
  consent_message: z.string().max(512),
})
type Quote = z.infer<typeof quoteSchema>
const proofSchema = z.object({
  block_height: z.number().int().nonnegative().max(0xffffffff),
  block_hash: hash,
  event_index: z.number().int().nonnegative().max(0xffffffff),
  receipt_signature: signature,
})
const resultSchema = z.object({
  status: z.enum(['pending', 'credited']),
  grant_id: z.string().max(256).optional(),
})

type Action =
  | { kind: 'buy'; days: number; payer?: string }
  | { kind: 'resume' | 'correct-receipt'; quoteId: string }
type Prompt = (question: string) => Promise<string>
type Post = (path: string, body: unknown) => Promise<Response>

export function consentText(q: Quote): string {
  return ['cia-tao-consent-v1', q.quote_id, q.beneficiary, q.payer].join('\n')
}

export function receiptText(q: Quote, block: string, event: number): string {
  return ['cia-tao-receipt-v1', q.quote_id, block, String(event)].join('\n')
}

export function checkedQuote(
  value: unknown,
  account: string,
  request?: { payer: string; days: number }
): Quote {
  const q = quoteSchema.parse(value)
  if (
    q.beneficiary.toLowerCase() !== account.toLowerCase() ||
    (request && (q.payer !== request.payer || q.days !== request.days)) ||
    q.consent_message !== consentText(q)
  ) {
    throw new Error('The TAO quote does not match the requested purchase.')
  }
  if (Date.parse(q.expires_at) <= Date.parse(q.issued_at))
    throw new Error('Invalid TAO quote validity period.')
  return q
}

async function saved(path: string): Promise<unknown | undefined> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

// Publish a fully written file. A simultaneous initial purchase cannot overwrite a saved quote.
async function save(path: string, value: unknown): Promise<void> {
  const tmp = path + '.' + randomUUID()
  try {
    await writeFile(tmp, JSON.stringify(value), { flush: true, flag: 'wx', mode: 0o600 })
    await link(tmp, path)
  } finally {
    await rm(tmp, { force: true })
  }
}

async function requireSuccess(response: Response, action: string) {
  if (response.ok) return
  const body = await response.json().catch(() => undefined)
  const detail = z.object({ error: z.string().regex(/^[ -~]{1,200}$/) }).safeParse(body)
  throw new Error(
    `TAO ${action} returned HTTP ${response.status}. ${detail.success ? detail.data.error : 'Please try again.'}`
  )
}

function uint32(input: string): number {
  if (!/^\d{1,10}$/.test(input) || Number(input) > 0xffffffff)
    throw new Error('Enter a nonnegative block height or event index.')
  return Number(input)
}

function signaturePrompt(message: string): string {
  return `In another terminal, sign with your payer's sr25519 coldkey. Replace YOUR_WALLET with its name.\nbtcli wallet sign --wallet YOUR_WALLET --message '${message}'\nPaste the 0x signature: `
}

async function redeem(dir: string, q: Quote, consent: string, ask: Prompt, post: Post) {
  const proofPath = join(dir, q.quote_id + '.receipt.json')
  let proof = proofSchema.optional().parse(await saved(proofPath))
  if (!proof) {
    const height = uint32(await ask('Finalized transfer block height: '))
    const block = hash.parse((await ask('Finalized block hash (0x…): ')).toLowerCase())
    const event = uint32(await ask('Balances.Transfer event index in this block: '))
    const receipt = signature.parse(await ask(signaturePrompt(receiptText(q, block, event))))
    proof = {
      block_hash: block,
      block_height: height,
      event_index: event,
      receipt_signature: receipt,
    }
    await save(proofPath, proof)
  }
  const response = await post('redeem', { quote: q.quote, payer_signature: consent, ...proof })
  if ([400, 403, 409, 422].includes(response.status)) {
    process.stderr.write('To correct the original transfer details, add --correct-receipt to your resume command.\n')
  }
  await requireSuccess(response, 'redemption')
  const result = resultSchema.parse(await response.json())
  return { quote_id: q.quote_id, ...result }
}

export async function purchase(
  action: Action,
  account: string,
  dir: string,
  ask: Prompt,
  post: Post,
  beforeTransfer?: () => Promise<void>
) {
  let q: Quote
  if (action.kind === 'buy') {
    const payer = ss58.parse(action.payer ?? (await ask('Bittensor payer address (SS58): ')))
    const response = await post('quote', { days: action.days, payer })
    await requireSuccess(response, 'quote')
    q = checkedQuote(await response.json(), account, { days: action.days, payer })
    if (Date.parse(q.expires_at) <= Date.now()) throw new Error('The TAO quote has expired.')
    await save(join(dir, q.quote_id + '.json'), q)
  } else {
    const stored = await saved(join(dir, id.parse(action.quoteId) + '.json'))
    if (!stored) throw new Error('No saved TAO quote with this ID for this wallet and endpoint.')
    q = checkedQuote(stored, account)
    if (q.quote_id !== action.quoteId) throw new Error('Saved TAO quote ID mismatch.')
  }

  process.stderr.write(
    'To continue this purchase later: cia subscription resume --quote-id ' + q.quote_id + '\n'
  )
  const consentPath = join(dir, q.quote_id + '.consent.json')
  let consent = signature.optional().parse(await saved(consentPath))
  if (!consent) {
    if (Date.parse(q.expires_at) <= Date.now())
      throw new Error('This quote expired before payer consent.')
    process.stderr.write(
      'Subscription: ' +
        q.days +
        ' days for ' +
        formatUnits(BigInt(q.amount_rao), 9) +
        ' TAO plus network fees. Beneficiary: ' +
        q.beneficiary +
        '\n'
    )
    consent = signature.parse(await ask(signaturePrompt(consentText(q))))
    const response = await post('consent', { quote: q.quote, payer_signature: consent })
    await requireSuccess(response, 'payer confirmation')
    if (
      response.status !== 200 ||
      !z.object({ status: z.literal('confirmed') }).safeParse(await response.json()).success
    ) {
      throw new Error('The service did not confirm the payer signature.')
    }
    await save(consentPath, consent)
    await beforeTransfer?.()
    if (Date.parse(q.expires_at) > Date.now()) {
      process.stderr.write(
        'Send exactly ' +
          formatUnits(BigInt(q.amount_rao), 9) +
          ' native TAO (' +
          q.amount_rao +
          ' rao). Pay the network fee separately.\nFrom: ' +
          q.payer +
          '\nTo: ' +
          q.receiver +
          '\nBittensor network genesis: ' +
          q.genesis_hash +
          '\nInclude the transfer before ' +
          q.expires_at +
          '.\n'
      )
    }
  } else {
    process.stderr.write(
      'Resume with the receipt for the original transfer. Do not send a second payment.\n'
    )
    if (Date.parse(q.expires_at) > Date.now()) {
      process.stderr.write(
        'Original quote: ' +
          formatUnits(BigInt(q.amount_rao), 9) +
          ' TAO to ' +
          q.receiver +
          ', genesis ' +
          q.genesis_hash +
          ', expires ' +
          q.expires_at +
          '.\n'
      )
    }
  }
  if (action.kind === 'correct-receipt') {
    const path = join(dir, q.quote_id + '.receipt.json')
    try {
      await rename(path, path + '.previous-' + randomUUID())
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  return redeem(dir, q, consent, ask, post)
}

export async function runTaoPurchase(action: Action) {
  await requireOrdinaryWallet()
  if (!process.stdin.isTTY)
    throw new Error('TAO purchases require a terminal and your external Bittensor wallet.')
  const wallet = await getWalletAccount()
  assertWalletKeyNotPublic(wallet)
  const origin = new URL(resolveGraphMcpEndpoint(await loadConfig())).origin
  const fetchWithProof = createWalletProofFetch(privateKeyToAccount(wallet.privateKey), fetch)
  const post: Post = async (path, body) => {
    await requireOrdinaryWallet()
    return fetchWithProof(new URL('/subscription/tao/' + path, origin), {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  }
  const scope = createHash('sha256').update(origin).digest('hex')
  const dir = join(
    homedir(),
    '.chain-insights',
    'tao-purchases',
    scope,
    wallet.address.toLowerCase()
  )
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const rl = createInterface({ input: process.stdin, output: process.stderr })
  try {
    return await purchase(
      action,
      wallet.address,
      dir,
      async (text) => {
        await requireOrdinaryWallet()
        return (await rl.question(text)).trim()
      },
      post,
      requireOrdinaryWallet
    )
  } finally {
    rl.close()
  }
}
