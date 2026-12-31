import { withTerminalProgress } from './mcp/tool-progress.js'
import { program, runInstaller } from './cli.js'
import { needsHelp } from './cli-discovery.js'
import { withGraphOperation } from './gamma/transport.js'
import { chargeLine, formatReceipt, GammaReceiptOnly } from './gamma/receipt.js'

// Handle installer flags when invoked with no subcommand (bare `chain-insights --claude`)
const rawArgs = process.argv.slice(2)
const installerFlags = rawArgs.filter(
  (a) => a === '--claude' || a === '--claude-desktop' || a === '--codex' || a === '--hermes'
)

const installOnly = installerFlags.length > 0 && installerFlags.length === rawArgs.length

// Legacy mcp aliases for retired graph tools are not commands; reject them
// before Commander can mis-parse them. Members are built by concatenation so
// retired names never appear as literal source strings.
const retiredMcpAliases = new Set([['trace', '-funds'].join(''), ['track', '-funds'].join('')])
if (rawArgs[0] === 'mcp' && retiredMcpAliases.has(rawArgs[1] ?? '')) {
  console.error(`error: unknown command '${rawArgs[1]}'`)
  process.exit(1)
}

// parseAsync (not parse) so a rejected async action surfaces as a clean
// one-line error and a non-zero exit, instead of an unhandled-rejection stack
// trace. Commands with their own try/catch still exit(1) before this fires.
// Keep ordinary results on stdout. A terminal replay has a receipt instead of query output.
const args = needsHelp(program, rawArgs) ? [...rawArgs, '--help'] : rawArgs
// Commander consumes the next token as a required option value, even --help.
// Keep a help flag visible to the parser in that case. Literal values can use
// --option=--help. Arguments after the end-of-options marker are positional.
const help = args.findIndex((arg) => arg === '--help' || arg === '-h' || arg === '--')
if (help > 0 && args[help] !== '--' && args[help - 1]?.startsWith('-')) {
  args.splice(help, 0, '--help')
}
const command = installOnly
  ? runInstaller(...installerFlags)
  : withGraphOperation(
      () => withTerminalProgress(args, () => program.parseAsync(args, { from: 'user' })),
      (receipt) => {
        const line = chargeLine(receipt)
        if (line) process.stderr.write(line + '\n')
      }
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
