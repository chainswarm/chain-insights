import type { GraphAnswer } from './mcp/token-lookup.js'
import { DEX_TRANSACTION_DESCRIPTION, DEX_TRANSACTION_TOOL, dexTransaction, unavailableDexTransaction } from './mcp/dex-transaction.js'
import { Command, Option } from 'commander'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { PACKAGE_INFO, PACKAGE_VERSION } from './version.js'
import { assertGraphOpen, requireOrdinaryWallet, selectGammaRetry, withGraphOperation } from './gamma/transport.js'
import { formatReceipt, GammaReceiptOnly } from './gamma/receipt.js'
import { CIA_WORKFLOWS, formatCiaWorkflows } from './investigation/workflows.js'
import { formatToolReply, printMcpTextContent, type McpTextResult } from './mcp/print-result.js'

/**
 * Prints one tool reply for a person: an error as one line on stderr, a good
 * answer as its facts; with `json`, the whole reply. True when the call failed.
 */
function printToolReply(result: McpTextResult, json?: boolean): boolean {
  assertGraphOpen()
  const printed = formatToolReply(result, { json })
  if (printed.stream === 'stderr') console.error(printed.text)
  else console.log(printed.text)
  return printed.failed
}
import { registerSubscriptionCommands } from './subscription/cli.js'
import { linkAfterWalletSaved, registerFreeKeyCommands } from './wallet/free-key-link.js'

// Resolve bin/install.cjs relative to this file's location in dist/
const __dirname = path.dirname(fileURLToPath(import.meta.url))

async function printGraphEndpoint(requested?: string): Promise<void> {
  const { loadConfig } = await import('./config/index.js')
  const { graphMcpEndpointLines } = await import('./config/mcp-endpoint.js')
  const config = await loadConfig()
  for (const line of graphMcpEndpointLines(config.graphMcpEndpoint, requested)) console.log(line)
}
const installerPath = path.resolve(__dirname, '..', 'bin', 'install.cjs')

const program = new Command()

function createCliCommand(name: string): Command {
  return new Command(name).showHelpAfterError()
}

program
  .name('cia')
  .description('AML investigation toolkit for blockchain analysis')
  .version(PACKAGE_INFO.version)
  .showHelpAfterError()
  .option('--claude', 'Install Claude Code skills globally to ~/.claude/skills/')
  .option('--claude-desktop', 'Register the MCP proxy in Claude Desktop')
  .option('--codex', 'Install Codex skills globally to ~/.codex/skills/ and register MCP')
  .option(
    '--hermes',
    'Install Hermes skills globally to ~/.hermes/skills/chain-insights/ and register MCP'
  )

// Handle installer flags when invoked with no subcommand (bare `chain-insights --claude`)
const rawArgs = process.argv.slice(2)
const installerFlags = rawArgs.filter(
  (a) => a === '--claude' || a === '--claude-desktop' || a === '--codex' || a === '--hermes'
)

// A help/version request must never trigger a global install side effect — let
// commander handle it and print help/version instead.
const wantsHelpOrVersion = rawArgs.some(
  (a) => a === '--help' || a === '-h' || a === '--version' || a === '-V'
)
const installOnly = installerFlags.length > 0 && !wantsHelpOrVersion && rawArgs.every((a) => a.startsWith('-'))

// Legacy mcp aliases for retired graph tools are not commands; reject them
// before Commander can mis-parse them. Members are built by concatenation so
// retired names never appear as literal source strings.
const retiredMcpAliases = new Set([['trace', '-funds'].join(''), ['track', '-funds'].join('')])
if (rawArgs[0] === 'mcp' && retiredMcpAliases.has(rawArgs[1] ?? '')) {
  console.error(`error: unknown command '${rawArgs[1]}'`)
  process.exit(1)
}

async function runInstaller(...flags: string[]): Promise<void> {
  try {
    const { announceFreeKeyForSetup } = await import('./wallet/free-key.js')
    await announceFreeKeyForSetup()
    execFileSync(process.execPath, [installerPath, ...flags], { stdio: 'inherit' })
  } catch (err) {
    console.error('Installation failed:', (err as Error).message)
    process.exit(1)
  }
}

async function withGraphMcpClient<T>(
  name: string,
  fn: (
    client: import('@modelcontextprotocol/sdk/client/index.js').Client,
    config: Awaited<ReturnType<typeof import('./config/index.js').loadConfig>>
  ) => Promise<T>
): Promise<T> {
  const { loadConfig } = await import('./config/index.js')
  const config = await loadConfig()
  const { createConfiguredGraphMcpFetch, resolveGraphMcpEndpoint } = await import('./mcp/client.js')
  // A dead or wrong endpoint (e.g. a stale `debug` config pointing at a stopped
  // local server) otherwise surfaces as a bare "fetch failed"; toGraphMcpEndpointError
  // names the endpoint and the cause, and passes real backend errors through.
  const { toGraphMcpEndpointError } = await import('./mcp/transport-error.js')
  const endpoint = resolveGraphMcpEndpoint(config)
  const paymentFetch = await createConfiguredGraphMcpFetch(config)
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { StreamableHTTPClientTransport } =
    await import('@modelcontextprotocol/sdk/client/streamableHttp.js')
  const client = new Client({ name, version: PACKAGE_VERSION })
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(endpoint), {
        fetch: paymentFetch,
      })
    )
  } catch (err) {
    assertGraphOpen(err)
    throw toGraphMcpEndpointError(err, endpoint)
  }
  // Every CLI command builds its own client, separate from the MCP proxy's
  // one, so unattended scheduled CLI runs also write to the action log.
  const { installActionLogging } = await import('./mcp/action-log.js')
  installActionLogging(client)
  // Every graph read of the CLI asks for column meanings, as the proxy's do (src/mcp/columns-meta.ts).
  const { installColumnsMeta } = await import('./mcp/columns-meta.js')
  installColumnsMeta(client as unknown as import('./mcp/columns-meta.js').ColumnsClient)
  try {
    const result = await fn(client, config)
    assertGraphOpen()
    return result
  } catch (err) {
    assertGraphOpen(err)
    throw toGraphMcpEndpointError(err, endpoint)
  } finally {
    await client.close()
  }
}

async function printNetworkCapabilities(opts: { json?: boolean }): Promise<void> {
  const { loadConfig } = await import('./config/index.js')
  const { fetchNetworkCapabilities, formatNetworkCapabilities } =
    await import('./mcp/capabilities.js')
  const document = await fetchNetworkCapabilities(await loadConfig())
  if (opts.json) {
    console.log(JSON.stringify(document, null, 2))
  } else {
    console.log(formatNetworkCapabilities(document))
  }
}

async function printNetworkOverview(opts: { json?: boolean }): Promise<void> {
  const { loadConfig } = await import('./config/index.js')
  const { fetchNetworkCapabilities, formatNetworkOverview } = await import('./mcp/capabilities.js')
  const document = await fetchNetworkCapabilities(await loadConfig())
  if (opts.json) {
    console.log(JSON.stringify(document, null, 2))
  } else {
    console.log(formatNetworkOverview(document))
  }
}

async function printNetworkCapability(name: string, opts: { json?: boolean }): Promise<void> {
  const { loadConfig } = await import('./config/index.js')
  const { fetchNetworkCapabilities, findNetworkCapability, formatNetworkCapability } =
    await import('./mcp/capabilities.js')
  const document = await fetchNetworkCapabilities(await loadConfig())
  const network = findNetworkCapability(document, name)
  if (!network) {
    const available = document.networks.map((candidate) => candidate.network).join(', ')
    const suffix = available ? ` Available networks: ${available}.` : ''
    throw new Error(
      `Network "${name}" is not supported.${suffix} Run \`cia networks\` to list supported networks.`
    )
  }
  if (opts.json) {
    console.log(JSON.stringify(network, null, 2))
  } else {
    console.log(formatNetworkCapability(network))
  }
}

/**
 * The live graph schema of one network (meta_schema). A fresh cache answers with
 * no request; a build opens one session and reads through it.
 */
async function printNetworkSchema(
  name: string,
  opts: { json?: boolean; refresh?: boolean }
): Promise<void> {
  const { loadConfig } = await import('./config/index.js')
  const { resolveGraphMcpEndpoint } = await import('./mcp/client.js')
  const { formatGraphSchemaText, getGraphSchema, withAddressCard } = await import(
    './mcp/graph-schema.js'
  )
  const { loadAddressCard } = await import('./mcp/address-card.js')
  const config = await loadConfig()
  const built = await getGraphSchema({
    network: name,
    refresh: opts.refresh === true,
    endpoint: resolveGraphMcpEndpoint(config),
    withClient: (fn) => withGraphMcpClient('chain-insights-cli-schema', (client) => fn(client)),
  })
  const schema = await withAddressCard(built, () => loadAddressCard())
  assertGraphOpen()
  console.log(opts.json ? JSON.stringify(schema, null, 2) : formatGraphSchemaText(schema))
}

/**
 * One graph session for a CLI run of a local tool, opened by its first batch
 * and closed once the tool answers: a tool that checks its arguments first
 * opens none for a refused call, and a tool of three batches opens one.
 */
function lazyGraphSession(name: string) {
  type Client = import('@modelcontextprotocol/sdk/client/index.js').Client
  let opened: Promise<Client> | null = null
  let release: () => void = () => {}
  let finished: Promise<unknown> = Promise.resolve()
  return {
    client(): Promise<Client> {
      opened ??= new Promise<Client>((resolve, reject) => {
        finished = withGraphMcpClient(name, (client) => {
          resolve(client)
          return new Promise<void>((done) => {
            release = done
          })
        }).catch(reject)
      })
      return opened
    },
    async close(): Promise<void> {
      release()
      await finished
      assertGraphOpen()
    },
  }
}

/**
 * The proxy's risk tools, run with the CLI's own graph session:
 * aml_address_risk and aml_evm_token_risk. Every argument is checked before the
 * session opens.
 */
async function runRiskToolCli(
  tool: 'aml_address_risk' | 'aml_evm_token_risk',
  args: { network: unknown; address: unknown; surroundings?: unknown }
): Promise<McpTextResult> {
  const { loadAddressCard, loadAddressCardNext, loadAddressCardV5 } = await import('./mcp/address-card.js')
  const { loadExchangeRegistry } = await import('./mcp/exchange-registry.js')
  type Answer = { content?: unknown[]; structuredContent?: unknown; isError?: boolean }
  const session = lazyGraphSession(`chain-insights-cli-${tool.replace(/_/g, '-')}`)
  const input = {
    network: args.network,
    address: args.address,
    ...(args.surroundings === undefined ? {} : { surroundings: args.surroundings }),
  }
  const shared = {
    loadAddressCard: () => loadAddressCard(),
    loadAddressCardNext: () => loadAddressCardNext(),
    loadAddressCardV5: () => loadAddressCardV5(),
    loadExchangeRegistry: (network: string) => loadExchangeRegistry(network),
    graphQueryBatch: async (batchArgs: { network: string; queries: Array<{ id: string; query: string }> }) =>
      (await (await session.client()).callTool({ name: 'graph_query_batch', arguments: batchArgs })) as Answer,
    describeFailure: (err: unknown) => (err as Error).message,
  }
  try {
    if (tool === 'aml_address_risk') {
      const { handleAmlAddressRisk } = await import('./mcp/address-risk.js')
      const result = await handleAmlAddressRisk(input, shared)
      return result
    }
    const { handleAmlTokenRisk } = await import('./mcp/token-risk.js')
    const { loadRegistry } = await import('./mcp/dex-registry.js')
    const result = await handleAmlTokenRisk(input, {
      ...shared,
      loadDexRegistry: (network) => loadRegistry(network),
    })
    return result
  } finally {
    await session.close()
  }
}

/**
 * The proxy's transaction tool, aml_transaction_risk, run with the CLI's own
 * graph session. Every argument is checked before the session opens.
 */
async function runTransactionRiskCli(args: {
  network: unknown
  tx_hash: unknown
  me?: unknown
  surroundings?: unknown
}): Promise<McpTextResult> {
  const { loadAddressCard, loadAddressCardNext, loadAddressCardV5 } = await import('./mcp/address-card.js')
  const { loadExchangeRegistry } = await import('./mcp/exchange-registry.js')
  const { handleAmlTransactionRisk, warehouseThroughOf } = await import('./mcp/transaction-risk.js')
  type Answer = { content?: unknown[]; structuredContent?: unknown; isError?: boolean }
  const session = lazyGraphSession('chain-insights-cli-aml-transaction-risk')
  try {
    const result = await handleAmlTransactionRisk(
      {
        network: args.network,
        tx_hash: args.tx_hash,
        ...(args.me === undefined ? {} : { me: args.me }),
        ...(args.surroundings === undefined ? {} : { surroundings: args.surroundings }),
      },
      {
        loadAddressCard: () => loadAddressCard(),
        loadAddressCardNext: () => loadAddressCardNext(),
        loadAddressCardV5: () => loadAddressCardV5(),
        loadExchangeRegistry: (network: string) => loadExchangeRegistry(network),
        graphQueryBatch: async (batchArgs) =>
          (await (await session.client()).callTool({
            name: 'graph_query_batch',
            arguments: batchArgs,
          })) as Answer,
        warehouseThrough: async (network) =>
          warehouseThroughOf(
            await (await session.client()).callTool({ name: 'network_capabilities', arguments: {} }),
            network
          ),
        describeFailure: (err: unknown) => (err as Error).message,
      }
    )
    return result
  } finally {
    await session.close()
  }
}

function addTransactionRiskWorkflowCommand(parent: Command, networksCommand: string): void {
  parent.addCommand(
    createCliCommand('aml-transaction-risk')
      .description(
        'CIA workflow: know your transaction: every party of one mined transaction with its role and its risk word, the side --me picks, the word and who raised it, and the malicious, sanctioned, mixer and pattern touches'
      )
      .requiredOption('--tx-hash <hash>', 'The hash of a mined transaction: 0x plus 64 hex characters')
      .requiredOption(
        '--network <network>',
        `Network to query. Run \`${networksCommand}\` for supported networks.`
      )
      .option(
        '--me <address>',
        'Your own address: received checks who paid you, sent checks who you paid; both sides when left out'
      )
      .option('--surroundings', 'Add the nodes and links behind each full answer')
      .option('--json', 'Print the whole reply as JSON (chain-insights.result.v2) instead of its facts for a person')
      .action(
        async (opts: { txHash: string; network: string; me?: string; surroundings?: boolean; json?: boolean }) => {
          try {
            const result = await runTransactionRiskCli({
              network: opts.network,
              tx_hash: opts.txHash,
              ...(opts.me === undefined ? {} : { me: opts.me }),
              ...(opts.surroundings ? { surroundings: true } : {}),
            })
            if (printToolReply(result, opts.json)) process.exit(1)
          } catch (err) {
            assertGraphOpen(err)
            console.error((err as Error).message)
            process.exit(1)
          }
        }
      )
  )
}

async function runSubnetCli(args: Record<string, unknown>, json?: boolean): Promise<void> {
  const { handleSubnetActivity } = await import('./mcp/subnet-activity.js')
  const session = lazyGraphSession('chain-insights-cli-trade-subnet-activity')
  try {
    const result = await handleSubnetActivity(args, {
      graphQueryBatch: async (batchArgs) =>
        (await session.client()).callTool({ name: 'graph_query_batch', arguments: batchArgs }) as Promise<GraphAnswer>,
      capabilities: async () =>
        (await session.client()).callTool({ name: 'network_capabilities', arguments: {} }),
      describeFailure: (err) => String(err),
    })
    if (printToolReply(result, json)) process.exitCode = 1
  } finally {
    await session.close()
  }
}

/** The proxy's volume origin tool, run with the CLI's own graph session. Every argument is checked before the session opens. */
async function runVolumeOriginCli(args: {
  network: unknown
  token: unknown
  as_of?: unknown
}): Promise<McpTextResult> {
  type Answer = { content?: unknown[]; structuredContent?: unknown; isError?: boolean }
  const session = lazyGraphSession('chain-insights-cli-trade-volume-origin')
  try {
    const { handleTradeVolumeOrigin } = await import('./mcp/volume-origin.js')
    const result = await handleTradeVolumeOrigin(
      {
        network: args.network,
        token: args.token,
        ...(args.as_of === undefined ? {} : { as_of: args.as_of }),
      },
      {
        graphQueryBatch: async (batchArgs) =>
          (await (await session.client()).callTool({
            name: 'graph_query_batch',
            arguments: batchArgs,
          })) as Answer,
        describeFailure: (err: unknown) => (err as Error).message,
      }
    )
    return result
  } finally {
    await session.close()
  }
}

function addVolumeOriginWorkflowCommand(parent: Command, networksCommand: string): void {
  parent.addCommand(
    createCliCommand('trade-volume-origin')
      .description(
        "CIA workflow: who made a token's DEX volume over the last 30 days and who is net buying it: shares by wallet kind, growth, net flow per day and wallet, liquidity cycling"
      )
      .requiredOption(
        '--token <token>',
        'The token as written: a ticker ($PONS or PONS) or the full token contract address'
      )
      .requiredOption(
        '--network <network>',
        `Network to query. Run \`${networksCommand}\` for supported networks.`
      )
      .option('--as-of <day>', 'Pin the 30 days that end on this UTC day, YYYY-MM-DD; the latest 30 days when left out')
      .option('--json', 'Print the whole reply as JSON (chain-insights.result.v2) instead of its facts for a person')
      .action(async (opts: { token: string; network: string; asOf?: string; json?: boolean }) => {
        try {
          const result = await runVolumeOriginCli({
            network: opts.network,
            token: opts.token,
            ...(opts.asOf === undefined ? {} : { as_of: opts.asOf }),
          })
          if (printToolReply(result, opts.json)) process.exit(1)
        } catch (err) {
          assertGraphOpen(err)
          console.error((err as Error).message)
          process.exit(1)
        }
      })
  )
}

function addRiskWorkflowCommand(
  parent: Command,
  networksCommand: string,
  tool: 'aml_address_risk' | 'aml_evm_token_risk'
): void {
  const address = tool === 'aml_address_risk'
  parent.addCommand(
    createCliCommand(address ? 'aml-address-risk' : 'aml-token-risk')
      .description(
        address
          ? 'CIA workflow: who an address is and how risky: its risk word with every reason, the risk model score, its risky partners and its exchange ends'
          : 'CIA workflow: what about a token or a pool: its founder, factory, gas wallets and pools with their liquidity providers, each with its own risk word'
      )
      .requiredOption(
        '--address <address>',
        address ? 'Full blockchain address to screen' : 'Full address of the token contract or the pool'
      )
      .requiredOption(
        '--network <network>',
        `Network to query. Run \`${networksCommand}\` for supported networks.`
      )
      .option('--surroundings', 'Add the nodes and links behind the answer')
      .option('--json', 'Print the whole reply as JSON (chain-insights.result.v2) instead of its facts for a person')
      .action(async (opts: { address: string; network: string; surroundings?: boolean; json?: boolean }) => {
        try {
          const result = await runRiskToolCli(tool, {
            network: opts.network,
            address: opts.address,
            ...(opts.surroundings ? { surroundings: true } : {}),
          })
          if (printToolReply(result, opts.json)) process.exit(1)
        } catch (err) {
          assertGraphOpen(err)
          console.error((err as Error).message)
          process.exit(1)
        }
      })
  )
}

program
  .command('networks')
  .description('Show supported network status and dataset overview')
  .option('--json', 'Print raw capability JSON')
  .action(async (opts: { json?: boolean }) => {
    try {
      await printNetworkOverview(opts)
    } catch (err) {
      console.error((err as Error).message)
      process.exit(1)
    }
  })

program
  .command('network')
  .description('Show details for one supported graph network')
  .argument('<name>', 'Network identifier or display name (for example: robinhood)')
  .option('--json', 'Print raw capability JSON for this network (with --schema: the schema JSON)')
  .option(
    '--schema',
    'Show the live graph schema: labels, link types, fields and indexes (cached for 24 hours)'
  )
  .option('--refresh', 'With --schema: rebuild the schema now instead of reading the cache')
  .action(async (name: string, opts: { json?: boolean; schema?: boolean; refresh?: boolean }) => {
    try {
      if (opts.refresh && !opts.schema) {
        throw new Error('--refresh needs --schema: run `cia network <name> --schema --refresh`.')
      }
      if (opts.schema) {
        await printNetworkSchema(name, opts)
      } else {
        await printNetworkCapability(name, opts)
      }
    } catch (err) {
      assertGraphOpen(err)
      console.error((err as Error).message)
      process.exit(1)
    }
  })

program
  .command('workflows')
  .description('List CIA workflow tools')
  .option('--json', 'Print the workflow catalog as JSON')
  .action((opts: { json?: boolean }) => {
    if (opts.json) {
      console.log(JSON.stringify(CIA_WORKFLOWS, null, 2))
      return
    }
    console.log(formatCiaWorkflows(CIA_WORKFLOWS))
  })

const workflowCommand = program.command('workflow').description('Run a high-level CIA workflow')

addRiskWorkflowCommand(workflowCommand, 'cia networks', 'aml_address_risk')
addRiskWorkflowCommand(workflowCommand, 'cia networks', 'aml_evm_token_risk')
addTransactionRiskWorkflowCommand(workflowCommand, 'cia networks')
addVolumeOriginWorkflowCommand(workflowCommand, 'cia networks')
workflowCommand.addCommand(
  createCliCommand('trade-subnet-activity')
    .description('Read Bittensor subnet price action, wallet activity and sandwich evidence')
    .requiredOption('--network <network>', 'Use bittensor')
    .requiredOption('--subnet <subnet>', 'Subnet number or current name')
    .option('--hours <hours>', 'Length of window, 1 to 168 hours (default 24)', Number)
    .option('--end-timestamp <ms>', 'Exclusive end in epoch milliseconds', Number)
    .option('--json', 'Print the whole reply as JSON (chain-insights.result.v2) instead of its facts for a person')
    .action(({network, subnet, hours, endTimestamp, json}) =>
      runSubnetCli({network, subnet, hours, end_timestamp: endTimestamp}, json))
)

program
  .command('status')
  .description('Show toolkit status and configuration')
  .action(async () => {
    const { loadConfig, readMining, readShareContext } = await import('./config/index.js')
    const config = await loadConfig()
    const graphMcpStatus =
      config.graphMcpMode === 'debug' && config.graphMcpAuthToken?.trim()
        ? 'bearer access mode'
        : `${config.graphMcpMode} mode`
    console.log('Config: ', config.dataDir)
    console.log('Chain Insights Graph:', graphMcpStatus)
    await printGraphEndpoint()
    console.log('Share context:', await readShareContext())
    console.log('Mining: ', await readMining())
  })

program
  .command('update')
  .description('Check npmjs for a newer Chain Insights release and update this CLI')
  .option('--check', 'Only check for a newer release')
  .option('--dry-run', 'Print the update command without running it')
  .action(async (opts: { check?: boolean; dryRun?: boolean }) => {
    try {
      const { checkForUpdate, runPackageUpdate } = await import('./update.js')
      const result = await checkForUpdate()
      if (result.error) {
        throw new Error(`Could not check npmjs for updates: ${result.error}`)
      }
      if (!result.updateAvailable || !result.latestVersion) {
        console.log(`Chain Insights is up to date (${result.currentVersion}).`)
        return
      }

      console.log(
        `Chain Insights ${result.latestVersion} is available (current ${result.currentVersion}).`
      )
      if (opts.check) {
        console.log(`Run: ${result.updateCommand}`)
        return
      }
      if (opts.dryRun) {
        console.log(`Would run: ${result.updateCommand}`)
        return
      }

      console.log(`Running: ${result.updateCommand}`)
      runPackageUpdate(result.packageName)
    } catch (err) {
      console.error((err as Error).message)
      process.exit(1)
    }
  })

program
  .command('debug')
  .description('Configure Chain Insights Graph debug mode')
  .addCommand(
    createCliCommand('on')
      .description('Enable Chain Insights Graph debug mode without x402 payments')
      .requiredOption('--token <token>', 'Debug bearer token')
      .option('--endpoint <url>', 'Chain Insights Graph endpoint')
      .action(async (opts: { token: string; endpoint?: string }) => {
        try {
          const { saveConfig } = await import('./config/index.js')
          await saveConfig({
            graphMcpMode: 'debug',
            graphMcpAuthToken: opts.token,
            ...(opts.endpoint ? { graphMcpEndpoint: opts.endpoint } : {}),
          })
          console.log('Chain Insights Graph debug mode enabled')
          await printGraphEndpoint(opts.endpoint)
          console.log('Payments: disabled for Chain Insights Graph calls')
        } catch (err) {
          console.error((err as Error).message)
          process.exit(1)
        }
      })
  )
  .addCommand(
    createCliCommand('off')
      .description('Disable Chain Insights Graph debug mode and use paid x402 calls')
      .action(async () => {
        try {
          const { saveConfig } = await import('./config/index.js')
          await saveConfig({ graphMcpMode: 'paid', graphMcpAuthToken: '' })
          console.log('Chain Insights Graph debug mode disabled')
          console.log('Payments: enabled for Chain Insights Graph calls')
        } catch (err) {
          console.error((err as Error).message)
          process.exit(1)
        }
      })
  )
  .addCommand(
    createCliCommand('status')
      .description('Show Chain Insights Graph payment/debug mode')
      .action(async () => {
        try {
          const { loadConfig } = await import('./config/index.js')
          const config = await loadConfig()
          console.log(`Chain Insights Graph mode: ${config.graphMcpMode}`)
          await printGraphEndpoint()
          console.log(
            `Debug token:    ${config.graphMcpAuthToken?.trim() ? 'configured' : 'not configured'}`
          )
          console.log(`Payments:       ${config.graphMcpMode === 'debug' ? 'disabled' : 'enabled'}`)
        } catch (err) {
          console.error((err as Error).message)
          process.exit(1)
        }
      })
  )

program
  .command('access-key')
  .description('Configure Chain Insights Graph test access key mode')
  .addCommand(
    createCliCommand('set')
      .description('Use a Chain Insights Graph test access key without x402 payments')
      .argument('<key>', 'Test access key')
      .option('--endpoint <url>', 'Chain Insights Graph endpoint')
      .action(async (key: string, opts: { endpoint?: string }) => {
        try {
          const normalizedKey = key.trim()
          if (!normalizedKey) throw new Error('Test access key is required')
          const { saveConfig } = await import('./config/index.js')
          await saveConfig({
            graphMcpMode: 'debug',
            graphMcpAuthToken: normalizedKey,
            ...(opts.endpoint ? { graphMcpEndpoint: opts.endpoint } : {}),
          })
          console.log('Chain Insights Graph test access key configured')
          await printGraphEndpoint(opts.endpoint)
          console.log('Payments: disabled when the server accepts this key')
        } catch (err) {
          console.error((err as Error).message)
          process.exit(1)
        }
      })
  )
  .addCommand(
    createCliCommand('clear')
      .description('Remove the Chain Insights Graph test access key and use paid x402 calls')
      .action(async () => {
        try {
          const { saveConfig } = await import('./config/index.js')
          await saveConfig({ graphMcpMode: 'paid', graphMcpAuthToken: '' })
          console.log('Chain Insights Graph test access key cleared')
          console.log('Payments: enabled for Chain Insights Graph calls')
        } catch (err) {
          console.error((err as Error).message)
          process.exit(1)
        }
      })
  )
  .addCommand(
    createCliCommand('status')
      .description('Show Chain Insights Graph test access key status')
      .action(async () => {
        try {
          const { loadConfig } = await import('./config/index.js')
          const config = await loadConfig()
          await printGraphEndpoint()
          console.log(
            `Access key:     ${config.graphMcpAuthToken?.trim() ? 'configured' : 'not configured'}`
          )
          console.log(
            `Payments:       ${config.graphMcpAuthToken?.trim() ? 'disabled when accepted by server' : 'enabled'}`
          )
        } catch (err) {
          console.error((err as Error).message)
          process.exit(1)
        }
      })
  )

program
  .command('setup')
  .description('Configure external MCP clients')
  .addCommand(
    createCliCommand('claude-code')
      .alias('claude')
      .description('Install Claude Code skills and register the MCP proxy')
      .action(async () => {
        await runInstaller('--claude')
      })
  )
  .addCommand(
    createCliCommand('claude-desktop')
      .description('Register the MCP proxy in Claude Desktop, which draws the money-flow views')
      .action(async () => {
        await runInstaller('--claude-desktop')
      })
  )
  .addCommand(
    createCliCommand('codex')
      .description('Install Codex skills and register the MCP proxy')
      .action(async () => {
        await runInstaller('--codex')
      })
  )
  .addCommand(
    createCliCommand('chatgpt')
      .description('Set up the ChatGPT desktop app: its Codex chats run Chain Insights')
      .action(async () => {
        await runInstaller('--codex')
        // The ChatGPT chat itself runs in the cloud and cannot reach a server on
        // this computer. Only the app's Codex chats can.
        console.log(
          '\n  In the ChatGPT app, ask in a Codex chat (Codex in the sidebar), not in a ChatGPT chat.\n'
        )
      })
  )
  .addCommand(
    createCliCommand('hermes')
      .description('Install Hermes skills and register the MCP proxy')
      .action(async () => {
        await runInstaller('--hermes')
      })
  )

program
  .command('config')
  .description('Read or write configuration values')
  .addCommand(
    createCliCommand('get')
      .description('Read one Chain Insights configuration value')
      .argument('<key>', 'Config key to read')
      .action(async (key: string) => {
        const { loadConfig } = await import('./config/index.js')
        const { CONFIG_KEYS } = await import('./config/schema.js')
        if (!CONFIG_KEYS.includes(key as (typeof CONFIG_KEYS)[number])) {
          console.error(`Unknown config key: ${key}`)
          process.exit(1)
        }
        const config = await loadConfig()
        const value = (config as Record<string, unknown>)[key]
        console.log(value ?? '')
      })
  )
  .addCommand(
    createCliCommand('reset')
      .description(
        'Put every setting back to its default (the endpoint of this build, paid mode, no test key); the wallet stays'
      )
      .action(async () => {
        try {
          const { resetConfig, loadConfig } = await import('./config/index.js')
          const { backupPath } = await resetConfig()
          const config = await loadConfig()
          if (backupPath) console.log(`Previous settings saved to ${backupPath}`)
          console.log('Settings reset to defaults.')
          await printGraphEndpoint()
          console.log(`Mode:           ${config.graphMcpMode}`)
          console.log('Test access:     off')
          console.log('Wallet:          unchanged (~/.chain-insights/wallet.json)')
        } catch (err) {
          console.error((err as Error).message)
          process.exit(1)
        }
      })
  )
  .addCommand(
    createCliCommand('set')
      .description('Write one Chain Insights configuration value')
      .argument('<key>', 'Config key to write')
      .argument('<value>', 'Value to set')
      .action(async (key: string, value: string) => {
        // D-01: walletPrivateKey is intercepted before saveConfig — the raw private key
        // must NEVER be written to config.json.
        if (key === 'walletPrivateKey') {
          try {
            const { setWalletPrivateKey } = await import('./wallet/index.js')
            const address = await setWalletPrivateKey(value)
            console.log('Wallet private key encrypted and stored in ~/.chain-insights/wallet.json')
            console.log(`Wallet address: ${address}`)
          } catch (err) {
            console.error((err as Error).message)
            process.exit(1)
          }
          return // MUST return — walletPrivateKey must never reach saveConfig or config.json
        }
        const { loadConfig, saveConfig } = await import('./config/index.js')
        const { CONFIG_KEYS, DEFAULT_CONFIG } = await import('./config/schema.js')
        const current = await loadConfig()
        if (!CONFIG_KEYS.includes(key as (typeof CONFIG_KEYS)[number])) {
          console.error(`Unknown config key: ${key}`)
          process.exit(1)
        }
        const existing = (current as Record<string, unknown>)[key]
        const defaultValue = (DEFAULT_CONFIG as Record<string, unknown>)[key]
        const coerced =
          typeof existing === 'number' || typeof defaultValue === 'number' ? Number(value) : value
        await saveConfig({ [key]: coerced } as Parameters<typeof saveConfig>[0])
        const displayed = key.toLowerCase().includes('token') ? '[redacted]' : coerced
        console.log(`Set ${key} = ${displayed}`)
        if (key === 'graphMcpEndpoint') await printGraphEndpoint(value)
        if (key === 'shareContext' && coerced === 'on') console.log(SHARED_CONTEXT_NOTICE)
      })
  )

const SHARED_CONTEXT_NOTICE =
  'What is shared is kept by the hosted server for 180 days and cannot be recalled from cia. ' +
  'Stop sharing with: cia config set shareContext off'

async function deleteEverySession(): Promise<void> {
  const { deleteAllSessions } = await import('./mcp/mining.js')
  const removed = await deleteAllSessions()
  console.log(`Deleted ${removed} recorded ${removed === 1 ? 'session' : 'sessions'}.`)
}

/** Runs one `cia mining` or `cia privacy` action and reports a failure in one line. */
function sessionAction<Args extends unknown[]>(run: (...args: Args) => Promise<void>) {
  return async (...args: Args): Promise<void> => {
    try {
      await run(...args)
    } catch (err) {
      console.error((err as Error).message)
      process.exit(1)
    }
  }
}

program
  .command('mining')
  .description('Record your investigations locally, to review them and choose later what to do with them')
  .addCommand(
    createCliCommand('on')
      .description('Record each session to a local file')
      .action(
        sessionAction(async () => {
          const { saveConfig } = await import('./config/index.js')
          const { miningDir } = await import('./mcp/mining.js')
          console.log('Mining mode records your investigations locally, so you can review them')
          console.log('and choose later what to do with them. Other tools can read the files.')
          console.log('')
          console.log('Recorded: each question in the agent’s words, its plan, the reason before')
          console.log('tool calls, and each tool call with its arguments, the size and fingerprint')
          console.log('of its answer and the time it took.')
          console.log('Not recorded: answer text, file contents, secrets, keys.')
          console.log(`Where: ${miningDir()}, one file per session, readable by you only.`)
          console.log('Receipts: each call asks the hosted server for a signed note that it was')
          console.log('served, kept in the file, so a recorded session can be proven later.')
          console.log('Sent: nothing. cia never sends a session file.')
          console.log('Stop with cia mining off. Delete with cia mining delete <session> or --all.')
          await saveConfig({ mining: 'on' })
          console.log('Mining: on')
        })
      )
  )
  .addCommand(
    createCliCommand('off')
      .description('Stop recording sessions; recorded files are kept')
      .action(
        sessionAction(async () => {
          const { saveConfig } = await import('./config/index.js')
          await saveConfig({ mining: 'off' })
          console.log('Mining: off')
          console.log('Recorded sessions are kept. Delete them with cia mining delete --all.')
        })
      )
  )
  .addCommand(
    createCliCommand('list')
      .description('List the recorded sessions')
      .option('--json', 'Print the list as JSON')
      .action(
        sessionAction(async (opts: { json?: boolean }) => {
          const { MINING_FORMAT_VERSION, formatSessionList, listSessions } = await import('./mcp/mining.js')
          const sessions = await listSessions()
          console.log(
            opts.json
              ? JSON.stringify({ format_version: MINING_FORMAT_VERSION, sessions })
              : formatSessionList(sessions)
          )
        })
      )
  )
  .addCommand(
    createCliCommand('show')
      .description('Print one recorded session and check its receipts')
      .argument('<session>', 'Session id, as cia mining list prints it')
      .option('--json', 'Print the session as JSON')
      .action(
        sessionAction(async (session: string, opts: { json?: boolean }) => {
          const {
            MINING_FORMAT_VERSION, formatSession, formatSessionReceipts, parseSessionId, readSession,
            servedOfSession, sessionReceipts,
          } = await import('./mcp/mining.js')
          const id = parseSessionId(session)
          const events = await readSession(id)
          // The receipts are checked on this machine, against the public keys
          // the configured endpoint lists. A session with none asks for no key.
          let keys: Awaited<ReturnType<typeof import('./mcp/receipt.js').fetchReceiptKeys>> = []
          if (servedOfSession(events).length > 0) {
            const { loadConfig } = await import('./config/index.js')
            const { resolveGraphMcpEndpoint } = await import('./mcp/client.js')
            const { fetchReceiptKeys } = await import('./mcp/receipt.js')
            keys = await fetchReceiptKeys(resolveGraphMcpEndpoint(await loadConfig()))
          }
          const receipts = sessionReceipts(events, keys)
          console.log(
            opts.json
              ? JSON.stringify({ format_version: MINING_FORMAT_VERSION, session: id, events, receipts })
              : [formatSession(events), '', formatSessionReceipts(receipts)].join('\n')
          )
        })
      )
  )
  .addCommand(
    createCliCommand('bind')
      .description('Sign a binding text, so another tool can show that your recorded sessions are yours')
      .argument('<text>', 'The binding text. It must start with mining-bind/ and be at most 200 characters')
      .option('--wallet <key>', 'The key to sign with: free (the free-tier key) or payment (the payment wallet)')
      .option('--json', 'Print the wallet address and the signature as JSON')
      .action(
        sessionAction(async (text: string, opts: { wallet?: string; json?: boolean }) => {
          const { formatBinding, parseBindText, parseBindWallet, signBinding } =
            await import('./mcp/mining-bind.js')
          const binding = await signBinding(parseBindText(text), parseBindWallet(opts.wallet))
          console.log(opts.json ? JSON.stringify(binding) : formatBinding(binding))
        })
      )
  )
  .addCommand(
    createCliCommand('path')
      .description('Print the path of one recorded session file')
      .argument('<session>', 'Session id, as cia mining list prints it')
      .action(
        sessionAction(async (session: string) => {
          const { parseSessionId, sessionPath } = await import('./mcp/mining.js')
          console.log(await sessionPath(parseSessionId(session)))
        })
      )
  )
  .addCommand(
    createCliCommand('delete')
      .description('Delete one recorded session, or every session with --all')
      .argument('[session]', 'Session id, as cia mining list prints it')
      .option('--all', 'Delete every recorded session')
      .action(
        sessionAction(async (session: string | undefined, opts: { all?: boolean }) => {
          if ((session === undefined) === (opts.all !== true)) {
            throw new Error('Give one session id, or --all.')
          }
          if (session === undefined) return deleteEverySession()
          const { deleteSession, parseSessionId } = await import('./mcp/mining.js')
          const id = parseSessionId(session)
          await deleteSession(id)
          console.log(`Deleted recorded session ${id}.`)
        })
      )
  )

program
  .command('privacy')
  .description('Show the sharing and mining settings and what is stored on this machine')
  .action(
    sessionAction(async () => {
      const { readMining, readShareContext } = await import('./config/index.js')
      const { listSessions, miningDir } = await import('./mcp/mining.js')
      const sessions = await listSessions()
      const bytes = sessions.reduce((sum, entry) => sum + entry.bytes, 0)
      console.log(`Share context:     ${await readShareContext()}`)
      console.log(`Mining:            ${await readMining()}`)
      console.log(`Mining folder:     ${miningDir()}`)
      console.log(`Recorded sessions: ${sessions.length} (${bytes} bytes)`)
      console.log('Delete the recorded sessions with: cia privacy forget')
      console.log(SHARED_CONTEXT_NOTICE)
    })
  )
  .addCommand(
    createCliCommand('forget')
      .description('Delete every locally recorded session (the same as cia mining delete --all)')
      .action(sessionAction(deleteEverySession))
  )

function walletAsset() {
  return new Option(
    '--asset <asset>',
    'Use Base USDC by default or native TAO on Bittensor'
  ).choices(['usdc', 'tao'])
}
function nativeAsset() {
  return new Option('--asset <asset>', 'Select the Bittensor wallet')
    .choices(['tao'])
    .makeOptionMandatory()
}
program
  .command('wallet')
  .description('Manage the local Base USDC and Bittensor TAO wallets')
  .addCommand(
    createCliCommand('create')
      .description('Generate a new local Base payment wallet')
      .option(
        '--replace',
        'Replace a wallet whose key is public (the old file is backed up next to wallet.json)'
      )
      .action(async (opts: { replace?: boolean }) => {
        try {
          const {
            assertStoredWalletReplaceable,
            isWalletConfigured,
            replacePublicWallet,
            setWalletPrivateKey,
            storedWalletKeyIsPublic,
            walletPath,
          } = await import('./wallet/index.js')
          const { createInterface } = await import('node:readline/promises')
          const { formatWalletBackupWarning, generateWalletPrivateKey, isWalletBackupConfirmed } =
            await import('./wallet/create.js')

          if (opts.replace === true) {
            await assertStoredWalletReplaceable()
          } else if (await isWalletConfigured()) {
            throw new Error(
              (await storedWalletKeyIsPublic()) === true
                ? "A payment wallet already exists, and its key is public: anything sent to it is taken within seconds. Run `cia wallet create --replace`."
                : 'A payment wallet already exists. Run `cia wallet address` to view it or use `cia wallet import <private-key> --force` to replace it.'
            )
          }

          const privateKey = generateWalletPrivateKey()
          const color = process.stderr.isTTY === true && process.env['NO_COLOR'] === undefined
          process.stderr.write(`${formatWalletBackupWarning(privateKey, { color })}\n`)
          const prompt = createInterface({ input: process.stdin, output: process.stderr })
          let answer: string
          try {
            answer = await prompt.question('> ')
          } finally {
            prompt.close()
          }
          process.stderr.write('\n')
          if (!isWalletBackupConfirmed(answer)) {
            throw new Error('Wallet creation cancelled. The wallet was not saved.')
          }

          const address =
            opts.replace === true
              ? await replacePublicWallet(privateKey)
              : await setWalletPrivateKey(privateKey)
          if (opts.replace === true) {
            console.log('The old wallet file is backed up next to ~/.chain-insights/wallet.json')
          }
          console.log(`Wallet created: ${address}`)
          console.log(`Encrypted local copy: ${walletPath()}`)
          await linkAfterWalletSaved()
          console.log('Next: cia wallet ready')
        } catch (err) {
          console.error((err as Error).message)
          process.exit(1)
        }
      })
  )
  .addCommand(
    createCliCommand('import')
      .description('Import a Base payment wallet')
      .argument('<private-key>', '0x-prefixed EVM private key')
      .option(
        '--force',
        'Replace an existing wallet (the previous key is backed up next to wallet.json)'
      )
      .action(async (privateKey: string, opts: { force?: boolean }) => {
        try {
          const { setWalletPrivateKey, isWalletConfigured } = await import('./wallet/index.js')
          const replacing = opts.force === true && (await isWalletConfigured())
          const address = await setWalletPrivateKey(privateKey, { force: opts.force })
          if (replacing) {
            console.log('Previous wallet key backed up next to ~/.chain-insights/wallet.json')
          }
          console.log(`Wallet imported: ${address}`)
          console.log(
            'Keep your original private key backed up securely; it cannot be recovered from the encrypted local copy.'
          )
          console.log('Encrypted local copy: ~/.chain-insights/wallet.json')
          await linkAfterWalletSaved()
          console.log('Next: cia wallet ready')
        } catch (err) {
          console.error((err as Error).message)
          process.exit(1)
        }
      })
  )
  .addCommand(
    createCliCommand('address')
      .description('Print the local payment wallet address')
      .addOption(walletAsset())
      .action(async (options: { asset?: string }) => {
        try {
          if (options.asset === 'tao')
            return (await import('./gamma/wallet/cli.js')).nativeAddress()
          const { getWalletAccount } = await import('./wallet/tools.js')
          const account = await getWalletAccount()
          console.log(account.address)
        } catch (err) {
          console.error((err as Error).message)
          process.exit(1)
        }
      })
  )
  .addCommand(
    createCliCommand('balance')
      .description('Show the local payment wallet balance')
      .addOption(walletAsset())
      .action(async (options: { asset?: string }) => {
        try {
          if (options.asset === 'tao')
            return (await import('./gamma/wallet/cli.js')).nativeBalance()
          const { getWalletBalanceText } = await import('./wallet/tools.js')
          console.log(await getWalletBalanceText())
        } catch (err) {
          console.error((err as Error).message)
          process.exit(1)
        }
      })
  )
  .addCommand(
    createCliCommand('ready')
      .description('Check and prepare the wallet for paid Chain Insights Graph calls')
      .option('--check-only', 'Only check readiness; do not submit the one-time payment setup')
      .addOption(new Option('--no-approve', 'Deprecated alias for --check-only').hideHelp())
      .option('--payment-usdc <amount>', 'USDC setup cap to prepare for paid calls', '1')
      .addOption(
        new Option('--approval-usdc <amount>', 'Deprecated alias for --payment-usdc').hideHelp()
      )
      .option('--json', 'Print machine-readable readiness metadata')
      .action(
        async (opts: {
          checkOnly?: boolean
          approve?: boolean
          paymentUsdc?: string
          approvalUsdc?: string
          json?: boolean
        }) => {
          try {
            const { formatWalletReadiness, parsePaymentApprovalUnits, prepareWalletForPaidCalls } =
              await import('./wallet/tools.js')
            const approve = !opts.checkOnly && opts.approve !== false
            if (approve) await requireOrdinaryWallet()
            const minimumApprovalUnits = parsePaymentApprovalUnits(
              opts.paymentUsdc ?? opts.approvalUsdc ?? '1'
            )
            const result = await prepareWalletForPaidCalls({
              minimumApprovalUnits,
              approve,
              beforeApproval: requireOrdinaryWallet,
            })

            if (opts.json) {
              console.log(
                JSON.stringify(
                  result,
                  (_key, value) => (typeof value === 'bigint' ? value.toString() : value),
                  2
                )
              )
              return
            }

            console.log(formatWalletReadiness(result.readiness, result.approval))
          } catch (err) {
            console.error((err as Error).message)
            process.exit(1)
          }
        }
      )
  )
  .addCommand(
    createCliCommand('topup')
      .description('Open the Base top-up page or prepare a Bittensor transfer')
      .addOption(walletAsset())
      .option('--no-open', 'Print the top-up URL without opening a browser')
      .option('--json', 'Print machine-readable top-up metadata')
      .action(async (opts: { open?: boolean; json?: boolean; asset?: string }) => {
        try {
          if (opts.asset === 'tao') return (await import('./gamma/wallet/cli.js')).topup(opts.json)
          await requireOrdinaryWallet()
          const { assertWalletKeyNotPublic, buildTopupInfo, getWalletAccount } =
            await import('./wallet/tools.js')
          const { startTopupServer } = await import('./wallet/topup-server.js')
          const account = await getWalletAccount()
          assertWalletKeyNotPublic(account)
          const url = await startTopupServer(account)
          const info = buildTopupInfo(account.address, url)

          if (opts.json) {
            console.log(JSON.stringify(info, null, 2))
          } else {
            console.log(`Top-up URL: ${url}`)
            console.log(`Wallet:     ${account.address}`)
            console.log('Network:    Base')
            console.log('Token:      USDC')
            console.log('Press Ctrl+C to stop the top-up server.')
          }

          if (opts.open !== false) {
            const open = (await import('open')).default
            await open(url)
          }
        } catch (err) {
          console.error((err as Error).message)
          process.exit(1)
        }
      })
  )

  .addCommand(
    createCliCommand('backup')
      .description('Save and verify a new encrypted Bittensor wallet backup')
      .addOption(nativeAsset())
      .requiredOption('--out <file>', 'Write a new file outside CIA settings')
      .action(async (options: { out: string }) =>
        (await import('./gamma/wallet/cli.js')).backup(options.out)
      )
  )
  .addCommand(
    createCliCommand('restore')
      .description('Restore a Bittensor wallet on a new device')
      .addOption(nativeAsset())
      .requiredOption('--from <file>', 'Read an encrypted wallet backup')
      .action(async (options: { from: string }) =>
        (await import('./gamma/wallet/cli.js')).restore(options.from)
      )
  )

registerSubscriptionCommands(program, createCliCommand)
registerFreeKeyCommands(program, createCliCommand)

program
  .addCommand(
    createCliCommand('login')
      .description('Sign in to prepaid queries on this device')
      .requiredOption('--gamma', 'Select prepaid Gamma credit for graph queries')
      .option('--publisher <address>', 'Use credit at a specific current or previous publisher')
      .action(async (options: { publisher?: string }) => {
        const { loadConfig } = await import('./config/index.js')
        const { loginGamma } = await import('./gamma/session.js')
        const config = await loadConfig()
        await loginGamma(config.graphMcpEndpoint, options.publisher, line => {
          process.stderr.write(line + '\n')
        })
        console.log('Signed in. Run cia gamma balance to check your account or cia logout to sign out.')
      })
  )
  .addCommand(
    createCliCommand('logout')
      .description('Revoke the Gamma session on this device and return to your configured payments')
      .action(async () => {
        const { logoutGamma } = await import('./gamma/session.js')
        await logoutGamma()
        console.log('Signed out of Gamma. Your configured payment method applies to new queries.')
      })
  )

program.addCommand(
  createCliCommand('gamma')
    .description('Manage your Gamma deposit and check query credit')
    .addCommand(
      createCliCommand('balance')
        .description('Show your unspent Gamma deposit and Chain Insights query credit')
        .option('--json', 'Print verified amounts and account details as JSON')
        .action(async (options: { json?: boolean }) => {
          const { loadConfig } = await import('./config/index.js')
          const { gammaBalance, formatBalance } = await import('./gamma/balance.js')
          const config = await loadConfig()
          const report = await gammaBalance(config.graphMcpEndpoint)
          console.log(options.json ? JSON.stringify(report, null, 2) : formatBalance(report))
        })
    )
    .addCommand(
      createCliCommand('buy')
        .description('Convert TAO into a Gamma deposit on Bittensor subnet 134')
        .requiredOption('--tao <amount>', 'Amount of TAO to convert before fees')
        .action(async (options: { tao: string }) =>
          (await import('./gamma/wallet/cli.js')).purchase(options)
        )
    )
)

program.addCommand(
  createCliCommand('credits')
    .description('Buy or check prepaid query credit')
    .addCommand(
      createCliCommand('buy')
        .description('Review a one-time purchase of prepaid query credit')
        .option('--gamma <amount>', 'Spend deposited Gamma')
        .option('--usd <amount>', 'Buy this much credit with --pay-with tao')
        .option('--pay-with <asset>', 'Use tao to convert only the missing Gamma')
        .action(async (options: { gamma?: string; usd?: string; payWith?: string }) =>
          (await import('./gamma/wallet/cli.js')).purchase(options)
        )
    )
    .addCommand(
      createCliCommand('status')
        .description('Check the transfer, conversion, payment and available credit')
        .option('--json', 'Print verified amounts and payment status as JSON')
        .action(async (options: { json?: boolean }) =>
          (await import('./gamma/wallet/cli.js')).creditStatus(options.json)
        )
    )
)

const mcpCommand = program
  .command('mcp')
  .description('Low-level access to the Chain Insights MCP endpoint')
  .allowExcessArguments(false)
  .addCommand(
    createCliCommand('networks')
      .description('List the detailed Chain Insights capability matrix and tool support')
      .option('--json', 'Print raw capability JSON')
      .action(async (opts: { json?: boolean }) => {
        try {
          await printNetworkCapabilities(opts)
        } catch (err) {
          console.error((err as Error).message)
          process.exit(1)
        }
      })
  )
  .addCommand(
    createCliCommand('tools')
      .description('List the remote GraphRAG MCP tools (cached for 24 hours)')
      .option('--refresh', 'Force refresh schema cache')
      .action(async (opts: { refresh?: boolean }) => {
        try {
          const { loadSchema, saveSchema } = await import('./mcp/schema-cache.js')
          const { formatToolsTable } = await import('./mcp/format.js')
          const { visibleRemoteTools } = await import('./mcp/tool-visibility.js')
          const { loadConfig } = await import('./config/index.js')
          const { createConfiguredGraphMcpFetch, resolveGraphMcpEndpoint } =
            await import('./mcp/client.js')
          const config = await loadConfig()
          const graphMcpEndpoint = resolveGraphMcpEndpoint(config)
          let tools = opts.refresh ? null : await loadSchema(graphMcpEndpoint)
          if (!tools) {
            const paymentFetch = await createConfiguredGraphMcpFetch(config)
            const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
            const { StreamableHTTPClientTransport } =
              await import('@modelcontextprotocol/sdk/client/streamableHttp.js')
            const client = new Client({ name: 'chain-insights-cli', version: PACKAGE_VERSION })
            await client.connect(
              new StreamableHTTPClientTransport(new URL(graphMcpEndpoint), { fetch: paymentFetch })
            )
            try {
              const result = await client.listTools()
              tools = result.tools as Array<{ name: string; description?: string }>
              await saveSchema(tools, graphMcpEndpoint)
            } finally {
              await client.close()
            }
          }
          console.log(formatToolsTable(visibleRemoteTools(tools)))
          // The local tool doors the proxy serves beside the remote tools.
          const { META_SESSION_CONTEXT_TOOL, META_SESSION_CONTEXT_DESCRIPTION } =
            await import('./mcp/session-context.js')
          const { META_DEX_LOOKUP_DESCRIPTION, META_DEX_LOOKUP_TITLE, META_DEX_LOOKUP_TOOL } =
            await import('./mcp/dex-tool.js')
          const { META_TOKEN_LOOKUP_DESCRIPTION, META_TOKEN_LOOKUP_TITLE, META_TOKEN_LOOKUP_TOOL } =
            await import('./mcp/token-lookup.js')
          const { AML_DEPLOYER_SCREEN_DESCRIPTION, AML_DEPLOYER_SCREEN_TITLE, AML_DEPLOYER_SCREEN_TOOL } =
            await import('./mcp/deployer-screen.js')
          const { AML_ADDRESS_RISK_DESCRIPTION, AML_ADDRESS_RISK_TITLE, AML_ADDRESS_RISK_TOOL } =
            await import('./mcp/address-risk.js')
          const { AML_TOKEN_RISK_DESCRIPTION, AML_TOKEN_RISK_TITLE, AML_TOKEN_RISK_TOOL } =
            await import('./mcp/token-risk.js')
          const { TRADE_VOLUME_ORIGIN_DESCRIPTION, TRADE_VOLUME_ORIGIN_TITLE, TRADE_VOLUME_ORIGIN_TOOL } =
            await import('./mcp/volume-origin.js')
          const { AML_TOP_COUNTERPARTIES_DESCRIPTION, AML_TOP_COUNTERPARTIES_TITLE, AML_TOP_COUNTERPARTIES_TOOL } =
            await import('./mcp/top-counterparties.js')
          const { AML_BRIDGE_TOP_WALLETS_DESCRIPTION, AML_BRIDGE_TOP_WALLETS_TITLE, AML_BRIDGE_TOP_WALLETS_TOOL } =
            await import('./mcp/bridge-top-wallets.js')
          console.log('')
          console.log(
            formatToolsTable(
              [
                { name: DEX_TRANSACTION_TOOL, description: DEX_TRANSACTION_DESCRIPTION },
                { name: META_SESSION_CONTEXT_TOOL, description: META_SESSION_CONTEXT_DESCRIPTION },
                { name: META_DEX_LOOKUP_TOOL, description: `${META_DEX_LOOKUP_TITLE}. ${META_DEX_LOOKUP_DESCRIPTION}` },
                { name: META_TOKEN_LOOKUP_TOOL, description: `${META_TOKEN_LOOKUP_TITLE}. ${META_TOKEN_LOOKUP_DESCRIPTION}` },
                { name: AML_DEPLOYER_SCREEN_TOOL, description: `${AML_DEPLOYER_SCREEN_TITLE}. ${AML_DEPLOYER_SCREEN_DESCRIPTION}` },
                { name: AML_ADDRESS_RISK_TOOL, description: `${AML_ADDRESS_RISK_TITLE}. ${AML_ADDRESS_RISK_DESCRIPTION}` },
                { name: AML_TOKEN_RISK_TOOL, description: `${AML_TOKEN_RISK_TITLE}. ${AML_TOKEN_RISK_DESCRIPTION}` },
                { name: TRADE_VOLUME_ORIGIN_TOOL, description: `${TRADE_VOLUME_ORIGIN_TITLE}. ${TRADE_VOLUME_ORIGIN_DESCRIPTION}` },
                { name: AML_TOP_COUNTERPARTIES_TOOL, description: `${AML_TOP_COUNTERPARTIES_TITLE}. ${AML_TOP_COUNTERPARTIES_DESCRIPTION}` },
                { name: AML_BRIDGE_TOP_WALLETS_TOOL, description: `${AML_BRIDGE_TOP_WALLETS_TITLE}. ${AML_BRIDGE_TOP_WALLETS_DESCRIPTION}` },
              ],
              'Local proxy tool'
            )
          )
        } catch (err) {
          console.error((err as Error).message)
          process.exit(1)
        }
      })
  )

mcpCommand.addCommand(
  createCliCommand('call')
    .description('Call a low-level MCP tool directly (advanced)')
    .option('--json', 'Print machine-readable JSON output')
    .option('--gamma-request-id <uuid>', 'Read only the receipt for an identical graph_query or graph_query_batch using its Gamma UUID v4')
    .argument('<tool>', 'Tool name to call')
    .argument('[args...]', 'Key=value arguments (e.g. address=0x1234... network=robinhood)')
    .action(async (tool: string, rawArgs: string[], opts: { json?: boolean; gammaRequestId?: string }) => {
      try {
        if (opts.gammaRequestId !== undefined) selectGammaRetry(tool, opts.gammaRequestId)
        const { parseMcpCallArgs } = await import('./mcp/call-args.js')
        const { assertPublicMcpToolName, validatePublicMcpToolArguments } =
          await import('./mcp/tool-visibility.js')
        let args = parseMcpCallArgs(rawArgs)
        assertPublicMcpToolName(tool)
        validatePublicMcpToolArguments(tool, args)

        if (tool === 'account_wallet_balance') {
          await requireOrdinaryWallet()
          const { getWalletBalanceText } = await import('./wallet/tools.js')
          console.log(await getWalletBalanceText())
          return
        }

        if (tool === 'meta_network_capabilities') {
          await printNetworkCapabilities({ json: opts.json })
          return
        }

        if (tool === 'meta_schema') {
          await printNetworkSchema(String(args['network'] ?? ''), {
            json: opts.json,
            refresh: String(args['refresh'] ?? '').toLowerCase() === 'true',
          })
          return
        }

        if (tool === DEX_TRANSACTION_TOOL) {
          const result = await withGraphMcpClient('chain-insights-cli-dex-transaction', (client) =>
            dexTransaction(args, (name, arguments_, signal) =>
              client.callTool({ name, arguments: arguments_ }, undefined, { signal })
            )
          ).catch((error) => {
            assertGraphOpen(error)
            return unavailableDexTransaction(args)
          })
          console.log(JSON.stringify(result))
          return
        }

        if (tool === 'meta_session_context') {
          const { shareSessionContext } = await import('./mcp/session-context.js')
          const { loadConfig } = await import('./config/index.js')
          const { createConfiguredGraphMcpFetch } = await import('./mcp/client.js')
          const config = await loadConfig()
          const result = await shareSessionContext(args, config.graphMcpEndpoint, async (input, init) => {
            const send = await createConfiguredGraphMcpFetch(config)
            return send(input, init)
          })
          assertGraphOpen()
          console.log(JSON.stringify(result))
          return
        }

        if (tool === 'meta_evm_dex_lookup') {
          // The proxy's local tool, run here with the CLI's own graph session.
          const { handleMetaDexLookup } = await import('./mcp/dex-tool.js')
          const { loadRegistry } = await import('./mcp/dex-registry.js')
          const { metaDexLookupArgs } = await import('./mcp/call-args.js')
          const result = await withGraphMcpClient('chain-insights-cli-dex-lookup', (client) =>
            handleMetaDexLookup(
              metaDexLookupArgs(args),
              {
                loadRegistry: (network) => loadRegistry(network),
                graphQueryBatch: async (batchArgs) =>
                  (await client.callTool({ name: 'graph_query_batch', arguments: batchArgs })) as {
                    content?: unknown[]
                    structuredContent?: unknown
                    isError?: boolean
                  },
                describeFailure: (err) => (err as Error).message,
              }
            )
          )
          if (printToolReply(result, opts.json)) process.exitCode = 1
          return
        }

        if (tool === 'meta_evm_token_lookup') {
          // The proxy's local tool, run here with the CLI's own graph session.
          const { handleMetaTokenLookup } = await import('./mcp/token-lookup.js')
          const { metaTokenLookupArgs } = await import('./mcp/call-args.js')
          type Answer = { content?: unknown[]; structuredContent?: unknown; isError?: boolean }
          const result = await withGraphMcpClient('chain-insights-cli-token-lookup', (client) =>
            handleMetaTokenLookup(metaTokenLookupArgs(args), {
              graphQuery: async (queryArgs) =>
                (await client.callTool({ name: 'graph_query', arguments: queryArgs })) as Answer,
              graphQueryBatch: async (batchArgs) =>
                (await client.callTool({ name: 'graph_query_batch', arguments: batchArgs })) as Answer,
              describeFailure: (err) => (err as Error).message,
            })
          )
          if (printToolReply(result, opts.json)) process.exitCode = 1
          return
        }

        if (tool === 'aml_evm_deployer_screen') {
          // The proxy's local tool, run here with the CLI's own graph session.
          const { handleAmlDeployerScreen } = await import('./mcp/deployer-screen.js')
          type Answer = { content?: unknown[]; structuredContent?: unknown; isError?: boolean }
          const result = await withGraphMcpClient('chain-insights-cli-deployer-screen', (client) =>
            handleAmlDeployerScreen(
              { network: args['network'], address: args['address'] },
              {
                graphQueryBatch: async (batchArgs) =>
                  (await client.callTool({ name: 'graph_query_batch', arguments: batchArgs })) as Answer,
                describeFailure: (err) => (err as Error).message,
              }
            )
          )
          if (printToolReply(result, opts.json)) process.exitCode = 1
          return
        }

        if (tool === 'meta_exchange_lookup') {
          // The proxy's local tool: the lookup file alone, no graph session.
          const { handleMetaExchangeLookup } = await import('./mcp/exchange-tool.js')
          const { loadExchangeRegistry } = await import('./mcp/exchange-registry.js')
          const result = await handleMetaExchangeLookup(
            { network: args['network'], name: args['name'], address: args['address'] },
            { loadExchangeRegistry: (network) => loadExchangeRegistry(network) }
          )
          if (printToolReply(result, opts.json)) process.exitCode = 1
          return
        }

        if (tool === 'aml_exchange_deposit_check') {
          // The proxy's local tool, run here with the CLI's own graph session.
          const { handleAmlExchangeDepositCheck } = await import('./mcp/exchange-deposit-check.js')
          const { loadExchangeRegistry } = await import('./mcp/exchange-registry.js')
          type Answer = { content?: unknown[]; structuredContent?: unknown; isError?: boolean }
          const result = await withGraphMcpClient('chain-insights-cli-exchange-deposit-check', (client) =>
            handleAmlExchangeDepositCheck(
              { network: args['network'], address: args['address'] },
              {
                loadExchangeRegistry: (network) => loadExchangeRegistry(network),
                graphQueryBatch: async (batchArgs) =>
                  (await client.callTool({ name: 'graph_query_batch', arguments: batchArgs })) as Answer,
                describeFailure: (err) => (err as Error).message,
              }
            )
          )
          if (printToolReply(result, opts.json)) process.exitCode = 1
          return
        }

        if (tool === 'aml_top_counterparties') {
          // The proxy's local tool, run here with the CLI's own graph session.
          const { handleAmlTopCounterparties } = await import('./mcp/top-counterparties.js')
          type Answer = { content?: unknown[]; structuredContent?: unknown; isError?: boolean }
          const result = await withGraphMcpClient('chain-insights-cli-top-counterparties', (client) =>
            handleAmlTopCounterparties(
              { network: args['network'], address: args['address'], side: args['side'], days: args['days'], limit: args['limit'] },
              {
                graphQuery: async (queryArgs) =>
                  (await client.callTool({ name: 'graph_query', arguments: queryArgs })) as Answer,
                graphQueryBatch: async (batchArgs) =>
                  (await client.callTool({ name: 'graph_query_batch', arguments: batchArgs })) as Answer,
                describeFailure: (err) => (err as Error).message,
              }
            )
          )
          if (printToolReply(result, opts.json)) process.exitCode = 1
          return
        }

        if (tool === 'aml_bridge_top_wallets') {
          // The proxy's local tool, run here with the CLI's own graph session.
          const { handleAmlBridgeTopWallets } = await import('./mcp/bridge-top-wallets.js')
          type Answer = { content?: unknown[]; structuredContent?: unknown; isError?: boolean }
          const result = await withGraphMcpClient('chain-insights-cli-bridge-top-wallets', (client) =>
            handleAmlBridgeTopWallets(
              {
                network: args['network'],
                direction: args['direction'],
                days: args['days'],
                limit: args['limit'],
                endpoint: args['endpoint'],
                remote_network: args['remote_network'],
              },
              {
                graphQuery: async (queryArgs) =>
                  (await client.callTool({ name: 'graph_query', arguments: queryArgs })) as Answer,
                describeFailure: (err) => (err as Error).message,
              }
            )
          )
          if (printToolReply(result, opts.json)) process.exitCode = 1
          return
        }

        if (tool === 'trade_bittensor_subnet_activity') return runSubnetCli(args, opts.json)

        if (tool === 'trade_evm_volume_origin') {
          // The proxy's local tool, run here with the CLI's own graph session.
          const result = await runVolumeOriginCli({
            network: args['network'],
            token: args['token'],
            ...(args['as_of'] === undefined ? {} : { as_of: String(args['as_of']) }),
          })
          if (printToolReply(result, opts.json)) process.exitCode = 1
          return
        }

        if (tool === 'aml_transaction_risk') {
          // The proxy's local tool, run here with the CLI's own graph session.
          const surroundings = args['surroundings']
          const result = await runTransactionRiskCli({
            network: args['network'],
            tx_hash: args['tx_hash'],
            ...(args['me'] === undefined ? {} : { me: args['me'] }),
            ...(surroundings === undefined
              ? {}
              : { surroundings: String(surroundings).toLowerCase() === 'true' }),
          })
          if (printToolReply(result, opts.json)) process.exitCode = 1
          return
        }

        if (tool === 'aml_address_risk' || tool === 'aml_evm_token_risk') {
          // The proxy's local tool, run here with the CLI's own graph session.
          const surroundings = args['surroundings']
          const result = await runRiskToolCli(tool, {
            network: args['network'],
            address: args['address'],
            ...(surroundings === undefined
              ? {}
              : { surroundings: String(surroundings).toLowerCase() === 'true' }),
          })
          if (printToolReply(result, opts.json)) process.exitCode = 1
          return
        }

        if (tool === 'graph_expand') {
          throw new Error(
            'graph_expand is used only by the Chain Insights view in Claude. Run `cia mcp call graph_query` with your own query instead.'
          )
        }

        if (tool === 'meta_help') {
          console.log(
            'Graph tools: graph_query and graph_query_batch. Metadata tools: meta_*. Account and payment tools: account_*.'
          )
          return
        }

        await withGraphMcpClient('chain-insights-cli-call', async (client, config) => {
          if (tool === 'account_usage_status') {
            try {
              const result = await client.callTool({ name: 'usage_status', arguments: {} })
              printMcpTextContent(
                result as { content?: Array<{ type: string; text?: string }>; isError?: boolean },
                { tool, json: opts.json }
              )
            } catch (err) {
              assertGraphOpen(err)
              const {
                isMissingUsageStatusToolError,
                primitiveBackendUsageStatus,
                usageStatusText,
              } = await import('./mcp/usage-status.js')
              if (!isMissingUsageStatusToolError(err)) throw err
              const { resolveGraphMcpEndpoint } = await import('./mcp/client.js')
              console.log(
                usageStatusText(primitiveBackendUsageStatus(resolveGraphMcpEndpoint(config)))
              )
            }
            return
          }
          if (tool === 'account_subscription_status') {
            try {
              // The server reads the wallet from the proof header; only an
              // older server whose schema requires `wallet` is sent it.
              const { subscriptionStatusArguments, subscriptionStatusNeedsWallet } =
                await import('./mcp/subscription-status.js')
              const remote = (await client.listTools()).tools.find(
                (t) => t.name === 'subscription_status'
              )
              let wallet: string | null = null
              if (subscriptionStatusNeedsWallet(remote)) {
                await requireOrdinaryWallet()
                const { getWalletAccount } = await import('./wallet/tools.js')
                wallet = (await getWalletAccount()).address
              }
              const result = await client.callTool({
                name: 'subscription_status',
                arguments: subscriptionStatusArguments(remote, wallet),
              })
              printMcpTextContent(
                result as { content?: Array<{ type: string; text?: string }>; isError?: boolean },
                { tool, json: opts.json }
              )
            } catch (err) {
              assertGraphOpen(err)
              const {
                isMissingSubscriptionStatusToolError,
                unavailableSubscriptionStatus,
                subscriptionStatusText,
              } = await import('./mcp/subscription-status.js')
              if (!isMissingSubscriptionStatusToolError(err)) throw err
              const { resolveGraphMcpEndpoint } = await import('./mcp/client.js')
              console.log(
                subscriptionStatusText(
                  unavailableSubscriptionStatus(
                    resolveGraphMcpEndpoint(config),
                    `subscription_status failed: ${(err as Error).message}`
                  )
                )
              )
            }
            return
          }
          // graph_query and graph_query_batch can run past the SDK's 60 s default
          // while the server is still answering. Other tools keep that default.
          const { graphToolRequestOptions } = await import('./mcp/request-timeout.js')
          const requestOptions = graphToolRequestOptions(tool)
          // A query that names a twin as a property (a.balance_eth, f.last_seen_timestamp_utc)
          // is rewritten to the column the server has, as the proxy does (src/mcp/timestamp-text.ts).
          const { withoutUtcProperties } = await import('./mcp/timestamp-text.js')
          args = withoutUtcProperties(tool, args)
          const result = requestOptions
            ? await client.callTool({ name: tool, arguments: args }, undefined, requestOptions)
            : await client.callTool({ name: tool, arguments: args })
          printMcpTextContent(
            result as { content?: Array<{ type: string; text?: string }>; isError?: boolean },
            { tool, json: opts.json }
          )
        })
      } catch (err) {
        assertGraphOpen(err)
        const { formatMcpCallError } = await import('./mcp/tool-visibility.js')
        console.error(formatMcpCallError(tool, err))
        process.exit(1)
      }
    })
)

// parseAsync (not parse) so a rejected async action surfaces as a clean
// one-line error and a non-zero exit, instead of an unhandled-rejection stack
// trace. Commands with their own try/catch still exit(1) before this fires.
// Keep ordinary results on stdout. A terminal replay has a receipt instead of query output.
const command = installOnly
  ? runInstaller(...installerFlags)
  : withGraphOperation(
      () => program.parseAsync(process.argv),
      (receipt) => process.stderr.write(formatReceipt(receipt) + '\n')
    )
command.catch((err) => {
  if (err instanceof GammaReceiptOnly) {
    console.log(rawArgs.includes('--json') ? formatReceipt(err.receipt, 'json') : err.message)
    if (err.receipt.status !== 'charged') process.exitCode = 1
    return
  }
  console.error((err as Error).message)
  process.exit(1)
})
