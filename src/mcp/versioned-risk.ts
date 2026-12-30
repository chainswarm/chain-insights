import { isDeepStrictEqual } from 'node:util'
import { PaymentRequiredError } from './client.js'
import { assertGraphOpen } from '../gamma/transport.js'
import * as z from 'zod'
import { rowRisk, isZeroAddress, PARTNER_LIMIT } from './address-risk.js'
import { parseNetworkAddress } from './network-address.js'
import { withBody, twinReasonPlain } from './body-risk.js'
import {
  DUST_FLOOR_USD,
  groupedTouches,
  parseTransactionId,
  raisingWordOf,
  selectFullChecks,
} from './transaction-risk.js'
import {
  NEXT_CARD_VERSION,
  RISK_LEVELS,
  riskWordRank,
  levelRank,
  riskOf,
  rulesWordOf,
  type RiskWord,
  type SetBy,
} from './risk-word.js'
import { openRiskView, requireView, type RiskViewCall } from './risk-view.js'
import { versionedJudgement, type Failure } from './result/judgement.js'
import {
  surroundings,
  SURROUNDINGS_NODE_LIMIT,
  count,
  hash,
  kind,
  network,
  party,
  payment,
  exchangeEnd,
  movement,
  pool,
  text,
  wallet,
  type RiskTool,
} from './result/risk-v3.js'
import { pinnedVersionTwo } from './pinned-v2.js'
import { failedWith, refusedWith, respond, type ToolReply } from './result/decide.js'
import { readToolText } from './result/errors.js'

const words = z
  .array(
    z.object({
      word: text,
      level: z.enum(RISK_LEVELS),
      question: text,
      plain: text,
      value: z.string().optional(),
      standing: text.optional(),
    })
  )
  .nonempty()
const dictionary = z.strictObject({ frozen: words, next: words, severity: words })
const facts = z.strictObject({
  kind,
  claims: z.array(text),
  card: z.strictObject({
    card_version: z.union([text, count]).optional(),
    identity: text.optional(),
    identities: z.array(text).optional(),
    evidence: z.array(text).optional(),
    judgements: z.array(text).optional(),
    categories: z.array(text).optional(),
    case_judgements: z.array(text).optional(),
    malicious_labels: z.array(text).optional(),
  }),
})
const payments = z.strictObject({
  exchange_ends: z.array(exchangeEnd),
  senders_read: z.boolean(),
  partners: z.array(payment).max(2 * PARTNER_LIMIT),
  left_out: count,
  limits: z.array(text),
})
const transaction = z.union([
  z.strictObject({ found: z.literal(false) }),
  z.strictObject({
    movements: z.array(movement),
    movements_truncated: z.boolean(),
    block_height: count,
    parties: z.array(party).nonempty(),
  }),
])
const holder = z.strictObject({
  holders_through_block: count,
  holder_hash: hash,
  pools_found: count,
  pools_truncated: z.boolean(),
  parties_truncated: z.boolean(),
  pools: z.array(pool),
  parties: z.array(party),
})
type Reader = Awaited<ReturnType<typeof openRiskView>>
type Identity = { network: string; address: string }
function canonical(net: string, value: unknown) {
  const parsed = parseNetworkAddress(net, value)
  requireView(parsed.ok)
  return parsed.address
}
function queries({ network, address }: Identity, scope: 'full' | 'partner') {
  requireView(canonical(network, address) === address)
  const kinds =
    scope === 'full'
      ? ['address', 'facts', 'payment', 'registry', 'delegation', 'authorization']
      : ['address', 'facts']
  return [
    ...kinds.map((kind) => ({ network, kind, key: address })),
    { network, kind: 'dictionary', key: 'address-card' },
  ]
}

function personalRisk(
  data: Wallet,
  { card, claims }: z.infer<typeof facts>,
  dict: z.infer<typeof dictionary>
) {
  const { peak } = data
  return rowRisk(
    {
      ...card,
      node_labels: data.marks,
      evidence: [...(card.evidence ?? []), ...data.labels],
      judgements: [...(card.judgements ?? []), ...data.steps],
      risk_level: peak?.level,
      risk_score: peak?.score,
    },
    { ...dict, nextVersion: NEXT_CARD_VERSION },
    claims
  )
}

function judge(
  reader: Pick<Reader, 'get' | 'view'>,
  { network, address }: Identity,
  dict: z.infer<typeof dictionary>
) {
  const data = reader.get(network, 'address', address, wallet)
  const { claims, card, kind } = reader.get(network, 'facts', address, facts)
  const { confirmation, peak, current, exposure, body } = data
  const { view } = reader
  requireView(
    exposure.state === 'ready'
      ? view.exposure_id !== '' &&
          exposure.evidence_revision === view.evidence_revision &&
          exposure.profile === view.profile
      : view.exposure_id === ''
  )
  requireView(!current || (peak && peak.score >= current.score && peak.day <= current.day))
  const local = personalRisk(data, { claims, card, kind }, dict)
  requireView(local.unknown_words.length === 0)
  if (peak) {
    for (const reason of local.reasons) {
      if (reason.word === 'model')
        reason.plain = `The highest still-valid model score was ${peak.score} (${peak.level}) on ${peak.day}.`
    }
  }
  if (confirmation && levelRank(confirmation.floor) > levelRank(rulesWordOf(local.reasons))) {
    Object.assign(
      local,
      riskOf({ rulesWord: confirmation.floor, modelWord: local.model_word, score: local.score })
    )
    local.reasons.push({
      word: 'confirmation',
      level: confirmation.floor,
      question: 'evidence',
      standing: 'proven',
      plain: 'A confirmed act sets the minimum risk level.',
      value: confirmation.act_day,
    })
  }
  const result = withBody(local, body)
  return {
    kind,
    snapshot_id: view.snapshot_id,
    evidence_revision: view.evidence_revision,
    risk: {
      word: result.word,
      set_by: result.set_by,
      rules_word: result.rules_word === 'none' ? null : result.rules_word,
      model_word: peak?.level ?? null,
      peak,
      current,
      reasons: result.reasons,
      confirmation,
      body:
        body && result.raised_by
          ? {
              ...body,
              raised_by: result.raised_by,
              reason: twinReasonPlain(body.twin_address, body.level),
            }
          : body,
    },
    exposure,
  }
}

function legacyDetails(reader: Reader, { network, address }: Identity, full: boolean) {
  const detail = reader.get(network, 'facts', address, facts)
  const dict = reader.get(network, 'dictionary', 'address-card', dictionary)
  const raw = personalRisk(reader.get(network, 'address', address, wallet), detail, dict)
  const partners = full ? reader.get(network, 'payment', address, payments).partners : []
  const patterns = partners.filter((partner) => {
    const { risk } = judge(reader, { network, address: partner.address }, dict)
    return (
      riskWordRank(risk.word) < riskWordRank('medium') &&
      risk.reasons.some((r) => r.question === 'judgement')
    )
  }).length
  return { card: detail.card, patterns, mark: raw.mark_fallback }
}

type Wallet = z.infer<typeof wallet>

// Both wallets must carry the same pair decision. Verify every visible
// interval against its own receipt. A different interval on the losing side
// is verified by the graph when it seals the view.
function verifySupport(native: Wallet, evm: Wallet) {
  const body = native.body
  requireView(body && body.receipts.length === 2)
  const sides = [native, evm]
  const ranks = sides.map((s) => levelRank(s.confirmation?.floor ?? 'none'))
  const rank = Math.max(...ranks, ...sides.map((s) => levelRank(s.peak?.level ?? 'none')))
  requireView(
    levelRank(body.level) === rank && body.confirmed === sides.some((s) => !!s.confirmation)
  )
  const a = native.peak
  const b = evm.peak
  const right = !!b && (!a || b.score > a.score || (b.score === a.score && b.day < a.day))
  const winner = right ? b : a
  const fromEvm = winner ? right : ranks[1] > ranks[0]
  requireView(body.set_by_side === (fromEvm ? 'bittensor_evm' : 'bittensor'))
  requireView(body.score === (winner?.score ?? null))
  for (const [i, side] of sides.entries()) {
    if (!winner) {
      requireView(body.receipts[i] === (side.confirmation?.receipt ?? side.fold_id))
      continue
    }
    const observation = [side.peak, side.current].find((s) => s?.day === winner.day)
    if (observation) requireView(observation.receipt === body.receipts[i])
  }
}

async function verifyPairs(reader: Reader, ids: Identity[]) {
  const pairs = ids.flatMap(({ network, address }) => {
    const side = reader.get(network, 'address', address, wallet)
    const { body } = side
    if (!body) return []
    requireView(network === 'bittensor' || network === 'bittensor_evm')
    const other = network === 'bittensor' ? 'bittensor_evm' : 'bittensor'
    requireView(canonical(other, body.twin_address) === body.twin_address)
    return [{ address, body, other, side }]
  })
  await reader.load(
    pairs.map(({ body, other }) => ({ network: other, kind: 'address', key: body.twin_address }))
  )
  for (const { address, body, other, side } of pairs) {
    const twin = reader.get(other, 'address', body.twin_address, wallet)
    requireView(isDeepStrictEqual(twin.body, { ...body, twin_address: address }))
    if (other === 'bittensor') verifySupport(twin, side)
    else verifySupport(side, twin)
  }
}

async function assess(
  reader: Reader,
  ids: Identity[],
  full: (id: Identity) => boolean = () => true
) {
  await reader.load(
    ids.flatMap((id) => queries(id, 'full').filter((q) => q.kind !== 'payment' || full(id)))
  )
  const dictionaries = new Map(
    [...new Set(ids.map((id) => id.network))].map((net) => [
      net,
      reader.get(net, 'dictionary', 'address-card', dictionary),
    ])
  )
  const screens = ids.map((id) =>
    full(id)
      ? reader.get(id.network, 'payment', id.address, payments)
      : {
          partners: [],
          limits: ['Screen only. Direct payments were not checked.'],
          left_out: 0,
          exchange_ends: [],
          senders_read: false,
        }
  )
  await reader.load(
    screens.flatMap((s, i) =>
      s.partners.flatMap((p) => queries({ network: ids[i].network, address: p.address }, 'partner'))
    )
  )
  await verifyPairs(reader, [
    ...ids,
    ...screens.flatMap((s, i) =>
      s.partners.map((p) => ({ network: ids[i].network, address: p.address }))
    ),
  ])
  return ids.map(({ network, address }, i) => {
    const dict = dictionaries.get(network)
    requireView(dict)
    const { partners, limits, left_out, exchange_ends, senders_read } = screens[i]
    for (const end of exchange_ends) requireView(canonical(network, end.address) === end.address)
    requireView(
      senders_read ||
        (!partners.some((p) => p.direction === 'sent_to_subject') &&
          !exchange_ends.some((e) => e.direction === 'sent_to_subject'))
    )
    const inbound = partners.filter((p) => p.direction === 'sent_to_subject').length
    requireView(inbound <= PARTNER_LIMIT && partners.length - inbound <= PARTNER_LIMIT)
    const flagged = partners.flatMap((p) => {
      const { risk, kind } = judge(reader, { network, address: p.address }, dict)
      requireView(kind !== 'token' && !isZeroAddress(p.address))
      return riskWordRank(risk.word) >= riskWordRank('medium')
        ? [{ ...p, risk_word: risk.word, set_by: risk.set_by, reasons: risk.reasons }]
        : []
    })
    const { delegate } = reader.get(
      network,
      'delegation',
      address,
      z.strictObject({ delegate: text.nullable() })
    )
    if (delegate) requireView(canonical(network, delegate) === delegate)
    return {
      ...judge(reader, { network, address }, dict),
      exchange_ends,
      senders_read,
      counterparties: {
        checked: partners.length,
        flagged: flagged.length,
        left_out,
        partners: flagged,
        limits,
      },
      registry_name: reader.get(
        network,
        'registry',
        address,
        z.strictObject({ name: text.nullable() })
      ).name,
      delegate,
      authorizations: reader.get(network, 'authorization', address, z.array(text)),
    }
  })
}

type Vote = { word: RiskWord; set_by: SetBy; address: string; usd: number | null }
function highest(votes: Vote[]) {
  let best: Vote | undefined
  for (const candidate of votes) {
    if (candidate.word === 'unscored') continue
    const difference = best ? riskWordRank(candidate.word) - riskWordRank(best.word) : 1
    if (difference > 0 || (difference === 0 && (candidate.usd ?? 0) > (best?.usd ?? 0)))
      best = candidate
  }
  return {
    word: { scale: 'risk', value: best?.word ?? 'unscored', set_by: best?.set_by ?? 'none' },
    raised_by: best?.address ?? null,
  }
}

function absentAddress(reader: Reader, id: string) {
  const { snapshot_id, evidence_revision, profile, exposure_id } = reader.view
  const risk = {
    word: 'unscored' as const,
    set_by: 'none' as const,
    rules_word: null,
    model_word: null,
    peak: null,
    current: null,
    reasons: [],
    confirmation: null,
    body: null,
  }
  return {
    subject: { kind: 'address', id },
    risk,
    ...highest([{ ...risk, address: id, usd: null }]),
    parties: [],
    kind: 'unknown' as const,
    snapshot_id,
    evidence_revision,
    registry_name: null,
    delegate: null,
    authorizations: [],
    exchange_ends: [],
    senders_read: false,
    exposure: exposure_id
      ? { state: 'ready' as const, evidence_revision, profile, paths: [] }
      : { state: 'updating' as const },
    counterparties: {
      checked: 0,
      flagged: 0,
      left_out: 0,
      partners: [],
      limits: ['Address absent. No payments read.'],
    },
  }
}

async function read(
  reader: Reader,
  tool: RiskTool,
  net: z.infer<typeof network>,
  id: string,
  me: string | null
) {
  const cut = reader.cut(net)
  if (tool === 'aml_address_risk') {
    const [own] = await assess(reader, [{ network: net, address: id }])
    return {
      subject: { kind: 'address', id },
      ...highest([{ ...own.risk, address: id, usd: null }]),
      parties: [],
      ...own,
    }
  }
  const tx = tool === 'aml_transaction_risk'
  await reader.load([{ network: net, kind: tx ? 'transaction' : 'holder', key: id }])
  const data = tx
    ? reader.get(net, 'transaction', id, transaction)
    : reader.get(net, 'holder', id, holder)
  if ('found' in data)
    return { subject: { kind: 'transaction', id }, parties: [], reads: reader.reads, me }
  if ('block_height' in data)
    requireView(data.block_height <= cut.height && data.parties.some((p) => p.network === net))
  else
    requireView(
      data.holder_hash === cut.holder_hash &&
        data.holders_through_block === cut.holders_through_block
    )
  if ('block_height' in data) {
    const sides = new Set(
      data.parties.filter((p) => p.network === net && p.address === me).map((p) => p.side)
    )
    const sent = me !== null && data.movements.some((m) => m.from_address === me)
    const received = me !== null && data.movements.some((m) => m.to_address === me)
    const direction =
      me === null
        ? null
        : sent && received
          ? 'both'
          : sent
            ? 'sent'
            : received
              ? 'received'
              : !sides.size
                ? 'not_a_party'
                : sides.size > 1 || sides.has('both')
                  ? 'both'
                  : sides.has('input')
                    ? 'sent'
                    : 'received'
    const side_checked =
      direction === 'received' ? 'input' : direction === 'sent' ? 'output' : 'both'
    const grouped = new Map<string, z.infer<typeof party> & { roles: string[] }>()
    for (const p of data.parties) {
      if ((p.network === net && p.address === me) || isZeroAddress(p.address)) continue
      const k = JSON.stringify([p.network, p.address])
      const existing = grouped.get(k)
      if (!existing) grouped.set(k, { ...p, roles: [p.role] })
      else {
        requireView(existing.usd === p.usd)
        if (existing.side !== p.side) existing.side = 'both'
        if (!existing.roles.includes(p.role)) existing.roles.push(p.role)
      }
    }
    const ids = [...grouped.values()]
    await reader.load(ids.flatMap((id) => queries(id, 'partner')))
    await verifyPairs(reader, ids)
    const screened = ids.map((p) => {
      const dict = reader.get(p.network, 'dictionary', 'address-card', dictionary)
      const { risk } = judge(reader, p, dict)
      const rows = data.movements.filter(
        (m) => p.network === net && (m.from_address === p.address || m.to_address === p.address)
      )
      const sum = (field: 'from_address' | 'to_address') =>
        rows.reduce<number | null>(
          (n, m) =>
            m.relationship === 'TRANSFER' && m[field] === p.address && m.usd !== null
              ? (n ?? 0) + m.usd
              : n,
          null
        )
      const dust =
        p.usd !== null &&
        p.usd < DUST_FLOOR_USD &&
        !rows.some((m) => m.price_missing && m.amount !== '0')
      const counterparty =
        me !== null && rows.some((m) => m.from_address === me || m.to_address === me)
      return {
        ...p,
        risk,
        usd_in: sum('to_address'),
        usd_out: sum('from_address'),
        usd_moved: p.usd ?? 0,
        dust,
        counterparty,
      }
    })
    const checks = selectFullChecks(
      screened.map((p) => ({ ...p, address: JSON.stringify([p.network, p.address]) })),
      side_checked,
      (p) => p.counterparty,
      (p) => p.risk
    )
    const answers = await assess(reader, ids, (p) =>
      checks.has(JSON.stringify([p.network, p.address]))
    )
    const parties = screened.map(({ usd_moved, counterparty, ...p }, i) => {
      const full_check_reason = checks.get(JSON.stringify([p.network, p.address])) ?? null
      return {
        ...p,
        ...answers[i],
        check: full_check_reason ? 'full' : 'screen',
        full_check_reason,
      }
    })
    const groups = [...new Set(parties.map((p) => p.network))].map((network) => {
      const local = parties.filter((p) => p.network === network)
      const rows = new Map(
        local.map(({ address }) => {
          const { card } = reader.get(network, 'facts', address, facts)
          const { marks } = reader.get(network, 'address', address, wallet)
          return [address, { ...card, node_labels: marks }]
        })
      )
      const findings = groupedTouches(
        local.map((p) => ({
          ...p,
          screen: p.risk,
          partners: p.check === 'full' ? p.counterparties.partners : [],
        })),
        rows
      )
      return { network, findings }
    })
    const family = (name: keyof (typeof groups)[number]['findings']) =>
      groups.flatMap(({ network, findings }) => findings[name].map((t) => ({ ...t, network })))
    const touches = {
      malicious: family('malicious'),
      sanctioned: family('sanctioned'),
      mixer: family('mixer'),
      pattern: family('pattern'),
    }
    const source_of_funds = parties
      .filter((p) => p.check === 'full' && p.side !== 'output')
      .map((p) => ({
        network: p.network,
        address: p.address,
        roles: p.roles,
        senders_read: p.senders_read,
        exchanges: p.exchange_ends.filter((e) => e.direction === 'sent_to_subject'),
        risky_senders: p.counterparties.partners.filter((e) => e.direction === 'sent_to_subject'),
      }))
    const votes = parties
      .filter((p) => side_checked === 'both' || p.side === 'both' || p.side === side_checked)
      .map((p) => ({
        address: p.address,
        usd: p.usd,
        ...raisingWordOf({
          screen: { ...p.risk, kind: p.kind, rules_word: p.risk.rules_word ?? 'none' },
        }),
      }))
    return {
      subject: { kind: 'transaction', id },
      ...highest(votes),
      parties,
      side_checked,
      me,
      direction,
      reads: reader.reads,
      touches,
      source_of_funds,
      movements: data.movements,
      movements_truncated: data.movements_truncated,
      block_height: data.block_height,
    }
  }
  requireView(
    data.pools_found >= data.pools.length &&
      data.pools_truncated === data.pools_found > data.pools.length
  )
  const listings = new Map(data.pools.map((p) => [p.pool, p]))
  requireView(listings.size === data.pools.length)
  const nested = new Map<string, z.infer<typeof party>>()
  const key = (network: string, address: string, role: string) =>
    JSON.stringify([network, address, role])
  function include(address: string, role: string, usd: number | null) {
    const k = key(net, address, role)
    if (!nested.has(k)) nested.set(k, { network: net, address, role, side: 'both', usd })
  }
  // The holder projection orders gas senders oldest first, without a USD floor.
  let gas = 0
  for (const p of data.parties) {
    const k = key(p.network, p.address, p.role)
    if (p.role === 'gas_wallet' && !nested.has(k) && ++gas > 3) continue
    nested.set(k, p)
  }
  for (const p of data.pools) {
    requireView(canonical(net, p.pool) === p.pool)
    if (!p.is_manager) include(p.pool, 'pool', null)
    for (const a of p.adders) include(a.address, 'adder', a.tokens_worth_usd)
    for (const r of p.removers) include(r.address, 'remover', r.tokens_worth_usd)
  }
  const ids = [...nested.values()]
  const [own, ...answers] = await assess(reader, [{ network: net, address: id }, ...ids])
  requireView(own.kind === 'token' || own.kind === 'pool')
  const parties = ids.map((p, i) => ({ ...p, ...answers[i] }))
  const byRole = new Map(parties.map((p) => [key(p.network, p.address, p.role), p]))
  const pool_tokens = parties.filter((p) => p.role === 'pool_token' || p.role === 'token')
  if (own.kind === 'pool') {
    const subject = listings.get(id)
    requireView(subject)
    if (!subject.is_manager) {
      requireView(subject.detail && pool_tokens.length === 2)
      requireView(new Set(pool_tokens.map((p) => p.address)).size === 2)
      requireView(
        pool_tokens.every((p) => p.kind === 'token' && p.network === net && p.address !== id)
      )
    }
  }
  const pools = data.pools.map((p) => {
    const answer = p.is_manager ? null : (byRole.get(key(net, p.pool, 'pool')) ?? null)
    requireView(p.is_manager || answer?.kind === 'pool')
    const providers = (role: string, list: typeof p.adders) =>
      list.map((provider) => {
        const assessed = byRole.get(key(net, provider.address, role))
        requireView(assessed)
        return { ...assessed, ...provider, usd: provider.tokens_worth_usd }
      })
    return {
      ...p,
      ...(p.is_manager ? { pools_inside: null } : {}),
      answer,
      risk: answer?.risk ?? null,
      adders: providers('adder', p.adders),
      removers: providers('remover', p.removers),
    }
  })
  const votes = parties
    .filter(
      (p) =>
        p.role === 'founder' ||
        (p.role === 'pool' && p.network === net && pools.some((row) => row.answer === p))
    )
    .map((p) => ({ ...p.risk, address: p.address, usd: null }))
  const single = (role: string) => {
    const matches = parties.filter((p) => p.role === role)
    requireView(matches.length <= 1)
    return matches[0] ?? null
  }
  return {
    asked_as: own.kind,
    founder: single('founder'),
    factory: single('factory'),
    deployer: single('deployer'),
    gas_wallets: parties.filter((p) => p.role === 'gas_wallet'),
    pool_tokens,
    pools,
    pools_found: data.pools_found,
    pools_truncated: data.pools_truncated,
    parties_truncated: data.parties_truncated,
    subject: { kind: 'token', id },
    ...highest([{ ...own.risk, address: id, usd: null }, ...votes]),
    parties,
    ...own,
    holders_through_block: cut.holders_through_block,
  }
}

/** A server without the version 3 view still answers. The reply says which version it is. */
function withVersionTwoNote(reply: ToolReply): ToolReply {
  const answer = reply.structuredContent
  if (reply.isError || !Array.isArray(answer.not_read)) return reply
  const structuredContent = {
    ...answer,
    not_read: [
      ...answer.not_read,
      {
        part: 'result_version',
        code: 'not_served',
        reason: 'The server does not offer version 3 yet. This is the version 2 answer: its exposure covers direct payments only.',
      },
    ],
  }
  return { ...reply, structuredContent, content: [{ type: 'text', text: JSON.stringify(structuredContent, null, 2) }] }
}

const SERVER_STATES = new Set(['rate_limited', 'timeout', 'graph_unreachable'])

/**
 * A request limit, a timeout or a lost connection, with what to do about it. Null for a wrong shape,
 * for anything about a payment, and for every text that names no such state.
 */
function serverState(error: unknown): Failure | null {
  if (error instanceof PaymentRequiredError || error instanceof z.ZodError) return null
  const message = error instanceof Error ? error.message : String(error)
  if (/payment|x402|\b402\b/i.test(message)) return null
  const read = readToolText(message)
  if (read.kind !== 'error' || !SERVER_STATES.has(read.detail.code)) return null
  return read.detail.code === 'timeout'
    ? { ...read.detail, fix: 'The graph did not answer in time. Send the same request once more.' }
    : read.detail
}

/** Why a check has no answer. One reading for both versions. */
function failureOf(error: unknown, reading: boolean): Failure {
  if (error instanceof PaymentRequiredError)
    return {
      code: 'payment_required',
      rule: 'A paid read could not continue.',
      fix: 'Check the account allowance and payment settings before making another request.',
    }
  return (
    serverState(error) ?? {
      code: 'risk_view_unavailable',
      rule: reading
        ? 'A consistent risk view could not be verified.'
        : 'Check the network and identifier, and leave out the cursor.',
      fix: 'Check the request and retry the whole read.',
    }
  )
}

export async function handleRiskVersion(
  tool: RiskTool,
  args: unknown,
  call: RiskViewCall | undefined,
  legacy: () => Promise<ToolReply>,
  policy: 'compatible' | 'require-view' = 'compatible'
): Promise<ToolReply> {
  const request = z.record(z.string(), z.unknown()).safeParse(args).data ?? {}
  const version = request.result_version === undefined ? 2 : request.result_version
  if (version === 2 && !call) return legacy()
  if (version !== 2 && version !== 3)
    return respond(tool, args, failedWith('invalid_result_version: choose 2 or 3.'))
  // The version 3 view keys a transaction by its hash. An extrinsic has none there.
  if (version === 3 && tool === 'aml_transaction_risk' && parseTransactionId(String(request.network), request.tx_hash)?.kind === 'extrinsic')
    return versionedJudgement(tool, String(request.network), null, null, {
      code: 'invalid_argument',
      rule: 'result_version',
      fix: 'Read a Bittensor extrinsic with result_version 2.',
    })
  let net: z.infer<typeof network> | null = null
  let reading = false
  try {
    const raw =
      typeof request.network === 'string' ? request.network.trim().toLowerCase() : request.network
    if (version === 2 && !network.safeParse(raw).success) return legacy()
    net = network.parse(raw)
    requireView(tool !== 'aml_evm_token_risk' || net !== 'bittensor')
    requireView(
      request.cursor === undefined &&
        (request.surroundings === undefined || typeof request.surroundings === 'boolean')
    )
    const id =
      tool === 'aml_transaction_risk'
        ? hash.parse(text.parse(request.tx_hash).toLowerCase())
        : canonical(net, request.address)
    const me = request.me === undefined ? null : canonical(net, request.me)
    reading = true
    requireView(call)
    const offered =
      !call.available ||
      (await call.available().catch((error: unknown) => {
        assertGraphOpen(error)
        // The question met a limit or a lost connection. Version 2 reads by itself and gives the server's own reason.
        if (version === 2 && serverState(error)) return false
        throw error
      }))
    // A caller that needs paths cannot use or justify a second legacy read.
    if (policy === 'require-view') requireView(offered)
    if (!offered)
      return version === 2 ? legacy() : withVersionTwoNote(await legacy())
    const reader = await openRiskView(call, version)
    let absent = false
    if (tool === 'aml_address_risk') {
      await reader.load([{ network: net, kind: 'address', key: id }])
      const row = reader.get(
        net,
        'address',
        id,
        z.union([wallet, z.strictObject({ found: z.literal(false) })])
      )
      absent = 'found' in row
    }
    const body = absent ? absentAddress(reader, id) : await read(reader, tool, net, id, me)
    const drawing = request.surroundings ? draw(reader, net, body, absent) : undefined
    const answer = drawing ? { ...body, surroundings: drawing } : body
    reader.check()
    if (version === 2)
      return pinnedVersionTwo(
        tool,
        args,
        net,
        reader.cut(net).height,
        body,
        drawing,
        absent,
        (network, address, full) => legacyDetails(reader, { network, address }, full)
      )
    return versionedJudgement(tool, net, reader.cut(net).height, answer, undefined, absent)
  } catch (error) {
    assertGraphOpen(error)
    // Let the original validators describe malformed version 2 arguments before any read.
    if (version === 2 && !reading && request.cursor === undefined) return legacy()
    const failure = failureOf(error, reading)
    return version === 2
      ? respond(tool, args, refusedWith({ class: 'refused', example: '', ...failure }))
      : versionedJudgement(tool, net, null, null, failure)
  }
}

type Drawing = z.infer<typeof surroundings>
type Node = Drawing['nodes'][number]
type Network = Node['network']
export type Detail = ReturnType<typeof legacyDetails>
export type Answer = Awaited<ReturnType<typeof read>> | ReturnType<typeof absentAddress>

/** Only the materialized members are available here. Drawing cannot issue queries. */
function draw(
  reader: Pick<Reader, 'get' | 'view'>,
  net: Network,
  body: Answer,
  absent: boolean
): Drawing {
  const nodes = new Map<string, Node>()
  const links = new Map<string, Drawing['links'][number]>()
  const key = (network: Network, address: string) => network + ':' + address
  const add = (
    network: Network,
    address: string,
    role: string,
    row?: Pick<ReturnType<typeof judge>, 'kind' | 'risk'>,
    name: string | null = null,
    fallback: Node['kind'] = 'unknown'
  ) => {
    const id = key(network, address)
    if (!nodes.has(id))
      nodes.set(id, {
        network,
        address,
        role,
        name,
        kind: row?.kind ?? fallback,
        risk_word: row?.risk.word ?? 'unscored',
        model_level: row?.risk.model_word ?? null,
      })
  }
  function link(
    network: Network,
    from_address: string,
    to_address: string,
    link: string,
    tokens_worth_usd: number | null = null,
    first_seen_utc: string | null = null,
    last_seen_utc: string | null = null
  ) {
    const edge = {
      network,
      from_address,
      to_address,
      link,
      tokens_worth_usd,
      first_seen_utc,
      last_seen_utc,
    }
    links.set(JSON.stringify(edge), edge)
  }
  const id = body.subject.id
  if ('risk' in body) add(net, id, 'subject', body, body.registry_name)
  if ('movements' in body && body.me && body.direction !== 'not_a_party') add(net, body.me, 'me')
  const parties = body.parties
  const addParty = (p: (typeof parties)[number]) =>
    add(p.network, p.address, p.role, p, p.registry_name)
  if ('pools' in body) {
    for (const p of [body.founder, body.factory, body.deployer, ...body.gas_wallets])
      if (p) addParty(p)
    const deployer = body.factory ?? body.deployer ?? body.founder
    if (deployer?.network === net) link(net, deployer.address, id, 'DEPLOYED_CONTRACT')
    if (body.founder?.network === net)
      for (const gas of body.gas_wallets)
        if (gas.network === net) link(net, gas.address, body.founder.address, 'FLOWED_TO', gas.usd)
    for (const pool of body.pools) {
      add(
        net,
        pool.pool,
        'pool',
        pool.answer ?? undefined,
        pool.exchange ?? pool.answer?.registry_name,
        pool.is_manager ? 'contract' : 'pool'
      )
      for (const p of pool.adders)
        link(net, p.address, pool.pool, 'ADDED_LIQUIDITY', p.tokens_worth_usd)
      for (const p of pool.removers)
        link(net, pool.pool, p.address, 'REMOVED_LIQUIDITY', p.tokens_worth_usd)
    }
  }
  for (const p of parties) addParty(p)
  if ('movements' in body)
    for (const m of body.movements) {
      if (m.from_address && m.to_address)
        link(net, m.from_address, m.to_address, m.relationship, m.usd)
    }
  const drawn = new Set<string>()
  const dictionaries = new Map<Network, z.infer<typeof dictionary>>()
  function paymentsOf(network: Network, address: string) {
    if (drawn.has(key(network, address))) return
    drawn.add(key(network, address))
    const { partners, exchange_ends } = reader.get(network, 'payment', address, payments)
    const dict =
      dictionaries.get(network) ?? reader.get(network, 'dictionary', 'address-card', dictionary)
    dictionaries.set(network, dict)
    for (const p of partners) {
      if (nodes.has(key(network, p.address))) continue
      const end = exchange_ends.find((e) => e.address === p.address)
      add(
        network,
        p.address,
        end ? 'exchange_end' : 'partner',
        judge(reader, { network, address: p.address }, dict),
        end?.exchange
      )
    }
    for (const end of exchange_ends)
      add(network, end.address, 'exchange_end', undefined, end.exchange)
    for (const p of [...partners, ...exchange_ends]) {
      const sent = p.direction === 'sent_to_subject'
      link(
        network,
        sent ? p.address : address,
        sent ? address : p.address,
        'FLOWED_TO',
        p.tokens_worth_usd,
        p.first_seen_utc,
        p.last_seen_utc
      )
    }
  }
  if ('risk' in body && !absent) paymentsOf(net, id)
  for (const p of parties)
    if (!('check' in p) || p.check === 'full') paymentsOf(p.network, p.address)
  const kept = [...nodes.values()].slice(0, SURROUNDINGS_NODE_LIMIT)
  const listed = new Set(kept.map((n) => key(n.network, n.address)))
  return {
    nodes: kept,
    links: [...links.values()].filter(
      (l) => listed.has(key(l.network, l.from_address)) && listed.has(key(l.network, l.to_address))
    ),
    truncated:
      nodes.size > kept.length ||
      ('pools' in body && (body.pools_truncated || body.parties_truncated)) ||
      ('movements' in body && body.movements_truncated),
  }
}
