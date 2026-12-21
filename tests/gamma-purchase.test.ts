import { gammaTopupInfo } from '../src/wallet/balance.js'
import { randomBytes, randomUUID } from 'node:crypto'
import { encodeAddress } from '@polkadot/util-crypto'
import { expect, it } from 'vitest'
import { CURRENT_PUBLISHER } from '../src/gamma/identity.js'
import {
  canExtend,
  historyEnd,
  reconcile,
  type ObservedCall,
} from '../src/gamma/wallet/finality.js'
import { completedOrder } from '../src/gamma/wallet/files.js'
import { reserveCheckout } from '../src/gamma/wallet/checkout.js'
import { approve, validateApproval } from '../src/gamma/wallet/approval.js'
import {
  parseOrder,
  gammaInstructions,
  decide,
  decideFunding,
  permitsTransfer,
  formatReview,
  parsePolicy,
  type PurchaseInput,
} from '../src/gamma/wallet/purchase.js'

const address = () => encodeAddress(randomBytes(32), 42)
const wallet = { owner: address(), payer: address() }
const policy = {
  source: address(),
  owner: wallet.owner,
  ledger_id: randomUUID(),
  prior_rao: '1000000',
  transfer_fee_rao: '500000',
  mint_fee_rao: '800000',
  orders: [],
}
const terms = {
  height: 421,
  fee_rao: '500000',
  amount: '7300000',
  terms_digest: 'd'.repeat(64),
  call_hash: '',
}
const fund = { ...terms, phase: 'fund' as const }
const mint = {
  ...terms,
  height: 422,
  phase: 'mint' as const,
  fee_rao: '800000',
  amount: '6120000',
  call_hash: 'e'.repeat(64),
}
const paid = {
  ...terms,
  height: 423,
  phase: 'spend' as const,
  fee_rao: '0',
  amount: '1000000000',
  call_hash: 'f'.repeat(64),
}
const request = parseOrder({ usd: '1', payWith: 'tao' })
const facts: PurchaseInput = {
  request,
  policy: parsePolicy({ ...policy, orders: [fund] }, wallet),
  position: { height: 423, hash: '0x' + 'b'.repeat(64) },
  deposit: 0n,
  free: 7_300_000n,
  conversion: { input: 6_120_000n, minimum: 1_000_000_000n, output: 1_006_982_881n, fee: 644_296n },
  evidence: { fund: 'final', mint: 'none', spend: 'none' },
  spendFee: 0n,
  spent: 0n,
}

it('keeps the existing deposit, standalone purchase and combined review distinct', () => {
  const review = decide(facts)
  expect(review).toMatchObject({ kind: 'review', spend: 1_000_000_000n, change: 6_982_881n })
  if (review.kind !== 'review') throw new Error('Review missing')
  const output = formatReview(review)
  expect(output).toContain('0.00612 TAO')
  expect(output).toContain('$1.00')
  expect(output).toContain('0.006982881 Gamma')
  expect(decide({ ...facts, request: parseOrder({ tao: '0.00612' }) })).toMatchObject({
    kind: 'review',
    spend: 0n,
  })
  for (const minimum of [100_000_000n, 999_999_999n]) {
    const tooSmall = decide({
      ...facts,
      request: parseOrder({ tao: '0.00612' }),
      conversion: { ...facts.conversion!, minimum },
    })
    expect(tooSmall).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/1 Gamma/) })
  }
  expect(decide({ ...facts, request: parseOrder({ gamma: '1' }) }).kind).toBe('refused')
  const resumed = {
    ...facts,
    free: 535_704n,
    deposit: 1_006_982_881n,
    conversion: null,
    policy: parsePolicy({ ...policy, orders: [fund, mint] }, wallet),
    evidence: { fund: 'final', mint: 'final', spend: 'none' } as const,
  }
  expect(decide(resumed)).toMatchObject({ kind: 'review', conversion: null, change: 6_982_881n })
  expect(decide({ ...resumed, request: parseOrder({ gamma: '1' }) })).toMatchObject({
    kind: 'review',
    conversion: null,
  })
  expect(
    decide({
      ...resumed,
      policy: parsePolicy({ ...policy, orders: [fund, mint, paid] }, wallet),
      evidence: { ...resumed.evidence, spend: 'unknown' },
    }).kind
  ).toBe('pending')
  expect(decide({ ...resumed, spent: 1_000_000_000n }).kind).toBe('refused')
})

it('counts prior exposure and transfer fees before the only funding prompt and never trusts a second phase', () => {
  const before = parsePolicy(policy, wallet)
  expect(decideFunding(before, 6_120_000n)).toMatchObject({ kind: 'fund', amount: 6_920_000n })
  expect(decideFunding(facts.policy, 6_120_000n).kind).toBe('reopen')
  expect(decideFunding(before, 27_700_000n).kind).toBe('fund')
  expect(decideFunding(before, 27_700_001n).kind).toBe('refused')
  const phone = { balance: 100_000_000n, estimate: 104_319n, nonce: 0, pendingNonce: 0 }
  expect(permitsTransfer(before, 6_920_000n, phone)).toBe(true)
  for (const change of [
    { estimate: 0n },
    { estimate: 500_001n },
    { pendingNonce: 1 },
    { nonce: 1 },
    { balance: 7_419_999n },
  ]) {
    expect(permitsTransfer(before, 6_920_000n, { ...phone, ...change })).toBe(false)
  }
  expect(permitsTransfer(before, 28_500_001n, phone)).toBe(false)
  expect(permitsTransfer(facts.policy, 6_920_000n, phone)).toBe(false)
  const submitted = { ...facts.policy, mint }
  expect(canExtend(facts.policy, mint.height, submitted)).toBe(true)
  expect(canExtend(facts.policy, mint.height + 1, submitted)).toBe(false)
  expect(canExtend(submitted, mint.height, facts.policy)).toBe(false)
  expect(canExtend(facts.policy, mint.height, { ...submitted, ledger: randomUUID() })).toBe(false)
  for (const changed of [
    { ...policy, owner: wallet.payer },
    { ...policy, source: wallet.owner },
    { ...policy, prior_rao: '-1' },
    { ...policy, orders: [fund, fund] },
    { ...policy, orders: [mint] },
    { ...policy, orders: [fund, { ...mint, amount: '7000000' }] },
    { ...policy, orders: [fund, { ...paid, amount: '1000000001' }] },
  ])
    expect(() => parsePolicy(changed, wallet)).toThrow()
  for (const changed of [
    { free: 6_919_999n },
    { spendFee: 1n },
    { conversion: null },
    { conversion: { ...facts.conversion, fee: 800_001n } },
    { conversion: { ...facts.conversion, output: 999_999_999n } },
  ]) {
    expect(decide({ ...facts, ...changed } as PurchaseInput).kind).toBe('refused')
  }
})

it('rejects ambiguous prices, unknown methods and amounts outside the protected trial', () => {
  for (const request of [
    {},
    { tao: '1', gamma: '1' },
    { usd: '1' },
    { usd: '1', payWith: 'gamma' },
    { gamma: '-1' },
    { tao: '1e-4' },
    { tao: '1.0000000001' },
    { gamma: '0' },
    { usd: '1.001', payWith: 'tao' },
    { tao: '01' },
    { tao: '0,4' },
    { usd: '0', payWith: 'tao' },
  ])
    expect(() => parseOrder(request)).toThrow()
  expect(decide({ ...facts, request: parseOrder({ usd: '10', payWith: 'tao' }) }).kind).toBe(
    'refused'
  )
})

it('counts one finalized phone transfer and only the exact successful calls, fees and deposit', () => {
  const full = parsePolicy({ ...policy, orders: [fund, mint, paid] }, wallet)
  const incoming: ObservedCall = {
    phase: 'fund',
    height: 422,
    success: true,
    hash: '9'.repeat(64),
    signer: policy.source,
    recipient: wallet.owner,
    amount: 7_300_000n,
    fee: 320_000n,
    output: 0n,
  }
  const buy: ObservedCall = {
    phase: 'mint',
    height: 423,
    success: true,
    hash: mint.call_hash,
    signer: wallet.owner,
    recipient: wallet.payer,
    amount: 6_120_000n,
    fee: 663_046n,
    output: 1_006_982_881n,
  }
  const spend: ObservedCall = {
    phase: 'spend',
    height: 424,
    success: true,
    hash: paid.call_hash,
    signer: wallet.payer,
    recipient: '',
    amount: 1_000_000_000n,
    fee: 0n,
    output: 0n,
  }
  const final = { height: 425, deposit: 6_982_881n, spent: 1_000_000_000n, free: 516_954n }
  const complete = [incoming, buy, { ...spend, recipient: CURRENT_PUBLISHER }]
  const evidence = reconcile(full, wallet, final, complete)
  expect(evidence).toEqual({ fund: 'final', mint: 'final', spend: 'final' })
  expect(historyEnd(fund.height, final.height, 'purchase')).toBe(final.height)
  expect(historyEnd(fund.height, fund.height + 118, 'purchase')).toBe(fund.height + 118)
  for (const elapsed of [119, 149, 150, 151]) {
    expect(() => historyEnd(fund.height, fund.height + elapsed, 'purchase')).toThrow(/history/)
  }
  expect(historyEnd(fund.height, fund.height + 150, 'status')).toBe(fund.height + 150)
  expect(historyEnd(fund.height, 5_000, 'status')).toBe(fund.height + 150)
  expect(() => historyEnd(fund.height, 5_000, 'purchase')).toThrow(/history/)
  expect(() => historyEnd(fund.height, fund.height - 1, 'status')).toThrow()
  const record = {
    phase: paid.phase,
    terms_digest: paid.terms_digest,
    call_hash: paid.call_hash,
    height: paid.height,
  }
  expect(completedOrder(record, full, evidence)).toBe(true)
  expect(completedOrder({ ...record, call_hash: mint.call_hash }, full, evidence)).toBe(false)
  expect(completedOrder({ ...record, terms_digest: '1'.repeat(64) }, full, evidence)).toBe(false)
  expect(completedOrder({ ...record, height: mint.height }, full, evidence)).toBe(false)
  expect(completedOrder(record, full, { ...evidence, spend: 'unknown' })).toBe(false)
  expect(completedOrder(record, full, { ...evidence, mint: 'failed' })).toBe(false)
  expect(
    completedOrder(
      { ...record, phase: 'mint', call_hash: mint.call_hash, height: mint.height },
      full,
      { ...evidence, spend: 'unknown' }
    )
  ).toBe(false)
  expect(reconcile(full, wallet, { ...final, free: 516_953n }, complete).mint).toBe('failed')
  expect(reconcile(full, wallet, { ...final, spent: 0n }, complete).spend).toBe('failed')
  expect(reconcile(full, wallet, { ...final, deposit: 1n }, complete).spend).toBe('failed')
  expect(
    reconcile(full, wallet, { ...final, deposit: buy.output, spent: 0n }, [incoming, buy]).spend
  ).toBe('unknown')
  expect(reconcile(full, wallet, final, [...complete, incoming]).fund).toBe('failed')
  for (const [index, patch] of [
    [0, { fee: 500_001n }],
    [0, { amount: 1n }],
    [0, { signer: wallet.payer }],
    [0, { recipient: wallet.payer }],
    [1, { height: 420 }],
    [1, { success: false }],
    [1, { fee: 880_000n }],
    [1, { hash: paid.call_hash }],
    [2, { fee: 1n }],
    [2, { recipient: wallet.owner }],
    [2, { amount: 1n }],
  ] as const) {
    const changed = complete.map((item, i) => (i === index ? { ...item, ...patch } : item))
    expect(Object.values(reconcile(full, wallet, final, changed))).toContain('failed')
  }
})

it('binds confirmation to the account, order, fees, deadline and quote across finalized blocks', async () => {
  const review = decide(facts)
  if (review.kind !== 'review') throw new Error('Review missing')
  const approval = approve(review, wallet, 500)
  expect(
    validateApproval(
      approval,
      { ...review, position: { ...review.position, height: 424 } },
      wallet,
      501
    )
  ).toBe(true)
  const approved = approve(review, wallet, Date.now())
  const pending = { approval: approved, wallet, current: review, anchor: review.position.hash }
  const accepted: string[] = []
  const commit = async (item: { terms_digest: string }) => {
    accepted.push(item.terms_digest)
    return item
  }
  const result = await reserveCheckout(pending, commit)
  expect(result.record).toEqual({
    phase: 'mint',
    height: review.position.height,
    amount: '6120000',
    fee_rao: '800000',
    terms_digest: approved.digest,
    call_hash: '',
  })
  expect(result.call).toEqual({
    phase: 'mint',
    input: facts.conversion!.input,
    minimum: facts.conversion!.minimum,
  })
  await expect(
    reserveCheckout({ ...pending, anchor: '0x' + '1'.repeat(64) }, commit)
  ).rejects.toThrow(/changed/)
  expect(validateApproval(approval, review, { ...wallet, payer: address() }, 501)).toBe(false)
  expect(validateApproval(approval, review, wallet, approval.until)).toBe(false)
  expect(validateApproval(approval, { ...review, historyStart: 422 }, wallet, 501)).toBe(false)
  for (const changed of [
    { spend: 0n },
    { change: 0n },
    { deposit: 1n },
    { policy: { ...review.policy, ledger: randomUUID() } },
    { policy: { ...review.policy, mintFee: 200n } },
    { conversion: { ...facts.conversion!, input: facts.conversion!.input + 1n } },
    { conversion: { ...facts.conversion!, output: 1_006_982_880n } },
    { conversion: { ...facts.conversion!, fee: 2n } },
  ]) {
    expect(validateApproval(approval, { ...review, ...changed }, wallet, 501)).toBe(false)
    await expect(
      reserveCheckout({ ...pending, current: { ...review, ...changed } }, commit)
    ).rejects.toThrow(/changed/)
  }
  const deposit = facts.conversion!.output
  const next = {
    ...review,
    conversion: null,
    deposit,
    position: { ...review.position, height: 425 },
    policy: { ...review.policy, mint: { ...mint, height: 423, terms_digest: approved.digest } },
  }
  const converted = { original: review, height: 424, deposit }
  const second = { ...pending, current: next, converted }
  const resultAfterMint = await reserveCheckout(second, commit)
  expect(resultAfterMint.call).toEqual({ phase: 'spend', amount: review.spend })
  expect(resultAfterMint.record).toEqual({
    phase: 'spend',
    height: 425,
    amount: '1000000000',
    fee_rao: '0',
    terms_digest: approved.digest,
    call_hash: '',
  })
  for (const changed of [
    { deposit: deposit + 1n },
    { policy: { ...next.policy, ledger: randomUUID() } },
    { spend: 0n },
  ]) {
    await expect(
      reserveCheckout({ ...second, current: { ...next, ...changed } }, commit)
    ).rejects.toThrow(/changed/)
  }
  expect(accepted).toEqual([approved.digest, approved.digest])
})

it('reserves one direct spend and recovers its exact finalized hash without a mint', async () => {
  const direct: PurchaseInput = {
    ...facts,
    policy: parsePolicy(policy, wallet),
    request: parseOrder({ gamma: '1' }),
    deposit: 1_000_000_000n,
    free: 0n,
    conversion: null,
    evidence: { fund: 'none', mint: 'none', spend: 'none' },
  }
  const current = decide(direct)
  if (current.kind !== 'review') throw new Error('Direct purchase missing')
  expect(formatReview(current)).toContain('TAO to convert       None')
  for (const change of [
    { deposit: 999_999_999n },
    { request },
    { spendFee: 1n },
    { conversion: facts.conversion },
  ])
    expect(decide({ ...direct, ...change }).kind).toBe('refused')
  const approval = approve(current, wallet, Date.now())
  const { record } = await reserveCheckout(
    { current, wallet, approval, anchor: current.position.hash },
    async (r) => r
  )
  expect(record).toMatchObject({ phase: 'spend', fee_rao: '0', amount: paid.amount })
  const order = { ...record, phase: 'spend' as const, call_hash: paid.call_hash }
  const held = parsePolicy({ ...policy, orders: [order] }, wallet)
  const final = { height: 424, free: 0n, deposit: 0n, spent: direct.deposit }
  const call = {
    phase: order.phase,
    height: 424,
    success: true,
    hash: paid.call_hash,
    signer: wallet.payer,
    recipient: CURRENT_PUBLISHER,
    amount: direct.deposit,
    fee: 0n,
    output: 0n,
  }
  expect(completedOrder(order, held, reconcile(held, wallet, final, [call]))).toBe(true)
  for (const calls of [
    [],
    [call, call],
    [{ ...call, signer: wallet.owner }],
    [{ ...call, hash: mint.call_hash }],
  ])
    expect(completedOrder(order, held, reconcile(held, wallet, final, calls))).toBe(false)
  expect(decide({ ...direct, policy: held }).kind).toBe('refused')
  expect(() => parsePolicy({ ...policy, orders: [fund, order] }, wallet)).toThrow()
})

it('guides one external Gamma transfer with both destinations only for an empty deposit', () => {
  expect(gammaTopupInfo(wallet)).toMatchObject({
    verified: false,
    warning: expect.stringContaining('Do not send funds'),
    destination_coldkey: wallet.owner,
    destination_hotkey: wallet.payer,
  })
  const offer = parsePolicy(policy, wallet)
  const state = { deposit: 0n, unallocated: 0n, payerNonce: 0 }
  expect(gammaInstructions(wallet, offer, state, 0n)).toContain(
    'btcli gamma transfer --netuid 134 --dest-coldkey ' +
      wallet.owner +
      ' --destination-hotkey ' +
      wallet.payer +
      ' --amount-gamma 1 --network finney'
  )
  for (const change of [
    { deposit: 1n },
    { deposit: 1_000_000_000n },
    { unallocated: 1n },
    { payerNonce: 1 },
  ])
    expect(() => gammaInstructions(wallet, offer, { ...state, ...change }, 0n)).toThrow()
  expect(() => gammaInstructions(wallet, offer, state, offer.transferFee + 1n)).toThrow()
})

it('reopens the same unfunded transfer without reserving or pricing a second one', () => {
  const phone = { balance: 100_000_000n, estimate: 104_319n, nonce: 0, pendingNonce: 0 }
  const p = facts.policy
  expect(decideFunding(p, 6_120_000n)).toEqual({
    kind: 'reopen',
    amount: 7_300_000n,
    digest: fund.terms_digest,
  })
  expect(permitsTransfer(p, 7_300_000n, phone)).toBe(true)
  expect(permitsTransfer(p, 7_300_001n, phone)).toBe(false)
  expect(permitsTransfer(p, 7_300_000n, { ...phone, pendingNonce: 1 })).toBe(false)
  expect(permitsTransfer(p, 7_300_000n, { ...phone, nonce: 1 })).toBe(false)
  expect(decideFunding(p, 6_500_001n).kind).toBe('refused')
  for (const later of [
    { ...p, mint },
    { ...p, spend: paid },
  ]) {
    expect(decideFunding(later, 6_120_000n).kind).toBe('refused')
    expect(permitsTransfer(later, 7_300_000n, phone)).toBe(false)
  }
})

it('counts the payment window from the last verified empty block, never past the transfer', async () => {
  const { fundingStart } = await import('../src/gamma/wallet/finality.js')
  const seen: number[] = []
  const start = await fundingStart(421, 5012, async (height) => {
    seen.push(height)
    return height < 5000
  })
  expect(start).toBe(4999)
  expect(seen.length).toBeLessThan(16)
  expect(historyEnd(start, 5012, 'purchase')).toBe(5012)
  expect(() => historyEnd(start, 5118, 'purchase')).toThrow(/history/)
  expect(await fundingStart(421, 5012, async () => false)).toBe(421)
  expect(await fundingStart(421, 5012, async () => true)).toBe(5011)
  await expect(
    fundingStart(421, 5012, async () => {
      throw new Error('unavailable')
    })
  ).rejects.toThrow('unavailable')
})
