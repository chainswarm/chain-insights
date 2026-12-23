// A new cia wallet comes from 24 words. The derivation is pinned by fixed vectors through the
// address seam; the screens run the real CLI in a pseudo terminal (`script`), in a throwaway home
// with a local endpoint. After cia a reader stands in for the shell: no rest of an entry reaches it.
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEV_PHRASE } from '@polkadot/keyring/defaults'
import { entropyToMnemonic } from '@scure/bip39'
import { english as wordlist } from 'viem/accounts'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

vi.setConfig({ testTimeout: 90_000 })

const r = (word: string, n: number) => Array(n).fill(word).join(' ')
// Words anybody can look up, never written out here: a BIP39 test vector and the Substrate
// development words, with the addresses the public knows for them. cia refuses both.
const VECTOR = r('abandon', 23) + ' art'
const VECTOR_BASE = '0xF278cF59F82eDcf871d630F28EcC8056f25C1cdb'
const VECTOR_BITTENSOR = '5EPCUjPxiHAcNooYipQFWr9NmmXJKpNG5RhcntXwbtUySrgH'
const VECTOR_12 = DEV_PHRASE
const VECTOR_12_BASE = '0xf24FF3a9CF04c71Dbc94D0b566f7A27B94566cac'
const VECTOR_12_BITTENSOR = '5DfhGyQdFobKM8NsWvEeAKk5EQQgYe9AydgJ7rMB6E1EqRzV'
/** Every public phrase cia refuses by name, as the reviews listed them. */
const PUBLIC = [
  r('abandon', 11) + ' about',
  r('abandon', 14) + ' address',
  r('abandon', 17) + ' agent',
  r('abandon', 20) + ' admit',
  r('zoo', 23) + ' vote',
  r('zoo', 11) + ' wrong',
  r('zoo', 17) + ' when',
  'legal winner thank year wave sausage worth useful legal winner thank yellow',
  'letter advice cage absurd amount doctor acoustic avoid letter advice cage above',
  'letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic bless',
  r('all', 12),
  VECTOR,
  VECTOR_12,
]
const PUBLIC_TEXT = 'These recovery words are public. Anything sent to their addresses is taken within seconds. Use your own words.'

const homes: string[] = []
beforeAll(async () => {
  await (await import('../src/wallet/recovery.js')).newPhraseWallet()
}, 60_000)
afterAll(async () => {
  for (const home of homes) await rm(home, { recursive: true, force: true })
})

/** An empty home whose cia talks to a closed local port, so no setup step leaves this machine. */
async function freshHome() {
  const home = await mkdtemp(join(tmpdir(), 'cia-phrase-'))
  homes.push(home)
  const set = spawnSync(process.execPath, ['bin/cli.js', 'config', 'set', 'graphMcpEndpoint', 'http://127.0.0.1:9/mcp'], {
    env: { ...process.env, HOME: home },
    encoding: 'utf8',
  })
  if (set.status !== 0) throw new Error(set.stderr)
  return home
}

/**
 * One answer: a line and Enter; a pasted block ("\r" inside, with or without a final line end);
 * or lines typed one by one with a gap between them.
 */
type Answer = string | { paste: string } | { lines: string[]; gapMs: number }

/**
 * Run cia in a pseudo terminal. Each step waits for its prompt, then gives its answer. After cia a
 * reader stands in for the shell for a second: whatever cia left unread shows after "__SHELL__".
 * `--foreground`: the reader reads the terminal as a shell does. Without it the Rust `timeout` of
 * Ubuntu 26.04 never ends.
 */
function drive(home: string, args: string[], steps: Array<[RegExp, Answer]>, env: Record<string, string> = {}) {
  return new Promise<{ out: string; code: number | null; shell: string }>((resolve, reject) => {
    const cia = [process.execPath, 'bin/cli.js', ...args].map((part) => "'" + part + "'").join(' ')
    const command = cia + '; code=$?; echo __SHELL__; timeout --foreground 1 cat; exit $code'
    const child = spawn('script', ['-qfec', command, '/dev/null'], { env: { ...process.env, HOME: home, ...env } })
    let out = ''
    let from = 0
    let step = 0
    const timer = setTimeout(() => {
      child.kill()
      // The words of a throwaway wallet stay out of a build log.
      reject(new Error('cia did not finish. Output so far:\n' + plain(out).replace(/^([a-z]+ ){5}[a-z]+$/gm, '<six words>')))
    }, 80_000)
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8')
      while (step < steps.length && steps[step][0].test(out.slice(from))) {
        from = out.length
        const answer = steps[step][1]
        if (typeof answer === 'string') child.stdin.write(answer + '\r')
        else if ('paste' in answer) child.stdin.write(answer.paste)
        else answer.lines.forEach((line, index) => setTimeout(() => child.stdin.write(line + '\r'), index * answer.gapMs))
        step++
      }
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      const at = out.indexOf('__SHELL__')
      resolve({ out: out.slice(0, at < 0 ? out.length : at), code, shell: at < 0 ? '' : plain(out.slice(at + 9)) })
    })
  })
}

const SCREEN_OPEN = '\x1b[?1049h'
const SCREEN_CLOSE = '\x1b[?1049l'
const plain = (text: string) => text.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').replace(/\r/g, '')
const ENTRY = /Recovery words or Base private key \(hidden\)/
const lines4 = (words: string) => {
  const list = words.split(' ')
  return [0, 6, 12, 18].map((at) => list.slice(at, at + 6).join(' '))
}
/** No three words of `words` in a row appear in `text` (some list words are plain English). */
function noWordsIn(text: string, words: string) {
  const list = words.split(' ')
  for (let i = 0; i + 3 <= list.length; i++) expect(text).not.toContain(list.slice(i, i + 3).join(' '))
}

async function everyFile(dir: string): Promise<string> {
  let text = ''
  for (const name of await readdir(dir)) {
    const path = join(dir, name)
    text += (await stat(path)).isDirectory() ? await everyFile(path) : await readFile(path, 'utf8').catch(() => '')
  }
  return text
}

/** `cia wallet create` in a fresh home: the words from the screen and the file. */
async function created() {
  const home = await freshHome()
  const made = await drive(home, ['wallet', 'create'], [[/Type BACKED UP to save/, 'BACKED UP']])
  expect(made.code).toBe(0)
  const inside = plain(made.out.slice(made.out.indexOf(SCREEN_OPEN), made.out.indexOf(SCREEN_CLOSE)))
  const words = inside
    .split('\n')
    .filter((line) => /^([a-z]+ ){5}[a-z]+$/.test(line))
    .join(' ')
  return { home, words, file: JSON.parse(await readFile(join(home, '.chain-insights', 'wallet.json'), 'utf8')) }
}

it('makes both addresses from words as Talisman, SubWallet and MetaMask do, from the drawn bytes, and refuses public, foreign and wrong words', async () => {
  const { newPhraseWallet, phraseAddresses, walletFromPhrase } = await import('../src/wallet/recovery.js')
  const { wordLines } = await import('../src/gamma/wallet/prompt.js')
  // The fixed vectors, through the address seam: they are public, so the wallet path refuses them.
  expect(await phraseAddresses(VECTOR)).toEqual({ base: VECTOR_BASE, bittensor: VECTOR_BITTENSOR })
  expect(await phraseAddresses(VECTOR_12)).toEqual({ base: VECTOR_12_BASE, bittensor: VECTOR_12_BITTENSOR })
  expect(await phraseAddresses('  ' + VECTOR.toUpperCase().split(' ').join('\n  ') + ' ')).toEqual({ base: VECTOR_BASE, bittensor: VECTOR_BITTENSOR })
  for (const phrase of PUBLIC) await expect(walletFromPhrase(phrase), phrase.slice(0, 30)).rejects.toThrow(PUBLIC_TEXT)
  // The words come from the drawn bytes: fixed bytes in, the known phrase out.
  const drawn = Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 0xff)
  const draw = vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
    const bytes = array as unknown as Uint8Array
    bytes.set(drawn.subarray(0, bytes.length))
    return array
  })
  try {
    const made = await newPhraseWallet()
    expect(made.words).toBe(entropyToMnemonic(drawn, wordlist))
    expect(wordLines(made.words).map((line) => line.split(' ').length)).toEqual([6, 6, 6, 6])
    expect((await phraseAddresses(made.words)).base).toBe(made.wallet.address)
  } finally {
    draw.mockRestore()
  }
  // Wrong words say what is wrong in plain words, name no length and echo nothing.
  const swapped = VECTOR_12.split(' ')
  ;[swapped[0], swapped[1]] = [swapped[1], swapped[0]]
  const fewer = (await newPhraseWallet()).words.split(' ')
  for (const [input, text] of [
    [fewer.slice(0, 13).join(' '), 'Check the recovery words: a word is missing or one too many. Nothing was changed.'],
    [swapped.join(' '), 'Check the recovery words: one is misspelled, or two are in the wrong order. Nothing was changed.'],
    [['abaisser', ...fewer.slice(1)].join(' '), 'Check the recovery words: one is not on the English list. cia reads English recovery words only. Nothing was changed.'],
  ]) {
    const error = await walletFromPhrase(input).catch((reason: Error) => reason)
    expect((error as Error).message).toBe(text)
  }
  // The hidden --legacy-phrase restore keeps 24 words only.
  const { recoverFromPhrase } = await import('../src/wallet/recovery.js')
  await expect(recoverFromPhrase(fewer.slice(0, 12).join(' '))).rejects.toThrow('a word is missing or one too many')
})

it('shows the words once with both addresses, never outside the screen, in a file, an error or the shell; asks BACKED UP again; refuses inside an agent', async () => {
  const home = await freshHome()
  const made = await drive(home, ['wallet', 'create'], [
    [/Type BACKED UP to save/, 'yes'],
    [/Type BACKED UP to save, or press Enter on an empty line to cancel/, '  backed   up '],
  ])
  expect(made.code).toBe(0)
  const inside = plain(made.out.slice(made.out.indexOf(SCREEN_OPEN), made.out.indexOf(SCREEN_CLOSE)))
  const lines = inside.split('\n').filter((line) => /^([a-z]+ ){5}[a-z]+$/.test(line))
  expect(lines).toHaveLength(4)
  const file = JSON.parse(await readFile(join(home, '.chain-insights', 'wallet.json'), 'utf8'))
  for (const text of [
    'These 24 words are your wallet. Write them down now. cia does not keep them and cannot show them again.',
    'Talisman and SubWallet open both addresses with them. MetaMask opens the Base address.',
    'Do not photograph or copy them where others can read: screen recording, clipboard history and terminal logs keep them.',
    'Base:        ' + file.address,
    'Bittensor:   ' + file.gamma.owner,
    'Check these addresses when you open the words in another wallet.',
  ])
    expect(inside).toContain(text)
  // The word lines are erased in place before the screen is cleared.
  const tail = made.out.slice(made.out.indexOf('BACKED UP'), made.out.indexOf(SCREEN_CLOSE))
  expect(tail.match(/\x1b\[\d+;1H\x1b\[2K/g)).toHaveLength(4)
  const words = lines.join(' ')
  const outside = plain(made.out.slice(0, made.out.indexOf(SCREEN_OPEN)) + made.out.slice(made.out.indexOf(SCREEN_CLOSE)))
  const files = await everyFile(join(home, '.chain-insights'))
  for (const line of lines) {
    expect(outside).not.toContain(line)
    expect(files).not.toContain(line)
  }
  expect(Object.keys(file).sort()).toEqual(['address', 'gamma', 'paymentKey', 'version'])
  const { walletFromPhrase } = await import('../src/wallet/recovery.js')
  expect(await walletFromPhrase(words)).toEqual(file)

  // Wrong words sent as the 4 lines of the screen, and one line more: one plain sentence, nothing changed, and no
  // rest of the block reaches the shell. The fixed vector with two words swapped fails for certain.
  const shuffled = (VECTOR_12 + ' ' + VECTOR_12).split(' ')
  ;[shuffled[0], shuffled[1]] = [shuffled[1], shuffled[0]]
  const before = await readFile(join(home, '.chain-insights', 'wallet.json'), 'utf8')
  const wrong = await drive(home, ['wallet', 'restore'], [[ENTRY, { lines: [...lines4(shuffled.join(' ')), 'zebra late line'], gapMs: 100 }]])
  expect(wrong.code).not.toBe(0)
  expect(plain(wrong.out)).toContain('Never enter the words of a wallet with your savings. cia keeps keys unencrypted on this computer.')
  expect(plain(wrong.out)).toContain('Check the recovery words: one is misspelled, or two are in the wrong order. Nothing was changed.')
  noWordsIn(plain(wrong.out), shuffled.join(' '))
  // The line after the last word came late: cia read it and threw it away.
  expect(wrong.shell).not.toContain('zebra')
  for (const word of new Set(shuffled)) expect(wrong.shell).not.toMatch(new RegExp('\\b' + word + '\\b'))
  expect(await readFile(join(home, '.chain-insights', 'wallet.json'), 'utf8')).toBe(before)

  // Enter cancels: no wallet, and the person is told to destroy the note.
  const cancelHome = await freshHome()
  const cancelled = await drive(cancelHome, ['wallet', 'create'], [[/Type BACKED UP to save/, '']])
  expect(cancelled.code).not.toBe(0)
  expect(plain(cancelled.out)).toContain('No wallet was saved. These words open nothing. Destroy your note.')
  await expect(stat(join(cancelHome, '.chain-insights', 'wallet.json'))).rejects.toThrow()

  // Words given to `cia wallet import`: sent to restore, and out of the shell history.
  const imported = spawnSync(process.execPath, ['bin/cli.js', 'wallet', 'import', ...lines4(words).join(' ').split(' ')], {
    env: { ...process.env, HOME: cancelHome },
    encoding: 'utf8',
  })
  expect(imported.stderr).toContain('Recovery words go into `cia wallet restore`. Remove this line from your shell history.')
  noWordsIn(imported.stdout + imported.stderr, words)

  // Inside an AI agent's session: refused before anything is made or shown.
  for (const command of [['wallet', 'create'], ['wallet', 'restore'], ['wallet', 'backup']]) {
    const agent = await drive(cancelHome, command, [], { CLAUDECODE: '1' })
    expect(plain(agent.out), command.join(' ')).toContain('Run this yourself in your own terminal, not inside an AI agent.')
  }
})

it('restores by words typed slowly, pasted with gaps, 12 words and an empty line, or two keys in one paste, and nothing reaches the shell', async () => {
  const { home: source, words, file } = await created()
  const { phraseAddresses } = await import('../src/wallet/recovery.js')
  const restoreBy = async (answer: Answer, more: Array<[RegExp, Answer]> = [[/Use these addresses\?/, 'y']]) => {
    const home = await freshHome()
    const run = await drive(home, ['wallet', 'restore'], [[ENTRY, answer], ...more])
    const saved = await readFile(join(home, '.chain-insights', 'wallet.json'), 'utf8').then(JSON.parse, () => null)
    return { run, saved, home }
  }
  // 6 words a line, typed with 1.5 s between the lines.
  const slow = await restoreBy({ lines: lines4(words), gapMs: 1_500 })
  expect(slow.run.code).toBe(0)
  expect(slow.saved).toEqual(file)
  expect(plain(slow.run.out)).toContain('6 words so far. Go on, or press Enter on an empty line when that is all:')
  expect(plain(slow.run.out)).toContain('cia stores the keys of these addresses unencrypted on this computer and pays queries from them.')
  // The 4 lines with 450 ms between them.
  const gaps = await restoreBy({ lines: lines4(words), gapMs: 450 })
  expect(gaps.saved).toEqual(file)
  // 12 words, as Talisman makes them, and an empty line.
  const { mnemonicGenerate, cryptoWaitReady } = await import('@polkadot/util-crypto')
  await cryptoWaitReady()
  const talisman = mnemonicGenerate(12)
  const short = await restoreBy({ lines: [talisman, ''], gapMs: 300 })
  expect(short.run.code).toBe(0)
  const addresses = await phraseAddresses(talisman)
  expect([short.saved.address, short.saved.gamma.owner]).toEqual([addresses.base, addresses.bittensor])
  // Two keys in one paste: no question for the Bittensor key.
  const keys = await restoreBy({ paste: file.paymentKey + '\r' + file.gamma.key + '\r' })
  expect(keys.run.code).toBe(0)
  expect(plain(keys.run.out)).not.toContain('Bittensor private key:')
  expect(keys.saved).toEqual(file)
  // An empty line inside a slow paste is no end: 6 words are no list.
  const hole = await restoreBy({ lines: [lines4(words)[0], '', ...lines4(words).slice(1)], gapMs: 450 })
  expect(hole.saved).toEqual(file)
  // One word on each line, with the numbers of a list.
  const listed = await restoreBy({ lines: words.split(' ').map((word, i) => i + 1 + '. ' + word), gapMs: 60 })
  expect(listed.run.code).toBe(0)
  expect(listed.saved).toEqual(file)
  expect(plain(listed.run.out)).toContain('1 word so far.')
  for (const done of [slow, gaps, short, keys, hole, listed]) {
    noWordsIn(done.run.shell, words)
    noWordsIn(done.run.shell, talisman)
    expect(done.run.shell).not.toContain(file.paymentKey.slice(2, 20))
  }

  // Over an existing wallet: the previous file is named, with the way back.
  const over = await drive(slow.home, ['wallet', 'restore'], [
    [ENTRY, { paste: lines4(words).join('\r') + '\r' }],
    [/Type REPLACE to overwrite it/, 'REPLACE'],
  ])
  expect(over.code).toBe(0)
  expect(plain(over.out)).toMatch(
    /The previous wallet is saved as \/\S+\/\.chain-insights\/wallet\.json\.bak-\S+\. Keep that file private: it can hold private keys\. To go back, run `cia wallet restore` with the private keys of that wallet\./
  )

  // Backup says the words are not kept.
  const backup = await drive(source, ['wallet', 'backup'], [
    [/Show your private keys on this screen\?/, 'y'],
    [/Press Enter to hide the keys/, ''],
  ])
  expect(backup.code).toBe(0)
  expect(plain(backup.out)).toContain('cia does not keep the recovery words of a wallet. These two keys open it as well.')
})
