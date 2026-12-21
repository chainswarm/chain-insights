import * as z from 'zod'
import { rowRisk, isZeroAddress, PARTNER_LIMIT } from './address-risk.js'
import { parseNetworkAddress } from './network-address.js'
import { withBody, twinReasonPlain } from './body-risk.js'
import { raisingWordOf } from './transaction-risk.js'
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
import { versionedJudgement } from './result/judgement.js'
import {
  count,
  hash,
  kind,
  network,
  party,
  payment,
  text,
  wallet,
  type RiskTool,
} from './result/risk-v3.js'
import { failedWith, respond, type ToolReply } from './result/decide.js'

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
  partners: z.array(payment).max(2 * PARTNER_LIMIT),
  left_out: count,
  limits: z.array(text),
})
const transaction = z.strictObject({ block_height: count, parties: z.array(party).nonempty() })
const holder = z.strictObject({
  holders_through_block: count,
  holder_hash: hash,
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

function judge(reader: Reader, { network, address }: Identity, dict: z.infer<typeof dictionary>) {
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
  const local = rowRisk(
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
  requireView(local.unknown_words.length === 0)
  if (
    local.set_by !== 'mark' &&
    confirmation &&
    levelRank(confirmation.floor) > levelRank(rulesWordOf(local.reasons))
  ) {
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
  if (body) {
    const twinNetwork = body.twin_address.startsWith('0x') ? 'bittensor_evm' : 'bittensor'
    requireView(
      body.twin_address !== address &&
        canonical(twinNetwork, body.twin_address) === body.twin_address
    )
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

async function assess(reader: Reader, ids: Identity[]) {
  await reader.load(ids.flatMap((id) => queries(id, 'full')))
  const dictionaries = new Map(
    [...new Set(ids.map((id) => id.network))].map((net) => [
      net,
      reader.get(net, 'dictionary', 'address-card', dictionary),
    ])
  )
  const screens = ids.map(({ network, address }) =>
    reader.get(network, 'payment', address, payments)
  )
  await reader.load(
    screens.flatMap((s, i) =>
      s.partners.flatMap((p) => queries({ network: ids[i].network, address: p.address }, 'partner'))
    )
  )
  return ids.map(({ network, address }, i) => {
    const dict = dictionaries.get(network)
    requireView(dict)
    const { partners, limits, left_out } = screens[i]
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

async function read(reader: Reader, tool: RiskTool, net: string, id: string, me: string | null) {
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
  if ('block_height' in data)
    requireView(data.block_height <= cut.height && data.parties.some((p) => p.network === net))
  else
    requireView(
      data.holder_hash === cut.holder_hash &&
        data.holders_through_block === cut.holders_through_block
    )
  const answers = await assess(
    reader,
    tx ? data.parties : [...data.parties, { network: net, address: id }]
  )
  const parties = data.parties.map((p, i) => ({ ...p, ...answers[i] }))
  if ('block_height' in data) {
    const sides = new Set(
      parties.filter((p) => p.network === net && p.address === me).map((p) => p.side)
    )
    const side_checked =
      sides.size === 1 && sides.has('input')
        ? 'output'
        : sides.size === 1 && sides.has('output')
          ? 'input'
          : 'both'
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
      block_height: data.block_height,
    }
  }
  const own = answers[parties.length]
  requireView(own.kind === 'token' || own.kind === 'pool')
  const votes = parties
    .filter((p) => p.role === 'founder' || p.role === 'pool')
    .map((p) => ({ ...p.risk, address: p.address, usd: null }))
  return {
    subject: { kind: 'token', id },
    ...highest([{ ...own.risk, address: id, usd: null }, ...votes]),
    parties,
    ...own,
    holders_through_block: cut.holders_through_block,
  }
}

export async function handleRiskVersion(
  tool: RiskTool,
  args: unknown,
  call: RiskViewCall | undefined,
  legacy: () => Promise<ToolReply>
): Promise<ToolReply> {
  const request = z.record(z.string(), z.unknown()).safeParse(args).data ?? {}
  if (request.result_version === undefined || request.result_version === 2) return legacy()
  if (request.result_version !== 3)
    return respond(tool, args, failedWith('invalid_result_version: choose 2 or 3.'))
  let net: string | null = null
  let reading = false
  try {
    net = network.parse(request.network)
    requireView(tool !== 'aml_evm_token_risk' || net !== 'bittensor')
    requireView(
      request.cursor === undefined &&
        (request.surroundings === undefined || request.surroundings === false)
    )
    const id =
      tool === 'aml_transaction_risk'
        ? hash.parse(text.parse(request.tx_hash).toLowerCase())
        : canonical(net, request.address)
    const me = request.me === undefined ? null : canonical(net, request.me)
    reading = true
    requireView(call)
    const reader = await openRiskView(call)
    const body = await read(reader, tool, net, id, me)
    reader.check()
    return versionedJudgement(tool, net, reader.cut(net).height, body)
  } catch {
    return versionedJudgement(
      tool,
      net,
      null,
      null,
      reading
        ? 'A consistent risk view could not be verified.'
        : 'Check the network and identifier. Request version 3 without surroundings or a cursor.'
    )
  }
}
