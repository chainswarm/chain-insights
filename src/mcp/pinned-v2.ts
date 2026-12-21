import type { z } from 'zod'
import type { RiskTool, surroundings } from './result/risk-v3.js'
import type { Answer, Detail } from './versioned-risk.js'
import { respond, type ToolOutcome } from './result/decide.js'
import { AML_ADDRESS_RISK_SCHEMA, EXPOSURE_FLOOR_USD, isZeroAddress } from './address-risk.js'

type Subject = Extract<Answer, { risk: unknown }>
type Party = Answer['parties'][number]
type Row = Subject | Party
type Details = (network: string, address: string, full: boolean) => Detail

/** Only materialized members enter these builders. No latest-only lookup is available. */
export function pinnedVersionTwo(
  tool: RiskTool,
  args: unknown,
  network: string,
  throughBlock: number,
  body: Answer,
  drawing: z.infer<typeof surroundings> | undefined,
  absent: boolean,
  details: Details
) {
  const answered = (structured: Record<string, unknown>): ToolOutcome => ({
    kind: 'answer',
    structured,
    throughBlock,
  })
  const id = body.subject.id
  const base = { network, ...(drawing ? { surroundings: drawing } : {}) }
  function addressAnswer(row: Row, full = true) {
    const n = 'network' in row ? row.network : network
    const address = 'address' in row ? row.address : id
    const more = absent ? null : details(n, address, full)
    const { word, set_by, reasons, rules_word, model_word, peak, current, body: twin } = row.risk
    const model = { level: model_word ?? 'not_scored', score: peak?.score ?? null, scored: !!peak }
    const card = more?.card
    const risk = {
      word,
      set_by,
      reasons,
      rules_word: rules_word ?? 'none',
      model_word: model.level,
      score: model.score,
      unknown_words: [],
      card_version: card?.card_version == null ? null : String(card.card_version),
      ...(more?.mark && set_by === 'mark' ? { mark_fallback: more.mark } : {}),
      ...(twin && 'raised_by' in twin ? { raised_by: twin.raised_by } : {}),
      ...(peak
        ? {
            peak_day: peak.day,
            current: current
              ? { day: current.day, level: current.level, score: current.score }
              : null,
            reading:
              `Highest valid score ${peak.score} on ${peak.day} (${peak.model_id}).` +
              (current
                ? ` Current score ${current.score} on ${current.day} (${current.model_id}).`
                : ''),
          }
        : {}),
    }
    const direct = row.counterparties
    return {
      schema: AML_ADDRESS_RISK_SCHEMA,
      tool: 'aml_address_risk',
      network: n,
      address,
      found: !absent,
      kind: row.kind,
      roles: [],
      behaviour: null,
      identity: card?.identity ? { word: card.identity, name: row.registry_name } : null,
      risk,
      model,
      exchange_ends: row.exchange_ends,
      exposure:
        absent || !full
          ? null
          : {
              floor_usd: EXPOSURE_FLOOR_USD,
              hub: isZeroAddress(address),
              degree_total: null,
              counterparties_read: direct.checked,
              left_out: direct.left_out,
              with_risk: direct.partners,
              truncated: direct.limits.length !== 0,
              pattern_partners: more?.patterns ?? 0,
            },
      ...(card?.malicious_labels?.length ? { labels: card.malicious_labels } : {}),
      ...(twin ? { body: twin } : {}),
      ...(row.delegate ? { delegation: { delegate: row.delegate } } : {}),
      ...(row.authorizations.length ? { auth_all: row.authorizations } : {}),
      not_read: absent
        ? []
        : direct.limits.map((reason) => ({ part: 'partners', code: 'cut', reason })),
    }
  }

  if ('pools' in body) {
    const own = addressAnswer(body)
    const party = (p: Party) => {
      const answer = addressAnswer(p)
      return { address: p.address, risk: answer.risk, answer }
    }
    const raised_by = !body.raised_by
      ? null
      : body.raised_by === id
        ? body.asked_as
        : body.raised_by === body.founder?.address
          ? 'founder'
          : 'pool'
    return respond(
      tool,
      args,
      answered({
        ...base,
        address: id,
        found: true,
        asked_as: body.asked_as,
        token:
          body.asked_as === 'token'
            ? { address: id, standard: null, created_utc: null, identity: own.identity }
            : null,
        risk: {
          word: body.word.value,
          set_by: body.word.set_by,
          own: own.risk,
          score: own.risk.score,
          raised_by,
          raised_by_address: body.raised_by,
        },
        model: own.model,
        exposure: own.exposure,
        exchange_ends: own.exchange_ends,
        founder: body.founder && party(body.founder),
        factory: body.factory && {
          ...party(body.factory),
          name: body.factory.registry_name,
          named_by: body.factory.registry_name ? 'registry' : null,
        },
        deployer: body.deployer && party(body.deployer),
        gas_wallets: body.gas_wallets.map(party),
        pool_tokens: body.pool_tokens.map(party),
        pools_found: body.pools_found,
        parties_truncated: body.parties_truncated,
        pools_truncated: body.pools_truncated,
        pools: body.pools.map((p) => {
          const owner = p.answer ? addressAnswer(p.answer) : null
          const providers = (rows: typeof p.adders) =>
            rows.map((a) => ({
              ...party(a),
              tokens_worth_usd: a.tokens_worth_usd,
              events: a.events,
              first_seen_height: a.first_seen_height,
              last_seen_height: a.last_seen_height,
            }))
          return {
            ...p,
            answer: owner,
            risk: owner?.risk ?? null,
            adders: providers(p.adders),
            removers: providers(p.removers),
          }
        }),
        deployment: null,
        holders: { through_block: body.holders_through_block },
        contract: null,
        liquidity_pull: null,
        not_read: own.not_read,
      })
    )
  }
  if ('risk' in body) return respond(tool, args, answered({ ...addressAnswer(body), ...base }))
  const tx = 'movements' in body ? body : null
  return respond(
    tool,
    args,
    answered({
      ...base,
      found: !!tx,
      me: body.me,
      transaction: { tx_hash: id, block_height: tx?.block_height ?? null },
      direction: tx?.direction ?? null,
      side_checked: tx?.side_checked ?? 'both',
      movements: tx?.movements ?? [],
      movements_truncated: tx?.movements_truncated ?? false,
      parties:
        tx?.parties.map((p) => {
          const { address, roles, side, usd_in, usd_out, dust, check, full_check_reason } = p
          const answer = addressAnswer(p, check === 'full')
          const { word, set_by, rules_word, reasons, model_word, reading } = answer.risk
          return {
            address,
            roles,
            side,
            usd_in,
            usd_out,
            dust,
            check,
            full_check_reason,
            screen: {
              word,
              set_by,
              rules_word,
              reasons,
              kind: p.kind,
              found: true,
              model_level: model_word,
              ...(reading ? { model_reading: reading } : {}),
            },
            answer: check === 'full' ? answer : null,
          }
        }) ?? [],
      touches: tx?.touches ?? { malicious: [], sanctioned: [], mixer: [], pattern: [] },
      source_of_funds: tx?.source_of_funds ?? [],
      reads: body.reads,
      not_read: [],
      risk: {
        word: tx?.word.value ?? 'unscored',
        set_by: tx?.word.set_by ?? 'none',
        raised_by: tx?.raised_by ?? null,
        raised_by_role: tx?.parties.find((p) => p.address === tx.raised_by)?.roles[0] ?? null,
      },
    })
  )
}
