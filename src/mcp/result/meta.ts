/**
 * The replies of the eight meta tools: a catalogue (what the graph, a
 * registry or a lookup holds), a text (the rules, the help) or the state of
 * the session's settings, built from each tool's own answer.
 *
 *   tool                        kind        candidates
 *   meta_schema                 catalogue   one per layer
 *   meta_network_capabilities   catalogue   one per network
 *   meta_evm_dex_lookup             catalogue   the exchanges
 *   meta_exchange_lookup        catalogue   the exchanges
 *   meta_evm_token_lookup           catalogue   the contracts of a symbol
 *   meta_rules, meta_help       text        their text, also as the text block
 *   meta_session_context        state       shared, setting, mining
 *
 * A read-on offset (`next_offset`) is a `next` read with the same tool, never
 * a cursor. A part the tool could not read is in `not_read`: meta_schema of a
 * network it could not check never says `found: true`.
 */

import type { MetaDexLookupResult } from '../dex-tool.js'
import type { MetaExchangeLookupResult } from '../exchange-tool.js'
import type { GraphSchemaDocument } from '../graph-schema.js'
import type { MetaTokenLookupResult } from '../token-lookup.js'
import { readCount } from './core.js'
import { readToolText } from './errors.js'
import {
  BuildRefused,
  decideWith,
  detailIn,
  failure,
  namedKeys,
  networkOf,
  objectOf,
  pageOf,
  records,
  reply,
  replyOf,
  text,
  unnamedOf,
  type BuildReply,
  type Json,
  type Placement,
  type Placements,
  type ReplyDecision,
  type ToolBuilder,
} from './build.js'
import { rawOutcome } from './raw-outcome.js'

export type MetaTool =
  | 'meta_schema'
  | 'meta_rules'
  | 'meta_help'
  | 'meta_network_capabilities'
  | 'meta_session_context'
  | 'meta_evm_dex_lookup'
  | 'meta_exchange_lookup'
  | 'meta_evm_token_lookup'

function source(name: string, version: string | null, recordedOn: string | null, cached: boolean | null): Json {
  return { name, version, recorded_on: recordedOn, cached }
}

// ---------------------------------------------------------------------------
// meta_rules, meta_help

const textTool: ToolBuilder = {
  build: ({ text: body }, ctx) =>
    reply(
      replyOf(ctx.tool, {
        network: null,
        found: null,
        through_block: null,
        not_read: [],
        page: pageOf(0, null, false),
        body: { kind: 'text', text: body },
      })
    ),
}

// ---------------------------------------------------------------------------
// meta_schema

export const SCHEMA_PLACES = {
  schema: 'dropped',
  network: 'core',
  built_at: 'body',
  source: 'body',
  cached: 'body',
  billed_units: 'detail',
  layers: 'body',
  swap_links: 'detail',
  address_card: 'detail',
  notes: 'detail',
  not_read: 'not_read',
} as const satisfies Placements<GraphSchemaDocument>

/** The part of meta_schema that checks the network: when it was not read, the network was not checked. */
export const SCHEMA_NETWORK_PART = 'network_capabilities'

/** The code of a part a read could not read: the cause's own code, read from its words. */
function partCode(reason: string): string {
  const reading = readToolText(reason)
  return reading.kind === 'error' ? reading.detail.code : 'not_found'
}

const schema: ToolBuilder = {
  build: ({ structured }, ctx) => {
    const raw = structured ?? {}
    unnamedOf(ctx, '', raw, namedKeys(SCHEMA_PLACES))
    const layers = objectOf(raw.layers)
    const candidates = layers
      ? Object.entries(layers).flatMap(([layer, value]) => {
          const entry = objectOf(value)
          return entry === null ? [] : [{ layer, ...entry }]
        })
      : []
    const notRead = records(raw.not_read).map((entry, index) => {
      unnamedOf(ctx, `not_read[${index}]`, entry, ['part', 'reason'])
      const part = text(entry.part)
      const reason = text(entry.reason)
      if (part === null || part === '' || reason === null || reason === '') {
        throw new BuildRefused(`not_read.${index}`, 'a part not read with no part or reason')
      }
      return { part, code: partCode(reason), reason }
    })
    // A network the tool could not check is not found, and never found either: null.
    const checked = !notRead.some((entry) => entry.part === SCHEMA_NETWORK_PART)
    return reply(
      replyOf('meta_schema', {
        network: networkOf(ctx.tool, raw, ctx.arguments),
        found: checked && candidates.length > 0 ? true : null,
        through_block: null,
        not_read: notRead,
        page: pageOf(candidates.length, candidates.length, false),
        body: {
          kind: 'catalogue',
          matched: candidates.length > 0,
          candidates,
          source: source(text(raw.source) ?? '', null, text(raw.built_at), typeof raw.cached === 'boolean' ? raw.cached : null),
          detail: detailIn(raw, SCHEMA_PLACES),
        },
      })
    )
  },
}

// ---------------------------------------------------------------------------
// meta_network_capabilities

export const CAPABILITIES_PLACES = {
  schema: 'dropped',
  tool: 'dropped',
  hint: 'core',
  facts: 'body',
} as const satisfies Readonly<Record<string, Placement>>

const capabilities: ToolBuilder = {
  build: ({ structured }, ctx) => {
    const raw = structured ?? {}
    unnamedOf(ctx, '', raw, namedKeys(CAPABILITIES_PLACES))
    const facts = objectOf(raw.facts) ?? {}
    const factsExtra = unnamedOf(ctx, 'facts', facts, ['capabilities'])
    const caps = objectOf(facts.capabilities) ?? {}
    const networks = records(caps.networks)
    const { networks: _networks, ...rest } = caps
    return reply(
      replyOf('meta_network_capabilities', {
        network: null,
        found: null,
        through_block: null,
        not_read: [],
        page: pageOf(networks.length, networks.length, false),
        hint: text(raw.hint),
        body: {
          kind: 'catalogue',
          matched: networks.length > 0,
          candidates: networks,
          source: source('graph server', text(caps.schema), null, null),
          detail: { ...rest, ...factsExtra, ...detailIn(raw, CAPABILITIES_PLACES) },
        },
      })
    )
  },
}

// ---------------------------------------------------------------------------
// meta_session_context

export const SESSION_CONTEXT_PLACES = {
  shared: 'body',
  setting: 'body',
  mining: 'body',
  error: 'core',
} as const satisfies Readonly<Record<string, Placement>>

/** The state is the whole answer but the error: every key goes in, in its order. */
const SESSION_CONTEXT_PLACES_IN_STATE = { ...SESSION_CONTEXT_PLACES, shared: 'detail', setting: 'detail', mining: 'detail' } as const satisfies Readonly<
  Record<string, Placement>
>

const sessionContext: ToolBuilder = {
  build: ({ structured }, ctx) => {
    const raw = structured ?? {}
    unnamedOf(ctx, '', raw, namedKeys(SESSION_CONTEXT_PLACES))
    // The session context was not sent: the error, never a state that says it was.
    const error = text(raw.error)
    if (error !== null) {
      const reading = readToolText(error)
      return failure(
        reading.kind === 'error' ? reading.detail : { code: 'upstream_failed', rule: 'session_context', class: 'failed', fix: error, example: '' }
      )
    }
    return reply(
      replyOf('meta_session_context', {
        network: null,
        found: null,
        through_block: null,
        not_read: [],
        page: pageOf(0, null, false),
        body: { kind: 'state', state: detailIn(raw, SESSION_CONTEXT_PLACES_IN_STATE) },
      })
    )
  },
}

// ---------------------------------------------------------------------------
// meta_evm_token_lookup

export const TOKEN_LOOKUP_PLACES = {
  schema: 'dropped',
  network: 'core',
  query: 'detail',
  matched_on: 'detail',
  candidates: 'body',
  truncated: 'core',
  match_count: 'core',
  offset: 'detail',
  next_offset: 'core',
  creators_read: 'detail',
  first_seen_after_verified: 'detail',
  hint: 'core',
} as const satisfies Placements<MetaTokenLookupResult>

const tokenLookup: ToolBuilder = {
  build: ({ structured }, ctx) => {
    const raw = structured ?? {}
    unnamedOf(ctx, '', raw, namedKeys(TOKEN_LOOKUP_PLACES))
    const candidates = records(raw.candidates)
    const network = networkOf(ctx.tool, raw, ctx.arguments)
    const nextOffset = readCount(raw.next_offset)
    const verdict = rawOutcome('meta_evm_token_lookup', { structuredContent: raw })
    return reply(
      replyOf('meta_evm_token_lookup', {
        network,
        found: verdict.case === 'found' ? true : verdict.case === 'not_found' ? false : null,
        through_block: null,
        not_read: [],
        // The next candidates are a read of the same tool from next_offset: never a cursor.
        next:
          nextOffset === null
            ? []
            : [{ tool: 'meta_evm_token_lookup', arguments: { network, symbol: raw.query, offset: nextOffset }, why: 'The next candidates of the same symbol.' }],
        page: pageOf(candidates.length, readCount(raw.match_count), raw.truncated === true),
        hint: text(raw.hint),
        body: {
          kind: 'catalogue',
          matched: candidates.length > 0,
          candidates,
          source: source('graph', null, null, null),
          detail: detailIn(raw, TOKEN_LOOKUP_PLACES),
        },
      })
    )
  },
}

// ---------------------------------------------------------------------------
// meta_evm_dex_lookup, meta_exchange_lookup

export const DEX_LOOKUP_PLACES = {
  schema: 'dropped',
  network: 'core',
  registry_version: 'body',
  registry_source: 'body',
  matched: 'body',
  took_for: 'detail',
  candidates: 'body',
  covered: 'detail',
  exchanges: 'detail',
  families: 'detail',
  swap_links: 'detail',
  notes: 'detail',
  hint: 'core',
} as const satisfies Placements<MetaDexLookupResult>

export const EXCHANGE_LOOKUP_PLACES = {
  schema: 'dropped',
  network: 'core',
  registry_version: 'body',
  registry_source: 'body',
  recorded_on: 'body',
  matched: 'body',
  took_for: 'detail',
  candidates: 'body',
  listed: 'detail',
  exchanges: 'detail',
  hint: 'core',
} as const satisfies Placements<MetaExchangeLookupResult>

function registryLookup(places: Readonly<Record<string, Placement>>): ToolBuilder {
  return {
    build: ({ structured }, ctx) => {
      const raw = structured ?? {}
      unnamedOf(ctx, '', raw, namedKeys(places))
      // `matched` says whether a match came; the matched entry itself goes to detail.match.
      const match = objectOf(raw.matched)
      const candidates = records(raw.candidates)
      const version = readCount(raw.registry_version)
      return reply(
        replyOf(ctx.tool, {
          network: networkOf(ctx.tool, raw, ctx.arguments),
          found: match !== null,
          through_block: null,
          not_read: [],
          page: pageOf(candidates.length, candidates.length, false),
          hint: text(raw.hint),
          body: {
            kind: 'catalogue',
            matched: match !== null,
            candidates,
            // The source is where the registry copy came from: fetched, cached, packaged or none.
            source: source(text(raw.registry_source) ?? 'registry', version === null ? null : String(version), text(raw.recorded_on), raw.registry_source === 'cached'),
            detail: { ...detailIn(raw, places), match },
          },
        })
      )
    },
  }
}

export const META_BUILDERS: Record<MetaTool, ToolBuilder> = {
  meta_schema: schema,
  meta_rules: textTool,
  meta_help: textTool,
  meta_network_capabilities: capabilities,
  meta_session_context: sessionContext,
  meta_evm_dex_lookup: registryLookup(DEX_LOOKUP_PLACES),
  meta_exchange_lookup: registryLookup(EXCHANGE_LOOKUP_PLACES),
  meta_evm_token_lookup: tokenLookup,
}

/** The reply of one call of a meta tool. Pure. */
export function decideMetaReply(command: BuildReply<MetaTool>): ReplyDecision {
  return decideWith(META_BUILDERS, command)
}
