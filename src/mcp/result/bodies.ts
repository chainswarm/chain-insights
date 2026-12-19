/**
 * The four bodies of `chain-insights.result.v2`, one per tool family.
 *
 *   query      columns, columns_source, rows, usage; a batch: members
 *   meta       kind catalogue (matched, candidates, source, detail),
 *              kind text (text), kind state (state)
 *   judgement  subject, word, reasons, exposure, detail
 *   trade      window, rows, sums, sections, detail
 *
 * Every body is a strict object: a key its family does not name is refused.
 * Only these parts are free and take any key: each row, each candidate,
 * `detail`, `exposure` and `state`.
 */

import * as z from 'zod'
import { RISK_WORDS } from '../risk-word.js'
import {
  ColumnSchema,
  ErrorDetailSchema,
  NotReadSchema,
  PageSchema,
  readWord,
} from './core.js'

/** A free row: its keys are the query's or the tool's. */
export const RowSchema = z.record(z.string(), z.unknown())
export type Row = z.infer<typeof RowSchema>

/** The free part of a body: the tool's own keys. */
export const DetailSchema = z.record(z.string(), z.unknown())
export type Detail = z.infer<typeof DetailSchema>

// ---------------------------------------------------------------------------
// query

export const UsageSchema = z
  .object({
    billed_units: z.number().min(0).nullable(),
    billed_by: z.string().nullable(),
    elapsed_ms: z.number().min(0).nullable(),
  })
  .strict()
export type Usage = z.infer<typeof UsageSchema>

const columnsSource = z.enum(['server', 'none'])

/** The body of `graph_query`: one result. */
export const QueryResultBodySchema = z
  .object({
    columns: z.array(ColumnSchema),
    columns_source: columnsSource,
    rows: z.array(RowSchema),
    usage: UsageSchema.nullable(),
  })
  .strict()

export const QueryMemberSchema = z
  .object({
    id: z.string(),
    columns: z.array(ColumnSchema),
    columns_source: columnsSource,
    rows: z.array(RowSchema),
    page: PageSchema,
    not_read: z.array(NotReadSchema),
    error_detail: ErrorDetailSchema.nullable(),
    usage: UsageSchema.nullable(),
  })
  .strict()

/** The body of `graph_query_batch`: its members, each with its own page. */
export const QueryBatchBodySchema = z.object({ members: z.array(QueryMemberSchema) }).strict()

export const QueryBodySchema = z.union([QueryResultBodySchema, QueryBatchBodySchema])
export type QueryBody = z.infer<typeof QueryBodySchema>

// ---------------------------------------------------------------------------
// meta

export const CatalogueSourceSchema = z
  .object({
    name: z.string(),
    version: z.string().nullable(),
    recorded_on: z.string().nullable(),
    cached: z.boolean().nullable(),
  })
  .strict()

export const MetaCatalogueBodySchema = z
  .object({
    kind: z.literal('catalogue'),
    matched: z.boolean(),
    candidates: z.array(RowSchema),
    source: CatalogueSourceSchema,
    detail: DetailSchema,
  })
  .strict()

export const MetaTextBodySchema = z.object({ kind: z.literal('text'), text: z.string() }).strict()

export const MetaStateBodySchema = z.object({ kind: z.literal('state'), state: DetailSchema }).strict()

export const MetaBodySchema = z.discriminatedUnion('kind', [
  MetaCatalogueBodySchema,
  MetaTextBodySchema,
  MetaStateBodySchema,
])
export type MetaBody = z.infer<typeof MetaBodySchema>

// ---------------------------------------------------------------------------
// judgement

/** The values a risk word may hold: cia's five, and `unknown` for a server word cia does not know. */
export const RISK_VALUES = [...RISK_WORDS, 'unknown'] as const
export type RiskValue = (typeof RISK_VALUES)[number]

export function readRiskWord(word: unknown): { value: RiskValue; server_word?: string } {
  const { word: value, server_word } = readWord(RISK_VALUES, 'unknown', word)
  return server_word === undefined ? { value } : { value, server_word }
}

/** Who set the word (src/mcp/risk-word.ts `SetBy`). */
export const SET_BY = ['rules', 'model', 'both', 'mark', 'none'] as const

export const RiskWordSchema = z
  .object({
    scale: z.literal('risk'),
    value: z.enum(RISK_VALUES),
    set_by: z.enum(SET_BY),
    server_word: z.string().optional(),
  })
  .strict()
  .refine((word) => word.server_word === undefined || word.value === 'unknown', {
    message: 'server_word only beside the value unknown',
    path: ['server_word'],
  })

/** An exchange role (deposit, hot_wallet, ...), or `none`: a role, never a risk level. */
export const ExchangeRoleWordSchema = z
  .object({
    scale: z.literal('exchange_role'),
    value: z.string().min(1),
    set_by: z.enum(SET_BY),
  })
  .strict()

export const WordSchema = z.union([RiskWordSchema, ExchangeRoleWordSchema])
export type Word = z.infer<typeof WordSchema>

export const ReasonSchema = z
  .object({
    plain: z.string(),
    standing: z.enum(['proven', 'predicted']),
    code: z.string().nullable(),
  })
  .strict()

export const SUBJECT_KINDS = ['address', 'token', 'transaction', 'deployer'] as const
export type SubjectKind = (typeof SUBJECT_KINDS)[number]

export const SubjectSchema = z
  .object({
    kind: z.enum(SUBJECT_KINDS),
    id: z.string().min(1),
  })
  .strict()

export const JudgementBodySchema = z
  .object({
    subject: SubjectSchema,
    word: WordSchema.nullable(),
    reasons: z.array(ReasonSchema),
    exposure: DetailSchema.nullable(),
    detail: DetailSchema,
  })
  .strict()
export type JudgementBody = z.infer<typeof JudgementBodySchema>

// ---------------------------------------------------------------------------
// trade

export const TradeWindowSchema = z
  .object({
    from_day: z.string().nullable(),
    to_day: z.string().nullable(),
    from_block: z.number().int().min(0).nullable(),
    to_block: z.number().int().min(0).nullable(),
  })
  .strict()

export const SumsSchema = z.record(z.string(), z.number().nullable())

export const SectionSchema = z
  .object({
    name: z.string().min(1),
    rows: z.array(RowSchema),
    sums: SumsSchema,
  })
  .strict()

export const TradeBodySchema = z
  .object({
    window: TradeWindowSchema.nullable(),
    rows: z.array(RowSchema),
    sums: SumsSchema,
    sections: z.array(SectionSchema),
    detail: DetailSchema,
  })
  .strict()
export type TradeBody = z.infer<typeof TradeBodySchema>

/** The four parts of `trade_subnet_activity`, always in this order. */
export const SUBNET_SECTIONS = ['summary', 'wallets', 'trades', 'sandwiches'] as const
