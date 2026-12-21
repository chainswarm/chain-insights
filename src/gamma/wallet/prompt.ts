import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { GammaError } from '../identity.js'

export function requireTerminal() {
  if (!process.stdin.isTTY || !process.stderr.isTTY || !process.stdout.isTTY) {
    throw new GammaError('Only you can do this. Run this command in an interactive terminal.')
  }
}

async function ask(question: string, visibility: 'private' | 'visible') {
  requireTerminal()
  const output =
    visibility === 'private'
      ? new Writable({
          write(_chunk, _encoding, done) {
            done()
          },
        })
      : process.stderr
  const prompt = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 })
  const controller = new AbortController()
  const stop = () => controller.abort()
  prompt.once('SIGINT', stop)
  prompt.once('close', stop)
  process.stderr.write(question)
  try {
    return await prompt.question('', {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]),
    })
  } catch {
    throw new GammaError('Cancelled. Check cia credits status before repeating a purchase.')
  } finally {
    prompt.close()
    if (visibility === 'private') process.stderr.write('\n')
  }
}

export function askBackupPath() {
  return ask('New encrypted backup file (keep it outside CIA settings): ', 'visible')
}
export async function askPassphrase(action: 'create' | 'unlock' = 'unlock') {
  if (action === 'unlock') return ask('Wallet passphrase: ', 'private')
  const { requirePassphrase } = await import('./vault.js')
  const value = await ask('New wallet passphrase (at least 12 characters): ', 'private')
  requirePassphrase(value)
  if (value !== (await ask('Repeat passphrase: ', 'private'))) {
    throw new GammaError('The passphrases did not match. No wallet was created.')
  }
  return value
}
export async function confirmPurchase() {
  return (await ask('Approve this purchase? Type yes to continue: ', 'visible')).trim() === 'yes'
}
