import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { screen } from '../../lib/screen.js'
import { GammaError } from '../identity.js'
import type { Cents } from './plan.js'

// Confirmations: `yes` (any case) for money, BACKED UP when keys are first made, REPLACE when a
// wallet is overwritten, [y/N] for the rest. No prompt has a time limit.

export function isTerminal() {
  return Boolean(process.stdin.isTTY && process.stderr.isTTY && process.stdout.isTTY)
}

export function requireTerminal() {
  if (!isTerminal()) throw new GammaError('Run this command in an interactive terminal. Only you can confirm it.')
}

/** Read one line. `private` echoes nothing that is typed. */
export async function askLine(
  question: string,
  visibility: 'private' | 'visible',
  input: NodeJS.ReadableStream = process.stdin,
  terminal: NodeJS.WritableStream = process.stderr
) {
  const silent = new Writable({
    write(_chunk, _encoding, done) {
      done()
    },
  })
  const hidden = visibility === 'private'
  const prompt = createInterface({ input, output: hidden ? silent : terminal, terminal: true, historySize: 0 })
  const controller = new AbortController()
  const stop = () => controller.abort()
  prompt.once('SIGINT', stop)
  prompt.once('close', stop)
  // readline clears its line before it reads, so it must draw a visible question itself: a question
  // written beside it is wiped from the terminal.
  if (hidden) terminal.write(question)
  try {
    return await prompt.question(hidden ? '' : question, { signal: controller.signal })
  } catch {
    throw new GammaError('Cancelled. Nothing was changed.')
  } finally {
    prompt.close()
    if (hidden) terminal.write('\n')
  }
}

const KEY = /^0x[0-9a-fA-F]{64}$/
/** The most words a recovery entry takes; more is an error of the words. */
const MOST_WORDS = 24

export type RecoveryEntry =
  | { kind: 'words'; words: string }
  /** `gamma`: the Bittensor key when it came in the same paste, else null: ask for it. */
  | { kind: 'keys'; payment: string; gamma: string | null }

/** The words of one line, without the numbers of a numbered list (`1.`, `2)`, `3`). */
const wordsOf = (line: string) => line.trim().split(/\s+/u).filter((token) => token && !/^\d{1,2}[.):]?$/u.test(token))

/**
 * The hidden recovery entry of `cia wallet restore`. A single token, a key, ends at Enter. A first
 * line with a space is words: hidden lines are read until 24 words are in, an empty line, or the
 * end of the input, with one line of progress after each. Two keys of 0x and 64 hex in one paste
 * are the two keys. On every end, also an error and Ctrl-C, what still arrives is read and thrown
 * away until `quietMs` are quiet, so no rest of a paste reaches the next question or the shell.
 * `wordsOnly`: the entry of `--legacy-phrase`, words only.
 */
export function readRecovery(
  question: string,
  options: { input?: NodeJS.ReadableStream; terminal?: NodeJS.WritableStream; quietMs?: number; wordsOnly?: boolean } = {}
): Promise<RecoveryEntry> {
  const input: NodeJS.ReadableStream = options.input ?? (process.stdin as NodeJS.ReadableStream)
  const terminal = options.terminal ?? process.stderr
  const quietMs = options.quietMs ?? 300
  const silent = new Writable({
    write(_chunk, _encoding, done) {
      done()
    },
  })
  const prompt = createInterface({ input, output: silent, terminal: true, historySize: 0 })
  const queue: string[] = []
  let waiting: ((line: string | null) => void) | null = null
  let closed = false
  let cancelled = false
  let last = Date.now()
  const touch = () => void (last = Date.now())
  input.on('data', touch)
  prompt.on('line', (line: string) => {
    touch()
    if (waiting) {
      const give = waiting
      waiting = null
      give(line)
    } else queue.push(line)
  })
  const stop = () => {
    closed = true
    if (waiting) {
      const give = waiting
      waiting = null
      give(null)
    }
  }
  prompt.once('SIGINT', () => {
    // Ends the entry, not the reading: a paste that is still arriving is read and thrown away.
    cancelled = true
    if (waiting) {
      const give = waiting
      waiting = null
      give(null)
    }
  })
  prompt.once('close', stop)
  const next = () =>
    queue.length > 0 ? Promise.resolve(queue.shift() as string) : closed ? Promise.resolve(null) : new Promise<string | null>((give) => (waiting = give))
  /**
   * Read and throw away until it is quiet; returns what came, for a second key in the same paste.
   * An entry that ended early (Ctrl-C, or an empty line before 24 words) waits longer: the rest of
   * a slow paste may still be on its way.
   */
  const drain = async (early: boolean) => {
    const quiet = early ? Math.max(quietMs, 1_000) : quietMs
    const rest: string[] = queue.splice(0)
    while (!closed && Date.now() - last < quiet) {
      await new Promise((wait) => setTimeout(wait, Math.max(20, quiet - (Date.now() - last))))
      rest.push(...queue.splice(0))
    }
    rest.push(...queue.splice(0))
    input.off('data', touch)
    prompt.close()
    return rest
  }
  const read = async (): Promise<RecoveryEntry | null> => {
    terminal.write(question)
    const first = await next()
    terminal.write('\n')
    if (first === null || cancelled) return null
    const tokens = wordsOf(first)
    if (!options.wordsOnly && tokens.length === 2 && tokens.every((token) => KEY.test(token)))
      return { kind: 'keys', payment: tokens[0], gamma: tokens[1] }
    // One token of letters is the first word of a list with one word on each line; a key is hex.
    if (!options.wordsOnly && (tokens.length === 0 || (tokens.length === 1 && !/^[a-z]{3,8}$/iu.test(tokens[0]))))
      return { kind: 'keys', payment: tokens[0] ?? '', gamma: null }
    const words = [...tokens]
    while (words.length < MOST_WORDS) {
      terminal.write(words.length + (words.length === 1 ? ' word' : ' words') + ' so far. Go on, or press Enter on an empty line when that is all: ')
      const line = await next()
      terminal.write('\n')
      if (line === null || cancelled) break
      // No list has this many words, so an empty line cannot be its end: a gap in a paste, or a slip.
      if (line.trim() === '' && (words.length < 12 || words.length % 3 !== 0)) {
        terminal.write('A list has 12, 15, 18, 21 or 24 words. Ctrl-C stops. ')
        continue
      }
      if (line.trim() === '') break
      words.push(...wordsOf(line))
    }
    return cancelled ? null : { kind: 'words', words: words.join(' ') }
  }
  return read().then(
    async (entry) => {
      const rest = await drain(!entry || (entry.kind === 'words' && entry.words.split(' ').length < MOST_WORDS))
      if (!entry) throw new GammaError('Cancelled. Nothing was changed.')
      // The second key of a paste of two keys on two lines.
      const second = rest.map((line) => line.trim()).filter(Boolean)
      if (entry.kind === 'keys' && entry.gamma === null && KEY.test(entry.payment) && second.length === 1 && KEY.test(second[0]))
        return { ...entry, gamma: second[0] }
      return entry
    },
    async (error: unknown) => {
      await drain(true)
      throw error
    }
  )
}

/**
 * Known AI agent programs set these in the shells they run: Claude Code sets CLAUDECODE=1 and
 * AI_AGENT; Codex sets CODEX_SANDBOX and CODEX_SANDBOX_NETWORK_DISABLED for its sandboxed commands.
 */
export const AGENT_SESSION_VARIABLES = ['CLAUDECODE', 'AI_AGENT', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED'] as const

/** Keys and words are shown and typed only by the person, never inside an AI agent's session. */
export function requireOwnTerminal() {
  if (AGENT_SESSION_VARIABLES.some((name) => process.env[name]))
    throw new GammaError('Run this yourself in your own terminal, not inside an AI agent.')
  requireTerminal()
}

async function ask(question: string, visibility: 'private' | 'visible') {
  requireTerminal()
  return askLine(question, visibility)
}

const yesNo = async (question: string) =>
  (await ask(question + ' [y/N] ', 'visible')).trim().toLowerCase() === 'y'

export async function askPhrase() {
  process.stderr.write('Restore your CIA wallet on this device. Enter only the 24 words generated by CIA.\n')
  requireTerminal()
  const entry = await readRecovery('Recovery phrase (hidden): ', { wordsOnly: true })
  return entry.kind === 'words' ? entry.words : ''
}

/** Shown before a wallet is overwritten. The new addresses, when known, are on the same screen. */
export async function confirmReplacement(next?: { base: string; bittensor?: string }, creditStays = false, byWords = false) {
  process.stderr.write(
    [
      '',
      'A wallet already exists on this device.',
      'Replacing it overwrites the file. Funds stay at the old addresses.',
      'You need the old private keys to use them again. See them with `cia wallet backup`.',
      ...(creditStays ? ['Prepaid credit of the old wallet stays with its old keys.'] : []),
      ...(next
        ? ['', 'New addresses', screen.row('Base', next.base), ...(next.bittensor ? [screen.row('Bittensor', next.bittensor)] : [])]
        : []),
      ...(byWords ? [WORDS_STORED] : []),
      '',
    ].join('\n')
  )
  if ((await ask('Type REPLACE to overwrite it. Enter keeps it: ', 'visible')) !== 'REPLACE')
    throw new GammaError('Cancelled. Your current wallet is unchanged.')
}

export const RESTORE_WARNING =
  'Never enter the words of a wallet with your savings. cia keeps keys unencrypted on this computer.'

/**
 * `cia wallet restore`: the first hidden entry takes recovery words (12 to 24, as Talisman or cia
 * made them) or a Base private key. Words end the questions; a key asks for the Bittensor key next.
 */
export async function askRestore(): Promise<{ kind: 'words'; words: string } | { kind: 'keys'; payment: string; gamma: string }> {
  process.stderr.write(['Restore your wallet. Every entry is hidden.', RESTORE_WARNING, ''].join('\n'))
  requireTerminal()
  const entry = await readRecovery('Recovery words or Base private key (hidden): ')
  if (entry.kind === 'words') return entry
  if (entry.gamma !== null) return { kind: 'keys', payment: entry.payment, gamma: entry.gamma }
  process.stderr.write('For a Base-only backup, leave the Bittensor private key blank.\n')
  const gamma = await ask('Bittensor private key: ', 'private')
  return { kind: 'keys', payment: entry.payment, gamma: gamma.trim() }
}

/** The 24 words in 4 lines of 6, so a person can write them down or copy them. */
export function wordLines(words: string) {
  const list = words.trim().split(/\s+/u)
  return [0, 6, 12, 18].map((start) => list.slice(start, start + 6).join(' '))
}

export const WORDS_ARE_THE_WALLET =
  'These 24 words are your wallet. Write them down now. cia does not keep them and cannot show them again.'
export const WORDS_OPEN = 'Talisman and SubWallet open both addresses with them. MetaMask opens the Base address.'
export const WORDS_CHECK = 'Check these addresses when you open the words in another wallet.'
export const WORDS_EXPOSED =
  'Do not photograph or copy them where others can read: screen recording, clipboard history and terminal logs keep them.'
export const NOT_SAVED = 'No wallet was saved. These words open nothing. Destroy your note.'
/** Beside the addresses of a restore by words: Talisman words land on this computer. */
export const WORDS_STORED = 'cia stores the keys of these addresses unencrypted on this computer and pays queries from them.'
export const NO_WORDS_KEPT = 'cia does not keep the recovery words of a wallet. These two keys open it as well.'

export async function confirmAddresses(base: string, bittensor?: string, byWords = false) {
  process.stderr.write(
    [
      'Check these addresses against your backup.',
      screen.row('Base', base),
      ...(bittensor ? [screen.row('Bittensor', bittensor)] : []),
      ...(byWords ? [WORDS_STORED] : []),
      '',
    ].join('\n')
  )
  if (!(await yesNo('Use these addresses?'))) throw new GammaError('Cancelled. No wallet was restored.')
}

export async function confirmDeviceReplacement(count: number) {
  process.stderr.write('This wallet already shares its free queries with ' + count + ' devices.\n')
  return yesNo('Replace the oldest device with this one?')
}

/** BACKED UP in any case, with any spaces around or between. */
const backedUp = (answer: string) => answer.trim().toUpperCase().replace(/\s+/gu, ' ') === 'BACKED UP'

/**
 * A new wallet: its 24 words, once, on the private screen, with both addresses. Saved only after
 * BACKED UP; another answer asks again, and only an empty Enter cancels. The word lines are
 * erased in place before the screen is cleared.
 */
export async function showWords(words: string, addresses: { base: string; bittensor: string }) {
  requireTerminal()
  const lines = [
    screen.title('Wallet words'),
    '',
    WORDS_ARE_THE_WALLET,
    WORDS_OPEN,
    'Never share them or paste them into chat. Keep only what you are willing to spend.',
    WORDS_EXPOSED,
    '',
    ...wordLines(words),
    '',
    screen.row('Base', addresses.base),
    screen.row('Bittensor', addresses.bittensor),
    WORDS_CHECK,
    '',
    '',
  ]
  const width = Math.max(20, process.stderr.columns || 80)
  process.stderr.write('\x1b[?1049h\x1b[2J\x1b[H')
  try {
    process.stderr.write(lines.join('\n'))
    let question = 'Type BACKED UP to save. Enter cancels: '
    for (;;) {
      const answer = await ask(question, 'visible').catch(() => '')
      if (backedUp(answer)) return
      if (answer.trim() === '') throw new GammaError(NOT_SAVED)
      question = 'Type BACKED UP to save, or press Enter on an empty line to cancel: '
    }
  } finally {
    // The rows of the word lines, counted with long lines wrapped at the terminal's width.
    let row = 1
    const rows: number[] = []
    for (const [index, line] of lines.entries()) {
      if (index >= 7 && index < 11) rows.push(row)
      row += Math.max(1, Math.ceil(line.length / width))
    }
    for (const at of rows) process.stderr.write('\x1b[' + at + ';1H\x1b[2K')
    process.stderr.write('\x1b[2J\x1b[H\x1b[?1049l')
  }
}

/** `keys`: the keys to show. `fresh`: just made, so the customer must type BACKED UP. */
export async function showPrivateKeys(
  keys: { base?: string; bittensor?: string },
  mode: 'fresh' | 'existing' | 'legacy'
) {
  requireTerminal()
  if (mode !== 'fresh' && !(await yesNo('Show your private keys on this screen?')))
    throw new GammaError('Cancelled. No keys shown.')
  process.stderr.write('\x1b[?1049h\x1b[2J\x1b[H')
  try {
    const both = keys.base && keys.bittensor
    process.stderr.write(
      [
        screen.title('Wallet keys'),
        '',
        'The Base key pays per query in USDC. The Bittensor key holds your TAO and Gamma.',
        ...(keys.base ? ['A browser wallet such as MetaMask opens the Base address with the Base key. MetaMask takes no Bittensor key.'] : []),
        'Keep only what you are willing to spend.',
        mode === 'legacy'
          ? 'This is an earlier wallet. Keep its original backup.'
          : 'Keys are stored unencrypted in ~/.chain-insights/wallet.json.',
        'Anyone who can read the file can spend your balance.',
        ...(both && mode === 'existing' ? [NO_WORDS_KEPT] : []),
        '',
        both ? 'Save both private keys together. Never share them or paste them into chat.' : 'Save this private key. Never share it or paste it into chat.',
        '',
        ...(keys.base ? ['Base private key', keys.base, ''] : []),
        ...(keys.bittensor ? ['Bittensor private key', keys.bittensor, ''] : []),
        '',
      ].join('\n')
    )
    if (mode !== 'fresh') {
      await ask('Press Enter to hide the keys: ', 'visible')
      return
    }
    if ((await ask('Type BACKED UP to save. Enter cancels: ', 'visible')) !== 'BACKED UP')
      throw new GammaError('Cancelled. No wallet was saved.')
  } finally {
    process.stderr.write('\x1b[2J\x1b[H\x1b[?1049l')
  }
}

export async function confirmBackup() {
  if ((await ask('Type BACKED UP to continue: ', 'visible')) !== 'BACKED UP')
    throw new GammaError(
      'Wallet setup paused. Keep both backups. Resume with `cia wallet restore --asset tao --from <file>`.'
    )
}

export async function askRecovery() {
  process.stderr.write('Unlock this backup locally. Older backups use the password you chose for the file.\n')
  return ask('Backup recovery code (hidden): ', 'private')
}

/** The terminal of one command: is there a person, ask one line, print one line. */
export type Io = Readonly<{
  terminal(): boolean
  ask(question: string): Promise<string>
  say(text: string): void
}>

export const terminalIo: Io = {
  terminal: isTerminal,
  ask: (question) => ask(question, 'visible'),
  say: (text) => void process.stderr.write(text + '\n'),
}

/**
 * The customer's one typed yes to one review. Only `Approved.confirm` makes one, and the purchase
 * signs nothing without it: no yes, no payment. It holds the most TAO and fees shown.
 */
export class Approved {
  readonly #yes = true
  private constructor(
    readonly tao: bigint,
    readonly fee: bigint,
    readonly cents: Cents
  ) {}

  /** Shows the review and asks once. Any case of yes approves; anything else is no. */
  static async confirm(review: string, limits: Readonly<{ tao: bigint; fee: bigint; cents: Cents }>, io: Io) {
    if (!io.terminal()) throw new GammaError('Run this command in an interactive terminal. Only you can confirm it.')
    io.say(review)
    const answer = (await io.ask('Type yes to continue: ')).trim().toLowerCase()
    return answer === 'yes' ? new Approved(limits.tao, limits.fee, limits.cents) : null
  }

  get given() {
    return this.#yes
  }
}

export const confirmPayment = Approved.confirm

export const WORDS_GO_TO_RESTORE = 'Recovery words go into `cia wallet restore`.'
/** Words typed as arguments land in the shell history. */
export const WORDS_IN_HISTORY = WORDS_GO_TO_RESTORE + ' Remove this line from your shell history.'

/** A Base private key from a hidden prompt in a terminal, else the first line of stdin. */
export async function readPrivateKey() {
  if (process.stdin.isTTY) {
    const typed = (await ask('Base private key (hidden): ', 'private')).trim()
    if (!typed) throw new GammaError('Check the Base private key.')
    if (/\s/u.test(typed)) throw new GammaError(WORDS_GO_TO_RESTORE)
    return typed
  }
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.from(chunk))
    if (Buffer.concat(chunks).length > 4096) break
  }
  const key = Buffer.concat(chunks).toString('utf8').split('\n')[0]?.trim() ?? ''
  if (!key) throw new GammaError('Check the Base private key.')
  if (/\s/u.test(key)) throw new GammaError(WORDS_GO_TO_RESTORE)
  return key
}
