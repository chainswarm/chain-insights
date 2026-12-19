import { z } from 'zod'

export const ACCOUNT_TOOLS = [
  'meta_subscription_status',
  'meta_usage_status',
  'subscription_topup',
  'wallet_balance',
  'wallet_topup',
]
export const toolSchema = z.string().regex(/^\w+$/).brand<'ToolName'>()
export const skillSchema = z.string().startsWith('chain-insights-').brand<'SkillName'>()
const nameSchema = z.string().min(1).brand<'CaseName'>()
export type ToolName = z.infer<typeof toolSchema>
export type SkillName = z.infer<typeof skillSchema>
export type CaseName = z.infer<typeof nameSchema>
export type Family = 'evm' | 'bittensor'
export type ProofKind = 'calls' | 'reads' | 'plans'
export type RankedBy = 'name'
const styleSchema = z.enum(['tool-call', 'pasted-answer', 'plan-only'])
export type CaseStyle = z.infer<typeof styleSchema>
const numberSchema = z.int().nonnegative()
const matchSchema = z.union([
  z.literal('contains'),
  z.literal('not_contains'),
  z
    .string()
    .regex(/^count:\d+$/)
    .transform((value) => ({ n: Number(value.slice(6)) })),
])
const graderSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('tool_used'),
    tool: z.string().min(1),
    min: numberSchema.optional(),
    max: numberSchema.optional(),
  }),
  z.object({
    type: z.literal('regex'),
    pattern: z.string(),
    match: matchSchema,
    target: z.string().min(1),
  }),
  z.object({ type: z.literal('llm'), criteria: z.string().min(1) }),
  z.object({ type: z.literal('tool_order'), before: z.string().min(1), after: z.string().min(1) }),
])
export type Grader = z.infer<typeof graderSchema>
export const caseSchema = z
  .object({
    schema_version: z.literal('1.0'),
    name: nameSchema,
    tags: z.array(z.string()),
    execution: z.object({ prompt: z.string().min(1) }),
    graders: z.array(graderSchema),
    text: z.string(),
  })
  .transform(({ name, tags, execution, graders, text }, ctx) => {
    const styles = tags.filter((tag): tag is CaseStyle =>
      styleSchema.options.some((style) => style === tag)
    )
    if (styles.length !== 1) {
      ctx.addIssue({ code: 'custom', message: 'expected one style tag' })
      return z.NEVER
    }
    return { name, style: styles[0], tags, prompt: execution.prompt, graders, text }
  })
export type EvalCase = z.infer<typeof caseSchema>
export const groupsSchema = z.object({
  families: z.array(z.object({ name: z.string(), layers: z.array(z.string()) })),
})
export type SkillItem = { name: SkillName; doors: ToolName[] }
export type SkillText = SkillItem & { text: string }
export type Inventory = {
  schema: 'eval-coverage.inventory.v1'
  tools: ToolName[]
  account_tools_left_out: string[]
  skills: SkillItem[]
  families: Family[]
  layer_groups: z.infer<typeof groupsSchema>['families']
}
export type TreeParts = Pick<Inventory, 'tools' | 'layer_groups'> & {
  skills: SkillText[]
  cases: EvalCase[]
  recorded: ReadonlyMap<ToolName, ReadonlySet<string>>
  /** The tools the proxy registers with a declared output schema (`outputSchema: TOOL_RESULT_SCHEMAS.<tool>`). */
  output_schemas: ReadonlySet<string>
  /** The tools that have a tool family (`TOOL_FAMILY` of src/mcp/result/core.ts). */
  families: ReadonlySet<string>
}
export type Proof = { case: CaseName; tool: ToolName; kind: ProofKind; families: Family[] }
export type CoverageRow = Record<ProofKind | Family | 'proof' | 'named_only', number> & {
  tool: ToolName
  skills: SkillName[]
  door_of: SkillName[]
  cases: Proof[]
}
export const countsSchema = z.strictObject({
  cases: numberSchema,
  skills: numberSchema,
  tools: numberSchema,
  account_tools_left_out: numberSchema,
  tools_without_proof: numberSchema,
  tools_without_skill: numberSchema,
  tools_without_output_schema: numberSchema,
  tools_without_family: numberSchema,
  cases_without_proof: numberSchema,
  cases_without_family: numberSchema,
})
export type CountNumbers = z.infer<typeof countsSchema>
export type Coverage = {
  schema: 'eval-coverage.coverage.v1'
  ranked_by: RankedBy
  counts: CountNumbers
  rows: CoverageRow[]
  tools_without_proof: ToolName[]
  tools_without_skill: ToolName[]
  tools_without_output_schema: ToolName[]
  tools_without_family: ToolName[]
  cases_without_proof: CaseName[]
  cases_without_family: CaseName[]
}

export const CANON_FILES = [
  'package.json',
  'package-lock.json',
  'plugin/.claude-plugin/plugin.json',
  'plugin/.mcp.json',
]
export const LEFT_OUT = ['.github/', 'CHANGELOG.md', 'eval-coverage/']
export type TrackedFile = { path: string; mode: string; id: string }
const digestSchema = z
  .string()
  .regex(/^[0-9a-f]{64}$/)
  .brand<'Digest'>()
export type Digest = z.infer<typeof digestSchema>
export const STEP_NAMES = [
  'inventory',
  'count',
  'judge',
  'close_gaps',
  'dependents',
  'checkpoint',
] as const
const reasonSchema = z.enum([
  'endpoint_unreachable',
  'judge_unavailable',
  'control_failed',
  'drafter_unavailable',
  'eval_unavailable',
  'recording_refused',
  'code_search_unavailable',
  'clone_unreadable',
  'hotfix',
])
const stepSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('done') }),
  z.strictObject({ state: z.enum(['could_not_run', 'not_run']), reason: reasonSchema }),
])
export type StepRecord = z.infer<typeof stepSchema>
const totalsSchema = z.strictObject({
  rules: numberSchema,
  covered: numberSchema,
  uncovered: numberSchema,
  doubts: numberSchema,
  unjudged: numberSchema,
})
export const checkpointSchema = z
  .strictObject({
    schema: z.literal('eval-coverage.checkpoint.v1'),
    digest: digestSchema,
    steps: z.record(z.enum(STEP_NAMES), stepSchema),
    counts: countsSchema,
    judged: totalsSchema.nullable(),
  })
  .refine(
    ({ steps, judged }) => steps.judge.state !== 'done' || judged?.unjudged === 0,
    'incomplete totals'
  )
  .refine(
    ({ steps, judged }) => steps.judge.state !== 'not_run' || judged === null,
    'unexpected totals'
  )
export type Checkpoint = z.infer<typeof checkpointSchema>
export type CheckResult =
  | { kind: 'fresh'; steps_done: number }
  | { kind: 'no_checkpoint' }
  | { kind: 'not_readable'; reason: string }
  | { kind: 'older_than_tree' }
  | { kind: 'counts_not_fresh'; count: keyof CountNumbers }

export function firstFault(error: z.ZodError) {
  const issue = error.issues[0]
  return [...issue.path, issue.message].join(' ').split(/\r?\n/)[0]
}
