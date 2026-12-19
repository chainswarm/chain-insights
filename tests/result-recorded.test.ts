// The result.v2 schemas against the raw replies recorded on the staging
// endpoint (tests/fixtures/result-v2/raw), and each schema rule from both
// sides: a test that fails when the rule is loosened, and a test that fails
// when real data is refused.
//
// The fit (tests/helpers/recorded-replies.ts) runs the 21 dedicated tools
// through the proxy's own reply builders, and the two graph reads through a
// fit held to what a builder may do.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { INVESTIGATION_TOOLS, type InvestigationTool } from '../src/mcp/result/core.js'
import { ReasonSchema, STANDINGS, SumsSchema, readStanding } from '../src/mcp/result/bodies.js'
import { rawOutcome } from '../src/mcp/result/raw-outcome.js'
import { checkReply } from '../src/mcp/result/tools.js'
import { fitRecording, rawRecordings, type Json, type RawRecording } from './helpers/recorded-replies.js'
import { madeUpAddress, sampleReply } from './helpers/result-samples.js'

const root = join(import.meta.dirname, '..')
const recordings = rawRecordings()

function recording(file: string): RawRecording {
  const found = recordings.find((rec) => rec.file === file)
  if (!found) throw new Error(`no recording ${file}`)
  return found
}

function fitted(file: string): Json {
  const result = fitRecording(recording(file))
  if (!result.ok) throw new Error(`${file} is not fitted: ${result.why}`)
  return result.reply
}

function accepts(tool: InvestigationTool, reply: unknown): boolean {
  return checkReply(tool, reply).ok
}

function withBody(reply: Json, change: (body: Json) => Json): Json {
  return { ...reply, body: change(reply.body as Json) }
}

describe('the recorded raw replies, through the schemas (a smoke check of the fit)', () => {
  it('reads the new recordings of every tool, and every fitted reply passes its schema', () => {
    const perTool = new Map<InvestigationTool, { read: number; fitted: number }>()
    const refused: string[] = []
    const fitRefused: string[] = []
    const waiting: string[] = []
    for (const rec of recordings) {
      const counts = perTool.get(rec.tool) ?? { read: 0, fitted: 0 }
      counts.read += 1
      const result = fitRecording(rec)
      if (result.ok) {
        counts.fitted += 1
        const check = checkReply(rec.tool, result.reply)
        if (!check.ok) refused.push(`${rec.file}: ${check.paths.join(', ')}`)
      } else if (result.why.startsWith('no fit yet') || result.why.startsWith('a not-found text')) {
        waiting.push(`${rec.file}: ${result.why}`)
      } else {
        fitRefused.push(`${rec.file}: ${result.why}`)
      }
      perTool.set(rec.tool, counts)
    }
    for (const tool of INVESTIGATION_TOOLS) {
      const counts = perTool.get(tool) ?? { read: 0, fitted: 0 }
      console.log(`raw ${tool} read=${counts.read} fitted=${counts.fitted}`)
    }
    const read = recordings.length
    const fit = [...perTool.values()].reduce((sum, counts) => sum + counts.fitted, 0)
    console.log(`raw_recordings=${read} fitted=${fit} waiting_for_builder=${waiting.length} tools_read=${perTool.size}`)
    for (const line of waiting) console.log(`not fitted: ${line}`)
    expect(perTool.size).toBe(INVESTIGATION_TOOLS.length)
    expect(fitRefused).toEqual([])
    expect(refused).toEqual([])
    // Every recording fits: the builders place every key of every tool's answer.
    expect(waiting).toEqual([])
  })

  it('reads no recording whose content is a rate limit', () => {
    const limited = recordings.filter((rec) => {
      const verdict = rawOutcome(rec.tool, rec.reply)
      return verdict.case === 'failed' && verdict.code === 'rate_limited'
    })
    expect(limited.map((rec) => rec.file)).toEqual([])
    expect(recordings.filter((rec) => /too many requests/i.test(JSON.stringify(rec.reply))).map((rec) => rec.file)).toEqual([])
  })

  it('refuses a fit when the raw reply holds a key the fit does not name', () => {
    const rec = recording('aml_address_risk/found.robinhood.json')
    const structured = rec.reply.structuredContent as Json
    const result = fitRecording({ ...rec, reply: { ...rec.reply, structuredContent: { ...structured, pools_seen: 3 } } })
    expect(result).toEqual({ ok: false, why: expect.stringContaining('pools_seen') })
  })

  it('takes network and found from the reply: the Bittensor reply says bittensor, the not-found says false', () => {
    expect(fitted('aml_address_risk/found.bittensor.json')).toMatchObject({ network: 'bittensor', found: true })
    expect(fitted('aml_address_risk/not_found.robinhood.json')).toMatchObject({ network: 'robinhood', found: false })
    expect(fitted('graph_query/found.bittensor.json')).toMatchObject({ network: 'bittensor', found: null })
  })
})

describe('reason standing: the words the card registries hold', () => {
  const registryStandings = readdirSync(join(root, 'registry'))
    .filter((name) => /^address-card.*\.json$/.test(name))
    .flatMap((name) => [...readFileSync(join(root, 'registry', name), 'utf8').matchAll(/"standing":\s*"([^"]*)"/g)].map((match) => match[1]))

  it('accepts every standing the registries hold, as read by readStanding', () => {
    expect(registryStandings).toContain('reported')
    const refused = registryStandings.filter(
      (word) => !ReasonSchema.safeParse({ plain: 'p', ...readStanding(word), code: null }).success || readStanding(word).standing === 'unknown'
    )
    expect(refused).toEqual([])
  })

  it('refuses a standing outside the list unless it is read: a new word becomes unknown with server_word', () => {
    expect(ReasonSchema.safeParse({ plain: 'p', standing: 'rumoured', code: null }).success).toBe(false)
    expect(ReasonSchema.safeParse({ plain: 'p', ...readStanding('rumoured'), code: null }).success).toBe(true)
    expect(ReasonSchema.safeParse({ plain: 'p', standing: 'proven', server_word: 'rumoured', code: null }).success).toBe(false)
    expect(STANDINGS).toEqual(['proven', 'reported', 'predicted', 'unknown'])
  })
})

describe('the judgement subject', () => {
  const deployer = sampleReply('aml_evm_deployer_screen')

  it('allows a subject with no kind only beside found false', () => {
    const notPlaced = (found: boolean | null): boolean =>
      accepts('aml_evm_deployer_screen', withBody({ ...deployer, found }, (body) => ({ ...body, subject: { kind: null, id: madeUpAddress(9) } })))
    expect(notPlaced(false)).toBe(true)
    expect(notPlaced(true)).toBe(false)
    expect(notPlaced(null)).toBe(false)
  })

  it('takes a kind the tool judges, never another', () => {
    const kind = (value: string): boolean =>
      accepts('aml_evm_deployer_screen', withBody(deployer, (body) => ({ ...body, subject: { kind: value, id: madeUpAddress(9) } })))
    expect(kind('token')).toBe(true)
    expect(kind('deployer')).toBe(true)
    expect(kind('address')).toBe(false)
  })

  it('accepts the real risk replies, a word of the risk scale on the address', () => {
    for (const file of ['aml_address_risk/found.robinhood.json', 'aml_address_risk/found.bittensor.json', 'aml_address_risk/not_found.robinhood.json']) {
      expect(checkReply('aml_address_risk', fitted(file)), file).toEqual({ ok: true })
    }
    const word = (fitted('aml_address_risk/found.robinhood.json').body as Json).word as Json
    expect(word).toMatchObject({ scale: 'risk', value: 'unscored', set_by: 'none' })
  })
})

describe('paging values that are not cursors', () => {
  it('refuses a tool offset or a day in page.cursor', () => {
    const reply = sampleReply('meta_evm_token_lookup')
    const withCursor = (cursor: string): boolean => accepts('meta_evm_token_lookup', { ...reply, page: { ...(reply.page as Json), handle: 'local', cursor } })
    expect(withCursor('15')).toBe(false)
    expect(withCursor('2026-07-29')).toBe(false)
  })

  it('carries next_offset and next_to_day of the real replies as a next read, and the schema accepts them', () => {
    const lookup = fitted('meta_evm_token_lookup/found.robinhood.json')
    expect(lookup.next).toEqual([expect.objectContaining({ tool: 'meta_evm_token_lookup', arguments: expect.objectContaining({ offset: 15 }) })])
    expect((lookup.page as Json).cursor).toBeNull()
    expect(checkReply('meta_evm_token_lookup', lookup)).toEqual({ ok: true })
    const record = fitted('trade_wallet_record/found.robinhood.json')
    expect(record.next).toEqual([expect.objectContaining({ tool: 'trade_wallet_record', arguments: expect.objectContaining({ to_day: '2026-07-29' }) })])
    expect(checkReply('trade_wallet_record', record)).toEqual({ ok: true })
  })
})

describe('sums', () => {
  it('refuses a text among the sums', () => {
    expect(SumsSchema.safeParse({ swaps: 3, source: 'full sums' }).success).toBe(false)
    expect(SumsSchema.safeParse({ swaps: '3' }).success).toBe(false)
  })

  it('accepts the totals of the real volume reply: numbers and null, the source text in detail', () => {
    const reply = fitted('trade_evm_volume_origin/found.robinhood.json')
    const body = reply.body as Json
    expect(body.sums).toMatchObject({ swaps: expect.any(Number), liquidity_added_usd: null })
    expect((body.detail as Json).totals_source).toEqual(expect.any(String))
    expect(checkReply('trade_evm_volume_origin', reply)).toEqual({ ok: true })
    expect(checkReply('trade_evm_volume_origin', fitted('trade_evm_volume_origin/not_found.robinhood.json'))).toEqual({ ok: true })
  })
})

describe('the subnet sections', () => {
  it('fits the real reply with its four sections, and refuses to make up a section the reply lacks', () => {
    const rec = recording('trade_bittensor_subnet_activity/found.bittensor.json')
    expect(checkReply('trade_bittensor_subnet_activity', fitted(rec.file))).toEqual({ ok: true })
    const { wallets: _wallets, ...withoutWallets } = rec.reply.structuredContent as Json
    const result = fitRecording({ ...rec, reply: { ...rec.reply, structuredContent: withoutWallets } })
    expect(result).toEqual({ ok: false, why: expect.stringContaining('wallets') })
  })
})

describe('real shapes the schemas did not name: the window days and the matched registry entry', () => {
  it('keeps window.days of the counterparty read in detail; the strict window refuses it', () => {
    const reply = fitted('aml_top_counterparties/found.bittensor.json')
    const body = reply.body as Json
    expect((body.detail as Json).window_days).toBe(7)
    expect(checkReply('aml_top_counterparties', reply)).toEqual({ ok: true })
    expect(accepts('aml_top_counterparties', withBody(reply, (b) => ({ ...b, window: { ...(b.window as Json), days: 7 } })))).toBe(false)
  })

  it('says matched true and keeps the matched entry in detail; an object in matched is refused', () => {
    const reply = fitted('meta_evm_dex_lookup/found.robinhood.json')
    const body = reply.body as Json
    expect(body.matched).toBe(true)
    expect((body.detail as Json).match).toMatchObject({ dex: 'aero' })
    expect(checkReply('meta_evm_dex_lookup', reply)).toEqual({ ok: true })
    expect(accepts('meta_evm_dex_lookup', withBody(reply, (b) => ({ ...b, matched: (b.detail as Json).match })))).toBe(false)
    expect(fitted('meta_evm_dex_lookup/not_found.robinhood.json')).toMatchObject({ found: false, body: { matched: false } })
  })
})
