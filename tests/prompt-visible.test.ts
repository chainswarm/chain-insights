import { PassThrough } from 'node:stream'
import { expect, it } from 'vitest'
import { askLine } from '../src/gamma/wallet/prompt.js'

/** What a terminal shows after these bytes: cursor to a column, clear to the end, new line. */
function drawn(bytes: string) {
  const lines = ['']
  let column = 0
  for (const part of bytes.match(/\x1b\[\d*[A-Za-z]|\r|\n|[^\x1b\r\n]+/g) ?? []) {
    const last = lines.length - 1
    if (part === '\n') {
      lines.push('')
      column = 0
    } else if (part === '\r') column = 0
    else if (part.startsWith('\x1b')) {
      if (part.endsWith('G')) column = Number(part.slice(2, -1) || 1) - 1
      else if (/[JK]$/.test(part)) lines[last] = lines[last]!.slice(0, column)
      else throw new Error('Unknown terminal code ' + JSON.stringify(part))
    } else {
      lines[last] = lines[last]!.padEnd(column).slice(0, column) + part + lines[last]!.slice(column + part.length)
      column += part.length
    }
  }
  return lines
}

it.each(['visible', 'private'] as const)('keeps a %s question on the screen while it waits', async (visibility) => {
  const input = new PassThrough()
  const screen = new PassThrough()
  let bytes = ''
  screen.on('data', (chunk) => (bytes += chunk))
  const answer = askLine('Type yes to continue: ', visibility, input, screen)
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(drawn(bytes).at(-1)).toBe('Type yes to continue: ')
  input.write('yes\r')
  expect(await answer).toBe('yes')
  expect(drawn(bytes)[0]).toBe('Type yes to continue: ' + (visibility === 'visible' ? 'yes' : ''))
})
