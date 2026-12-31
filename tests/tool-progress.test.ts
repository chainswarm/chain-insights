import { expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { installToolLogging } from '../src/mcp/proxy.js'
import { OFFERED_INVESTIGATION_TOOLS } from '../src/mcp/result/core.js'
import { withRateLimitRetry } from '../src/mcp/rate-limit.js'

it('routes progress by request across tool registrations, nested reads and concurrent callers', async () => {
  const server = new McpServer({ name: 'tools', version: '1' })
  const client = new Client({ name: 'reader', version: '1' })
  const [front, back] = InMemoryTransport.createLinkedPair()
  const logger = { info: async () => {}, error: async () => {} }
  installToolLogging(server, logger as never)
  const reply = { content: [{ type: 'text' as const, text: 'answer' }] }
  for (const name of OFFERED_INVESTIGATION_TOOLS) {
    server.registerTool(name, { inputSchema: {} }, async () => {
      if (name !== 'aml_money_trail') return reply
      let attempt = 0
      return withRateLimitRetry(
        async () => {
          if (!attempt++) throw new Error('429 retry after 1 second')
          return reply
        },
        async () => {}
      )
    })
  }
  server.registerTool('without_input', {}, async () => reply)
  await server.connect(back)
  await client.connect(front)
  try {
    const tools = (await client.listTools()).tools
    expect(tools.length).toBe(OFFERED_INVESTIGATION_TOOLS.length + 1)
    await Promise.all(
      tools.map(async ({ name }) => {
        const updates: unknown[] = []
        const result = await client.callTool({ name, arguments: {} }, undefined, {
          onprogress: (p) => {
            updates.push(p)
          },
        })
        expect(result.content).toEqual(reply.content)
        const stages =
          name === 'aml_money_trail'
            ? ['Started', 'Waiting for rate limit', 'Resuming']
            : ['Started']
        expect(updates).toEqual(stages.map((message, i) => ({ message, progress: i + 1 })))
      })
    )
    const sent: unknown[] = []
    const send = back.send.bind(back)
    back.send = async (msg, opts) => {
      if ('method' in msg && msg.method === 'notifications/progress') sent.push(msg)
      return send(msg, opts)
    }
    expect((await client.callTool({ name: 'aml_money_trail', arguments: {} })).content).toEqual(
      reply.content
    )
    expect(sent).toEqual([])
  } finally {
    await client.close()
    await server.close()
  }
})
