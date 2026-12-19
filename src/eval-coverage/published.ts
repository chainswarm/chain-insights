// The published coverage file: for each investigation tool the package offers,
// how many eval cases prove it. The count reads the repository tree, which
// does not ship; this file is the count at one package version, so a program
// with only the installed package can read it.
import { z } from 'zod'
import type { Coverage } from './types.js'

export const PUBLISHED_COVERAGE_FILE = 'eval-coverage/coverage.json'
export const PUBLISHED_COVERAGE_SCHEMA = 'eval-coverage.coverage.v2'
export const PUBLISHED_COVERAGE_SCHEMA_FILE = 'schemas/eval-coverage.v2.json'
/** The one command that rewrites the file (and the repository's own tables). */
export const REWRITE_COMMAND = 'npm run eval:coverage -- count'

const countSchema = z.int().nonnegative()
const skillsSchema = z.array(z.string().regex(/^chain-insights-[\w-]+$/))

const PublishedRowSchema = z
  .strictObject({
    tool: z.string().regex(/^\w+$/).describe('The tool name, as the MCP server lists it.'),
    proof: countSchema.describe(
      'The eval cases that prove the tool: calls + reads + plans. 0 means no eval case proves the tool yet.'
    ),
    calls: countSchema.describe('Cases that call the tool and read its recorded answer.'),
    reads: countSchema.describe('Cases that read a recorded answer of the tool pasted into the question.'),
    plans: countSchema.describe('Cases whose answer must name the tool in its plan.'),
    evm: countSchema.describe('Proving cases about an EVM chain.'),
    bittensor: countSchema.describe('Proving cases about Bittensor.'),
    named_only: countSchema.describe('Cases that name the tool but do not prove it.'),
    skills: skillsSchema.describe('The skills of the package whose text names the tool.'),
    door_of: skillsSchema.describe('The skills that name the tool as their door.'),
  })
  .describe('One investigation tool and its proof count.')

export const PublishedCoverageSchema = z.strictObject({
  schema: z.literal(PUBLISHED_COVERAGE_SCHEMA),
  version: z
    .string()
    .regex(/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/)
    .describe('The package version the count was made at.'),
  eval_cases: countSchema.describe('The eval cases the count read.'),
  tools: z
    .array(PublishedRowSchema)
    .describe('Every investigation tool the package offers, sorted by name. Account tools are left out.'),
  tools_without_proof: z
    .array(z.string().regex(/^\w+$/))
    .describe('The tools whose proof is 0, sorted by name.'),
})
export type PublishedCoverage = z.infer<typeof PublishedCoverageSchema>

/** The published document of one count, in a fixed key order. */
export function publishedOf(coverage: Coverage, version: string): PublishedCoverage {
  return PublishedCoverageSchema.parse({
    schema: PUBLISHED_COVERAGE_SCHEMA,
    version,
    eval_cases: coverage.counts.cases,
    tools: coverage.rows.map((row) => ({
      tool: row.tool,
      proof: row.proof,
      calls: row.calls,
      reads: row.reads,
      plans: row.plans,
      evm: row.evm,
      bittensor: row.bittensor,
      named_only: row.named_only,
      skills: row.skills,
      door_of: row.door_of,
    })),
    tools_without_proof: coverage.tools_without_proof,
  })
}

export function renderPublished(document: PublishedCoverage): string {
  return JSON.stringify(document, null, 2) + '\n'
}

/** The published JSON Schema of the file: draft 2020-12, sorted keys, stable text. */
export function publishedJsonSchemaText(): string {
  const generated = z.toJSONSchema(PublishedCoverageSchema, {
    target: 'draft-2020-12',
    unrepresentable: 'throw',
  }) as Record<string, unknown>
  const { $schema: _schema, ...definition } = generated
  const document = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: PUBLISHED_COVERAGE_SCHEMA,
    title: 'Eval coverage of the Chain Insights tools',
    description: `The file ${PUBLISHED_COVERAGE_FILE} of the npm package: for each investigation tool the package offers, how many eval cases prove it, counted at the package version it names. A tool with proof 0 has no eval case yet.`,
    ...definition,
  }
  return JSON.stringify(sorted(document), null, 2) + '\n'
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted)
  if (typeof value !== 'object' || value === null) return value
  const record = value as Record<string, unknown>
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, sorted(record[key])])
  )
}
