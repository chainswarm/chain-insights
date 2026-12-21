import { ApiPromise, WsProvider } from '@polkadot/api'
import type { ApiDecoration } from '@polkadot/api/types'
import { z } from 'zod'
import { observe, walletActivity } from './events.js'
import { CURRENT_PUBLISHER, WALLET_ORIGIN, FINNEY, GammaError } from '../identity.js'
import {
  KEEP_ALIVE,
  MINIMUM_MINT,
  PAYMENT_ERA,
  PILOT_CAP,
  TRIAL_PAYMENT,
  type Conversion,
  type Position,
  type TransferEstimate,
} from './purchase.js'
import type { Signer, WalletAddresses } from './vault.js'

export const SUBNET = FINNEY.netuid
const WS = 'wss://entrypoint-finney.opentensor.ai:443'
const CATALOG = new URL('/services.json', WALLET_ORIGIN).toString()
const unsigned = z
  .union([z.int().nonnegative(), z.string().regex(/^(0x[0-9a-f]{1,32}|[0-9]{1,39})$/)])
  .transform((v) => BigInt(v))

const account = z.object({
  nonce: z.int().nonnegative(),
  data: z.object({ free: unsigned, reserved: unsigned, frozen: unsigned }),
})
const deposited = z
  .object({
    coldkey: z.string(),
    balance: unsigned,
    dailySpendCap: z.unknown(),
  })
  .nullable()
const service = z.object({ url: z.string().regex(/^0x(?:[a-f0-9]{2}){1,2048}$/) }).nullable()
const feeInfo = z.object({ class: z.literal('normal'), partialFee: unsigned })
const METADATA = '0x57849db8283f4b151ea961f87faf6595399de70fb040155d1205e41e079385eb'
const simulation = z.object({ ok: z.tuple([unsigned, unsigned, unsigned]) })

export type State = Position & {
  free: bigint
  unallocated: bigint
  deposit: bigint
  spent: bigint
  eligible: boolean
  ownerNonce: number
  payerNonce: number
  time: number
}

export type Snapshot = { at: ApiDecoration<'promise'>; state: State }

const extensions = [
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

// The client knows how to sign only this reviewed runtime. Check that the additional
// Bittensor extensions are still empty rather than ignoring an unknown signing field.
function validateRuntime(api: ApiPromise, at: ApiDecoration<'promise'>) {
  const { registry, runtimeVersion: runtime } = at
  const unsupported = () =>
    new GammaError('This Bittensor runtime needs a client update. Do not send funds.')
  if (
    api.genesisHash.toHex() !== FINNEY.network_genesis ||
    registry.metadata.hash.toHex() !== METADATA ||
    api.registry.metadata.hash.toHex() !== METADATA ||
    at.consts.balances.existentialDeposit.toString() !== KEEP_ALIVE.toString() ||
    runtime.specName.toString() !== 'node-subtensor' ||
    runtime.specVersion.toNumber() !== 600 ||
    !z.object({ transactionVersion: z.literal(3) }).safeParse(runtime.toJSON()).success ||
    api.runtimeVersion.transactionVersion.toNumber() !== 3 ||
    api.runtimeVersion.specVersion.toNumber() !== 600 ||
    api.extrinsicVersion !== 4 ||
    registry.signedExtensions.join(',') !== extensions.join(',') ||
    Object.keys(registry.getSignedExtensionTypes()).join(',') !== 'era,nonce,tip,mode' ||
    Object.keys(registry.getSignedExtensionExtra()).join(',') !==
      'specVersion,transactionVersion,genesisHash,blockHash,metadataHash'
  )
    throw unsupported()
  const extra = registry.metadata.extrinsic.transactionExtensions
  for (const name of extensions.slice(8, 13)) {
    const item = extra.find((x) => x.identifier.toString() === name)
    if (!item) throw unsupported()
    const value = registry.lookup.getSiType(item.type).def
    const implicit = registry.lookup.getSiType(item.implicit).def
    if (
      !value.isComposite ||
      value.asComposite.fields.length ||
      !implicit.isTuple ||
      implicit.asTuple.length
    ) {
      throw unsupported()
    }
  }
}

export async function withFinney<T>(run: (api: ApiPromise) => Promise<T>) {
  walletActivity('chain')
  const ws = new WsProvider(WS, false, {}, 12_000)
  let timer: NodeJS.Timeout | undefined
  try {
    const client = await Promise.race([
      ws
        .connect()
        .then(() => ApiPromise.create({ provider: ws, noInitWarn: true, throwOnConnect: true })),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new GammaError('Finney connection timed out.')), 20_000)
      }),
    ])
    if (timer) clearTimeout(timer)
    return await run(client)
  } catch (error) {
    if (error instanceof GammaError) throw error
    throw new GammaError(
      'Cannot confirm Finney state. Check cia credits status before making a payment.'
    )
  } finally {
    if (timer) clearTimeout(timer)
    await ws.disconnect().catch(() => undefined)
  }
}

// Address display needs only a public account read. No subnet or payment checks.
export function readTaoBalance(address: string) {
  return withFinney(async (api) => {
    if (api.genesisHash.toHex() !== FINNEY.network_genesis) throw new GammaError('Wrong network.')
    const head = await api.rpc.chain.getFinalizedHead()
    const value = await api.query.system.account.at(head, address)
    return account.parse(value.toJSON()).data.free
  })
}

export async function snapshot(api: ApiPromise, wallet: WalletAddresses): Promise<Snapshot> {
  const hash = await api.rpc.chain.getFinalizedHead()
  const [at, header] = await Promise.all([api.at(hash), api.rpc.chain.getHeader(hash)])
  validateRuntime(api, at)
  const q = at.query.subtensorModule
  const [
    time,
    active,
    generation,
    network,
    enabled,
    publisher,
    owner,
    association,
    registered,
    slot,
    slotOwner,
    listing,
    spent,
    ownerAccount,
    payerAccount,
    hotkeys,
    unallocated,
  ] = await Promise.all([
    at.query.timestamp.now(),
    q.networksAdded(SUBNET),
    q.registeredSubnetCounter(SUBNET),
    q.gammaEnabled(),
    q.subnetGammaEnabled(SUBNET),
    q.subnetOwnerHotkey(SUBNET),
    q.subnetOwner(SUBNET),
    q.owner(CURRENT_PUBLISHER),
    q.owner.size(wallet.payer),
    q.gammaDeposits(SUBNET, wallet.payer),
    q.owner(wallet.payer),
    q.services(SUBNET, CURRENT_PUBLISHER),
    q.gammaSpent(SUBNET, CURRENT_PUBLISHER, wallet.payer),
    at.query.system.account(wallet.owner),
    at.query.system.account(wallet.payer),
    q.coldkeyGammaHotkeys(SUBNET, wallet.owner),
    q.gammaBalances(SUBNET, wallet.owner),
  ])
  const blockTime = Number(time.toString())
  if (
    header.hash.toHex() !== hash.toHex() ||
    !Number.isSafeInteger(blockTime) ||
    blockTime < Date.now() - 180_000 ||
    blockTime > Date.now() + 30_000 ||
    active.toJSON() !== true ||
    generation.toString() !== String(FINNEY.registration)
  ) {
    throw new GammaError('Could not confirm a recent Subnet 134 block.')
  }
  const deposit = deposited.parse(slot.toJSON())
  if (deposit && deposit.coldkey !== wallet.owner)
    throw new GammaError('Cannot verify that the deposit belongs to this wallet.')
  const catalog = service.parse(listing.toJSON())
  const funds = account.parse(ownerAccount.toJSON())
  const signer = account.parse(payerAccount.toJSON())
  const entries = z.array(z.string()).parse(hotkeys.toJSON())
  const eligible =
    catalog !== null &&
    Buffer.from(catalog.url.slice(2), 'hex').equals(Buffer.from(CATALOG)) &&
    owner.toString() === association.toString() &&
    publisher.toString() === CURRENT_PUBLISHER &&
    ![wallet.owner, wallet.payer, CURRENT_PUBLISHER].includes(owner.toString()) &&
    network.toJSON() === true &&
    enabled.toJSON() === true &&
    (registered.toString() === '0' || slotOwner.toString() === wallet.owner) &&
    (deposit === null
      ? entries.length === 0
      : deposit.coldkey === wallet.owner &&
        deposit.dailySpendCap === null &&
        entries.length === 1 &&
        entries[0] === wallet.payer) &&
    signer.data.free === 0n &&
    funds.data.frozen === 0n &&
    funds.data.reserved === 0n
  return {
    at,
    state: {
      height: header.number.toNumber(),
      hash: hash.toHex(),
      time: blockTime,
      free: funds.data.free,
      unallocated: unsigned.parse(unallocated.toString()),
      deposit: deposit?.balance ?? 0n,
      spent: unsigned.parse(spent.toString()),
      eligible,
      ownerNonce: funds.nonce,
      payerNonce: signer.nonce,
    },
  }
}

// A top-up view can precede the external transfer by hours. Only skip blocks
// while the designated sender has never signed and the receiving account is empty.
export async function beforeFunding(
  api: ApiPromise,
  height: number,
  source: string,
  owner: string
) {
  const hash = await api.rpc.chain.getBlockHash(height)
  const at = await api.at(hash)
  const [sender, recipient] = await Promise.all([
    at.query.system.account(source),
    at.query.system.account(owner),
  ])
  const from = account.parse(sender.toJSON())
  const to = account.parse(recipient.toJSON())
  return (
    from.nonce === 0 &&
    from.data.free > 0n &&
    to.nonce === 0 &&
    !to.data.free &&
    !to.data.reserved &&
    !to.data.frozen
  )
}

export type Call =
  { phase: 'mint'; input: bigint; minimum: bigint } | { phase: 'spend'; amount: bigint }

export function transaction(api: ApiPromise, wallet: WalletAddresses, call: Call) {
  if (
    (call.phase === 'mint' &&
      (call.input <= 0n || call.input >= PILOT_CAP || call.minimum < MINIMUM_MINT)) ||
    (call.phase === 'spend' && call.amount !== TRIAL_PAYMENT)
  ) {
    throw new GammaError('Unsupported purchase amount.')
  }
  const tx =
    call.phase === 'mint'
      ? api.tx.subtensorModule.mintGamma(wallet.payer, SUBNET, call.input, call.minimum, null)
      : api.tx.subtensorModule.spendGamma(CURRENT_PUBLISHER, SUBNET, call.amount)
  const expected =
    call.phase === 'mint'
      ? ['mintGamma', '0x07a6', 53, 'hotkey,netuid,amount,minAmountOut,dailySpendCap']
      : ['spendGamma', '0x07a8', 44, 'service,netuid,amount']
  if (
    tx.method.section !== 'subtensorModule' ||
    tx.method.method !== expected[0] ||
    tx.method.toHex().slice(0, 6) !== expected[1] ||
    tx.method.encodedLength !== expected[2] ||
    tx.method.meta.args.map((a) => a.name.toString()).join(',') !== expected[3]
  ) {
    throw new GammaError('The payment call has changed. Update CIA before paying.')
  }
  return tx
}

function signingOptions(api: ApiPromise, state: State, call: Call) {
  return {
    blockHash: state.hash,
    genesisHash: api.genesisHash,
    era: api.registry.createType('ExtrinsicEra', { current: state.height, period: PAYMENT_ERA }),
    nonce: call.phase === 'mint' ? state.ownerNonce : state.payerNonce,
    runtimeVersion: api.runtimeVersion,
    tip: 0,
  }
}

export async function fee(api: ApiPromise, snap: Snapshot, wallet: WalletAddresses, call: Call) {
  // Estimate the full extrinsic without a key. Call-only estimates omit extension weight.
  // This throwaway object never reaches the author RPC.
  const preview = transaction(api, wallet, call)
  const who = call.phase === 'mint' ? wallet.owner : wallet.payer
  preview.signFake(who, signingOptions(api, snap.state, call))
  const estimate = await api.rpc.payment.queryInfo.raw(preview.toHex(), snap.state.hash)
  return feeInfo.parse(estimate).partialFee
}

/** Only public account state and unsigned standard transfer estimates. The phone signs separately. */
export async function estimateTransfer(
  api: ApiPromise,
  snap: Snapshot,
  source: string,
  recipient: string,
  amount: bigint
): Promise<TransferEstimate> {
  const who = account.parse((await snap.at.query.system.account(source)).toJSON())
  if (who.data.reserved || who.data.frozen || amount <= 0n || amount >= PILOT_CAP)
    throw new GammaError('Cannot confirm the available TAO. Do not send funds.')
  const [pending, keep, allow] = await Promise.all([
    api.rpc.system.accountNextIndex(source),
    ...[
      api.tx.balances.transferKeepAlive(recipient, amount),
      api.tx.balances.transferAllowDeath(recipient, amount),
    ].map(async (preview) => {
      preview.signFake(source, {
        blockHash: snap.state.hash,
        genesisHash: api.genesisHash,
        era: api.registry.createType('ExtrinsicEra', {
          current: snap.state.height,
          period: PAYMENT_ERA,
        }),
        nonce: who.nonce,
        runtimeVersion: api.runtimeVersion,
        tip: 0,
      })
      const cost = await api.rpc.payment.queryInfo.raw(preview.toHex(), snap.state.hash)
      return feeInfo.parse(cost).partialFee
    }),
  ] as const)
  if (!keep || !allow) throw new GammaError('Cannot confirm the phone fee. Do not send funds.')
  return {
    balance: who.data.free,
    estimate: keep > allow ? keep : allow,
    nonce: who.nonce,
    pendingNonce: pending.toNumber(),
  }
}

/** Prepare once. Persist the hash locally and remotely before calling the sender. */
export function signCall(
  api: ApiPromise,
  snap: Snapshot,
  wallet: WalletAddresses,
  call: Call,
  signer: Signer
) {
  validateRuntime(api, snap.at)
  const { state } = snap
  const expected = call.phase === 'mint' ? wallet.owner : wallet.payer
  const options = signingOptions(api, state, call)
  if (
    !state.eligible ||
    signer.address !== expected ||
    signer.type !== 'sr25519' ||
    options.nonce !== 0 ||
    Date.now() - state.time > 180_000
  ) {
    throw new GammaError('Cannot confirm this wallet and its latest payment. Do not retry.')
  }
  const tx = transaction(api, wallet, call)
  const original = tx.method.toHex()
  observe({ kind: 'signing', phase: call.phase })
  tx.sign(signer, options)
  if (
    !tx.isSigned ||
    tx.signer.toString() !== expected ||
    !tx.era.isMortalEra ||
    tx.era.toHex() !== options.era.toHex() ||
    tx.tip.toString() !== '0' ||
    tx.nonce.toString() !== '0' ||
    tx.method.toHex() !== original ||
    tx.encodedLength !== tx.method.encodedLength + 106
  ) {
    throw new GammaError('Cannot verify the signed purchase. Nothing was submitted.')
  }
  const hash = tx.hash.toHex()
  let sent = false
  return {
    hash: hash.slice(2),
    async send() {
      if (sent) throw new GammaError('This payment has already been submitted.')
      sent = true
      observe({ kind: 'submitting', phase: call.phase, hash: hash.slice(2) })
      const accepted = await api.rpc.author.submitExtrinsic(tx).catch(() => null)
      if (accepted?.toHex() !== hash)
        throw new GammaError(
          'Payment status uncertain. Check cia credits status before continuing.'
        )
    },
  }
}

async function simulate(at: ApiDecoration<'promise'>, input: bigint) {
  const reply = await at.call.gammaRuntimeApi.simMintGamma(SUBNET, input)
  const result = simulation.safeParse(reply.toJSON())
  if (!result.success || !result.data.ok[2])
    throw new GammaError('No confirmed Gamma quote is available for this amount.')
  return result.data.ok[2]
}

export async function conversionQuote(
  api: ApiPromise,
  snap: Snapshot,
  wallet: WalletAddresses,
  order: { input: bigint } | { shortfall: bigint; maximum: bigint }
): Promise<Conversion> {
  const { at } = snap
  const fixed = 'input' in order
  let input = fixed ? order.input : order.maximum
  if (input <= 0n || input >= PILOT_CAP)
    throw new GammaError('The requested amount exceeds the remaining budget.')
  let output = await simulate(at, input)
  // Price a shortcut from the same finalized snapshot as the fee. The simulation includes
  // liquidity effects. Quote a small margin, require the full shortfall on-chain, keep change.
  if (!fixed) {
    if (output < order.shortfall || order.shortfall < MINIMUM_MINT)
      throw new GammaError('The available TAO cannot cover the required Gamma.')
    const estimate = (input * order.shortfall * 1005n + output * 1000n - 1n) / (output * 1000n)
    if (estimate < input) {
      input = estimate
      output = await simulate(at, input)
    }
  }
  // A standalone conversion is the only one available in this trial.
  // Never authorize a lower bound that strands the customer below the price of one credit.
  if (fixed && output < TRIAL_PAYMENT)
    throw new GammaError('This trial allows one conversion. It must cover at least 1 Gamma.')
  const floor = (output * 995n) / 1000n
  const minimum = fixed ? (floor < TRIAL_PAYMENT ? TRIAL_PAYMENT : floor) : order.shortfall
  if (minimum < MINIMUM_MINT || output < minimum)
    throw new GammaError('The quote no longer covers the minimum Gamma.')
  const charge = await fee(api, snap, wallet, { phase: 'mint', input, minimum })
  return { input, minimum, output, fee: charge }
}

/** Estimate the external transfer with a public placeholder signer. Only the sender knows its nonce. */
export async function gammaTransferPreview(
  api: ApiPromise,
  snap: Snapshot,
  wallet: WalletAddresses,
  source: string
) {
  const preview = api.tx.subtensorModule.transferGamma(
    wallet.owner,
    null,
    wallet.payer,
    SUBNET,
    TRIAL_PAYMENT
  )
  const call = preview.method.toHex()
  preview.signFake(source, {
    ...signingOptions(api, snap.state, { phase: 'spend', amount: TRIAL_PAYMENT }),
    nonce: 0,
  })
  const estimate = await api.rpc.payment.queryInfo.raw(preview.toHex(), snap.state.hash)
  return { call, fee: feeInfo.parse(estimate).partialFee }
}
