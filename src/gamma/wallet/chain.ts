import { ApiPromise, WsProvider } from '@polkadot/api'
import type { ApiDecoration } from '@polkadot/api/types'
import type { EventRecord } from '@polkadot/types/interfaces'
import { z } from 'zod'
import { CURRENT_PUBLISHER, FINNEY, GammaError, WALLET_ORIGIN } from '../identity.js'
import {
  ERA,
  MINT_MARGIN_PERCENT,
  type ChainView,
  type OrderRecord,
  type Quote,
  type Seen,
  type Step,
} from './plan.js'
import type { Signer, WalletAddresses } from './vault.js'
import type { Recorded } from './files.js'
import { testBittensorNode } from '../seams.js'
import { quietLibraryLogs } from '../quiet.js'

// The Bittensor adapter. Reads only finalized blocks. A failed read throws; it never means "none".
// The second node is used only when the first cannot connect, never in the middle of a purchase.
const FINNEY_NODES = ['wss://entrypoint-finney.opentensor.ai:443', 'wss://bittensor-finney.api.onfinality.io/public-ws']
/** The nodes cia reads. A test may replace them with one loopback node (CIA_TEST_BITTENSOR_NODE). */
export function nodes() {
  const local = testBittensorNode()
  return local ? [local] : FINNEY_NODES
}
const SUBNET = FINNEY.netuid
const CATALOG = new URL('/services.json', WALLET_ORIGIN).toString()
const unreachable = 'Could not reach Bittensor. Your wallet is unchanged. Try again.'

const unsigned = z
  .union([z.int().nonnegative(), z.string().regex(/^(0x[0-9a-f]{1,32}|[0-9]{1,39})$/)])
  .transform((v) => BigInt(v))
const account = z.object({
  nonce: z.int().nonnegative(),
  data: z.object({ free: unsigned, reserved: unsigned, frozen: unsigned }),
})
const deposit = z
  .object({ coldkey: z.string(), balance: unsigned, dailySpendCap: z.unknown() })
  .nullable()
const service = z.object({ url: z.string().regex(/^0x(?:[a-f0-9]{2}){1,2048}$/) }).nullable()
const price = z.object({ accepted: unsigned }).nullable()
const feeInfo = z.object({ partialFee: unsigned })
const simulation = z.object({ ok: z.tuple([unsigned, unsigned, unsigned]) })

// Read from live Finney metadata. A change of any of these stops payments: `network_changed`.
const EXTENSIONS = [
  'CheckNonZeroSender',
  'CheckSpecVersion',
  'CheckTxVersion',
  'CheckGenesis',
  'CheckMortality',
  'CheckNonce',
  'CheckWeight',
  'ChargeTransactionPayment',
  'SudoTransactionExtension',
  'CheckShieldedTxValidity',
  'SubtensorTransactionExtension',
  'DrandPriority',
  'CheckPqBinding',
  'CheckMetadataHash',
]
export const CALLS = {
  assign: { method: 'depositGamma', index: '0x07af', length: 45, args: 'hotkey,netuid,amount,dailySpendCap' },
  mint: { method: 'mintGamma', index: '0x07a6', length: 53, args: 'hotkey,netuid,amount,minAmountOut,dailySpendCap' },
  spend: { method: 'spendGamma', index: '0x07a8', length: 44, args: 'service,netuid,amount' },
} as const

export type Snapshot = { at: ApiDecoration<'promise'>; view: ChainView; nonces: { owner: number; payer: number } }

async function connect(node: string) {
  quietLibraryLogs()
  const ws = new WsProvider(node, false, {}, 12_000)
  let timer: NodeJS.Timeout | undefined
  try {
    const api = await Promise.race([
      ws.connect().then(() => ApiPromise.create({ provider: ws, noInitWarn: true, throwOnConnect: true })),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new GammaError(unreachable)), 20_000)
      }),
    ])
    return { api, ws }
  } catch {
    await ws.disconnect().catch(() => undefined)
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** One connection. `reconnect` opens a new one to the same node: a purchase never switches nodes. */
export type Link = Readonly<{ api: ApiPromise; reconnect: () => Promise<ApiPromise> }>

export async function withFinney<T>(run: (api: ApiPromise, link: Link) => Promise<T>) {
  let open: Awaited<ReturnType<typeof connect>> = null
  let node = ''
  for (const candidate of nodes()) {
    open = await connect(candidate)
    node = candidate
    if (open) break
  }
  if (!open) throw new GammaError(unreachable)
  const opened = [open]
  const check = (api: ApiPromise) => {
    if (api.genesisHash.toHex() !== FINNEY.network_genesis)
      throw new GammaError('This Bittensor connection is not the main network. Nothing was sent.')
    return api
  }
  const link: Link = {
    api: open.api,
    async reconnect() {
      const next = await connect(node)
      if (!next) throw new GammaError(unreachable)
      opened.push(next)
      return check(next.api)
    },
  }
  try {
    return await run(check(open.api), link)
  } catch (error) {
    if (error instanceof GammaError) throw error
    throw new GammaError(unreachable)
  } finally {
    for (const item of opened) await item.ws.disconnect().catch(() => undefined)
  }
}

/** Build a call, then check it by index, argument names and encoded length before any signing. */
export function call(api: ApiPromise, wallet: WalletAddresses, step: Step) {
  const tx =
    step.kind === 'assign'
      ? api.tx.subtensorModule.depositGamma(wallet.payer, SUBNET, step.amount, null)
      : step.kind === 'mint'
        ? api.tx.subtensorModule.mintGamma(wallet.payer, SUBNET, step.input, step.minimum, null)
        : api.tx.subtensorModule.spendGamma(CURRENT_PUBLISHER, SUBNET, step.amount)
  const expected = CALLS[step.kind]
  if (
    tx.method.section !== 'subtensorModule' ||
    tx.method.method !== expected.method ||
    tx.method.toHex().slice(0, 6) !== expected.index ||
    tx.method.encodedLength !== expected.length ||
    tx.method.meta.args.map((a) => a.name.toString()).join(',') !== expected.args
  )
    return null
  return tx
}

/** The signing rules of this release. The spec number and metadata hash are not checked. */
function runtimeMatches(api: ApiPromise, wallet: WalletAddresses) {
  const registry = api.registry
  if (
    api.runtimeVersion.transactionVersion.toNumber() !== 3 ||
    api.extrinsicVersion !== 4 ||
    registry.signedExtensions.join(',') !== EXTENSIONS.join(',') ||
    Object.keys(registry.getSignedExtensionTypes()).join(',') !== 'era,nonce,tip,mode'
  )
    return false
  // cia signs these Bittensor extensions as empty. A new field would be signed blind.
  const extra = registry.metadata.extrinsic.transactionExtensions
  for (const name of EXTENSIONS.slice(8, 13)) {
    const item = extra.find((x) => x.identifier.toString() === name)
    if (!item) return false
    const value = registry.lookup.getSiType(item.type).def
    const implicit = registry.lookup.getSiType(item.implicit).def
    if (!value.isComposite || value.asComposite.fields.length || !implicit.isTuple || implicit.asTuple.length)
      return false
  }
  const probe = 1_000_000_000n
  return (
    call(api, wallet, { kind: 'assign', amount: probe }) !== null &&
    call(api, wallet, { kind: 'mint', input: probe, minimum: probe }) !== null &&
    call(api, wallet, { kind: 'spend', amount: probe }) !== null
  )
}

/** The funds of a wallet, nano and rao, at one finalized block. */
export type Funds = Readonly<{ height: number; hash: string; tao: bigint; loose: bigint; deposit: bigint; total: bigint }>

/**
 * The one reader of a wallet's Bittensor funds for every balance screen: `cia wallet balance`,
 * `cia credits status` and the top-up page. TAO is what the owner key can spend; the deposit
 * counts only when this wallet's owner key funded it; `total` is GammaSpent at our service.
 */
export async function readFunds(api: ApiPromise, wallet: WalletAddresses): Promise<Funds> {
  const hash = await api.rpc.chain.getFinalizedHead()
  const [at, header] = await Promise.all([api.at(hash), api.rpc.chain.getHeader(hash)])
  const q = at.query.subtensorModule
  const [owner, loose, slot, total] = await Promise.all([
    at.query.system.account(wallet.owner),
    q.gammaBalances(SUBNET, wallet.owner),
    q.gammaDeposits(SUBNET, wallet.payer),
    q.gammaSpent(SUBNET, CURRENT_PUBLISHER, wallet.payer),
  ])
  const funds = account.parse(owner.toJSON())
  const held = deposit.parse(slot.toJSON())
  return {
    height: header.number.toNumber(),
    hash: hash.toHex(),
    tao: funds.data.free > funds.data.frozen ? funds.data.free - funds.data.frozen : 0n,
    loose: unsigned.parse(loose.toString()),
    deposit: held?.coldkey === wallet.owner ? held.balance : 0n,
    total: unsigned.parse(total.toString()),
  }
}

export async function snapshot(api: ApiPromise, wallet: WalletAddresses): Promise<Snapshot> {
  const hash = await api.rpc.chain.getFinalizedHead()
  const [at, header] = await Promise.all([api.at(hash), api.rpc.chain.getHeader(hash)])
  const q = at.query.subtensorModule
  const [time, added, registration, enabled, subnetEnabled, listing, owner, payer, loose, slot, total, rate, ownerNext, payerNext] =
    await Promise.all([
      at.query.timestamp.now(),
      q.networksAdded(SUBNET),
      q.registeredSubnetCounter(SUBNET),
      q.gammaEnabled(),
      q.subnetGammaEnabled(SUBNET),
      q.services(SUBNET, CURRENT_PUBLISHER),
      at.query.system.account(wallet.owner),
      at.query.system.account(wallet.payer),
      q.gammaBalances(SUBNET, wallet.owner),
      q.gammaDeposits(SUBNET, wallet.payer),
      q.gammaSpent(SUBNET, CURRENT_PUBLISHER, wallet.payer),
      q.taoUsdPrice(),
      api.rpc.system.accountNextIndex(wallet.owner),
      api.rpc.system.accountNextIndex(wallet.payer),
    ])
  if (header.hash.toHex() !== hash.toHex()) throw new GammaError(unreachable)
  const funds = account.parse(owner.toJSON())
  const signer = account.parse(payer.toJSON())
  const held = deposit.parse(slot.toJSON())
  const entry = service.parse(listing.toJSON())
  const accepted = price.parse(rate.toJSON())?.accepted ?? 0n
  const open =
    added.toJSON() === true &&
    registration.toString() === String(FINNEY.registration) &&
    enabled.toJSON() === true &&
    subnetEnabled.toJSON() === true &&
    entry !== null &&
    Buffer.from(entry.url.slice(2), 'hex').equals(Buffer.from(CATALOG)) &&
    accepted > 0n
  const spendable = funds.data.free > funds.data.frozen ? funds.data.free - funds.data.frozen : 0n
  return {
    at,
    nonces: { owner: funds.nonce, payer: signer.nonce },
    view: {
      height: header.number.toNumber(),
      hash: hash.toHex(),
      time: Number(time.toString()),
      tao: spendable,
      loose: unsigned.parse(loose.toString()),
      slot: held && {
        owner: held.coldkey,
        balance: held.balance,
        capped: held.dailySpendCap !== null,
      },
      total: unsigned.parse(total.toString()),
      unfinalized: ownerNext.toNumber() > funds.nonce || payerNext.toNumber() > signer.nonce,
      open,
      runtime: runtimeMatches(api, wallet),
      price: accepted,
    },
  }
}

function signingOptions(api: ApiPromise, snap: Snapshot, nonce: number) {
  return {
    blockHash: snap.view.hash,
    genesisHash: api.genesisHash,
    era: api.registry.createType('ExtrinsicEra', { current: snap.view.height, period: ERA }),
    nonce,
    runtimeVersion: api.runtimeVersion,
    tip: 0,
  }
}

const signerOf = (step: Step, wallet: WalletAddresses) => (step.kind === 'spend' ? wallet.payer : wallet.owner)
const nonceOf = (step: Step, snap: Snapshot) => (step.kind === 'spend' ? snap.nonces.payer : snap.nonces.owner)

/** The fee of the whole signed call, estimated with a placeholder signature. Nothing is sent. */
export async function fee(api: ApiPromise, snap: Snapshot, wallet: WalletAddresses, step: Step) {
  const tx = call(api, wallet, step)
  if (!tx) throw new GammaError('This version cannot pay on the current Bittensor network. Nothing was sent. Run `cia update`.')
  tx.signFake(signerOf(step, wallet), signingOptions(api, snap, nonceOf(step, snap)))
  return feeInfo.parse(await api.rpc.payment.queryInfo.raw(tx.toHex(), snap.view.hash)).partialFee
}

async function simulate(at: ApiDecoration<'promise'>, input: bigint) {
  const reply = simulation.safeParse((await at.call.gammaRuntimeApi.simMintGamma(SUBNET, input)).toJSON())
  if (!reply.success) throw new GammaError('Bittensor could not price this amount of Gamma. Nothing was sent. Try again later.')
  return reply.data.ok[2]
}

/** The least TAO whose simulated mint gives `target` Gamma, from the same finalized block. */
export async function quoteMint(snap: Snapshot, target: bigint): Promise<Quote> {
  const { at, view } = snap
  if (view.price <= 0n) throw new GammaError('Bittensor has no TAO price now. Nothing was sent. Try again later.')
  let input = (target * 1_000_000_000n * 102n) / (view.price * 100n) + 1n
  let best: Quote | null = null
  for (let round = 0; round < 6; round++) {
    const output = await simulate(at, input)
    if (output >= target) {
      if (!best || input < best.priced) best = { priced: input, input, output, minimum: target }
      if (output - target <= target / 500n) break
      input = (input * target * 1001n) / (output * 1000n) + 1n
    } else {
      input = output > 0n ? (input * target * 1003n) / (output * 1000n) + 1n : input * 2n
    }
  }
  if (!best) throw new GammaError('Bittensor could not price this amount of Gamma. Nothing was sent. Try again later.')
  // TaoUsdPrice moves every block. 1 % more TAO keeps the mint above its minimum; the extra Gamma
  // stays in the customer's deposit.
  return { ...best, input: best.priced + (best.priced * MINT_MARGIN_PERCENT + 99n) / 100n }
}

/** Sign once. The caller writes the record before it calls send. */
export async function sign(api: ApiPromise, snap: Snapshot, wallet: WalletAddresses, step: Step, signer: Signer) {
  const tx = call(api, wallet, step)
  if (!tx || signer.address !== signerOf(step, wallet) || signer.type !== 'sr25519')
    throw new GammaError('Cannot verify this payment. Nothing was sent.')
  const options = signingOptions(api, snap, nonceOf(step, snap))
  const original = tx.method.toHex()
  tx.sign(signer, options)
  if (
    !tx.isSigned ||
    tx.signer.toString() !== signer.address ||
    tx.era.toHex() !== options.era.toHex() ||
    tx.tip.toString() !== '0' ||
    tx.nonce.toNumber() !== options.nonce ||
    tx.method.toHex() !== original
  )
    throw new GammaError('Cannot verify this payment. Nothing was sent.')
  const hash = tx.hash.toHex()
  let sent = false
  return {
    hash,
    nonce: options.nonce,
    /** Only with the proof that this call's record is on disk. */
    async send(recorded: Recorded) {
      if (!recorded.proves(hash)) throw new GammaError('Cannot verify this payment. Nothing was sent.')
      if (sent) throw new GammaError('This payment was already sent.')
      sent = true
      const accepted = await api.rpc.author.submitExtrinsic(tx).catch(() => null)
      return accepted?.toHex() === hash
    },
  }
}

/**
 * Inside its era, look for the record's hash in the finalized blocks where it could be; nodes still
 * hold their state. After the era, read only GammaSpent at the head. Read errors throw.
 */
export async function seen(api: ApiPromise, record: OrderRecord, wallet: WalletAddresses): Promise<Seen> {
  const head = await api.rpc.chain.getFinalizedHead()
  const finalized = (await api.rpc.chain.getHeader(head)).number.toNumber()
  const at = await api.at(head)
  const total = unsigned.parse((await at.query.subtensorModule.gammaSpent(SUBNET, CURRENT_PUBLISHER, wallet.payer)).toString())
  if (finalized >= record.height + record.era) return { finalized, included: null, total }
  for (let height = record.height + 1; height <= finalized; height++) {
    const hash = await api.rpc.chain.getBlockHash(height)
    const { block } = await api.rpc.chain.getBlock(hash)
    if (block.header.number.toNumber() !== height) throw new GammaError(unreachable)
    const index = block.extrinsics.findIndex((tx) => tx.hash.toHex() === record.hash)
    if (index < 0) continue
    const events = (await (await api.at(hash)).query.system.events()) as unknown as EventRecord[]
    const mine = events.filter((e) => e.phase.isApplyExtrinsic && e.phase.asApplyExtrinsic.toNumber() === index)
    const ok = mine.some((e) => e.event.section === 'system' && e.event.method === 'ExtrinsicSuccess')
    const failed = mine.some((e) => e.event.section === 'system' && e.event.method === 'ExtrinsicFailed')
    if (ok === failed) throw new GammaError(unreachable)
    return { finalized, included: { ok }, total }
  }
  return { finalized, included: null, total }
}

