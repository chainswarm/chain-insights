// The MCP library checks a declared outputSchema on every call: the server
// checks a success reply before it leaves, the client checks every reply that
// carries structured content, an error reply too. One tool of each dedicated
// family runs here through an in-process client and server of the SDK, with
// a good reply and an error reply.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { afterEach, describe, expect, it } from 'vitest'
import { outcomeOfReply, type DedicatedTool, type Json } from '../src/mcp/result/build.js'
import { failedWith, respond, type ToolReply } from '../src/mcp/result/decide.js'
import { TOOL_RESULT_SCHEMAS } from '../src/mcp/result/tools.js'
import { rawRecordings } from './helpers/recorded-replies.js'
import { readV2 } from './helpers/v2-reply.js'

type Handler = (args: Json) => ToolReply

const open: Array<{ close: () => Promise<void> }> = []
afterEach(async () => {
  await Promise.all(open.splice(0).map((item) => item.close()))
})

/** A server with one tool and its declared schema, and a client that has listed it. */
async function connect(tool: DedicatedTool, handler: Handler): Promise<Client> {
  const server = new McpServer({ name: 'result-check', version: '0.0.0' })
  server.registerTool(tool, { description: tool, outputSchema: TOOL_RESULT_SCHEMAS[tool] }, async () => handler({}))
  const client = new Client({ name: 'result-check-client', version: '0.0.0' })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverSide), client.connect(clientSide)])
  open.push(client, server)
  const listed = await client.listTools()
  expect(listed.tools.find((item) => item.name === tool)?.outputSchema).toMatchObject({ type: 'object' })
  return client
}

/** The good reply of a recorded raw reply, through the proxy's own builder. */
function recordedGood(file: string, tool: DedicatedTool): ToolReply {
  const rec = rawRecordings().find((item) => item.file === file)
  if (!rec) throw new Error(`no recording ${file}`)
  return respond(tool, rec.arguments, outcomeOfReply(tool, rec.reply))
}

const FAMILIES = [
  ['judgement', 'aml_address_risk', 'aml_address_risk/found.robinhood.json', 'invalid_address: address is required: 0x plus 40 hex characters.'],
  ['trade', 'trade_smart_flow', 'trade_smart_flow/found.robinhood.json', 'invalid_day: day is a UTC day, YYYY-MM-DD.'],
  ['meta', 'meta_dex_lookup', 'meta_dex_lookup/found.robinhood.json', 'invalid_name: name must be the exchange name as text'],
] as const

describe('the SDK checks the declared schema on a real call', () => {
  it.each(FAMILIES)('%s (%s): a good reply passes the server and the client', async (_family, tool, file) => {
    const client = await connect(tool, () => recordedGood(file, tool))
    const result = await client.callTool({ name: tool, arguments: {} })
    const { reply, isError } = readV2(result)
    expect(isError).toBe(false)
    expect(reply.tool).toBe(tool)
  })

  it.each(FAMILIES)('%s (%s): an error reply passes the client check too', async (_family, tool, _file, text) => {
    const client = await connect(tool, () => respond(tool, { network: 'robinhood' }, failedWith(text)))
    const result = await client.callTool({ name: tool, arguments: {} })
    const { reply, error, isError } = readV2(result)
    expect(isError).toBe(true)
    expect(reply.body).toBeNull()
    expect(error).toMatchObject({ code: 'invalid_argument', class: 'refused' })
  })

  it('a success reply with a stray body key never reaches the host: the server refuses it', async () => {
    const client = await connect('trade_smart_flow', () => {
      const good = recordedGood('trade_smart_flow/found.robinhood.json', 'trade_smart_flow')
      const reply = good.structuredContent
      return { ...good, structuredContent: { ...reply, body: { ...(reply.body as Json), stray: 1 } } }
    })
    const result = await client.callTool({ name: 'trade_smart_flow', arguments: {} })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('Output validation error')
    expect(result.structuredContent).toBeUndefined()
  })

  it('an error reply that breaks the schema is refused by the client, where the server does not look', async () => {
    const client = await connect('meta_dex_lookup', () => {
      const error = respond('meta_dex_lookup', { network: 'robinhood' }, failedWith('invalid_name: name must be the exchange name as text'))
      return { ...error, structuredContent: { ...error.structuredContent, body: { kind: 'catalogue' } } }
    })
    await expect(client.callTool({ name: 'meta_dex_lookup', arguments: {} })).rejects.toThrow(/does not match the tool's output schema|Structured content/i)
  })
})
