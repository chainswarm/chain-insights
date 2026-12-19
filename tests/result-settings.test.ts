import { inspect } from 'node:util'
import { describe, expect, it } from 'vitest'
import {
  RESULT_SETTING_DEFAULTS,
  exitOnBadResultSettings,
  parseResultSettings,
  type ResultSettings,
} from '../src/mcp/result/settings.js'

function settingsOf(env: NodeJS.ProcessEnv): ResultSettings {
  const outcome = parseResultSettings(env)
  if (!outcome.ok) throw new Error(`expected settings, got the refusal: ${outcome.line}`)
  return outcome.settings
}

function refusalOf(env: NodeJS.ProcessEnv): string {
  const outcome = parseResultSettings(env)
  if (outcome.ok) throw new Error('expected a refusal, got settings')
  return outcome.line
}

/** The refusal line: the program, the setting, its allowed values, the value got, and how to get the default. */
function line(text: string, fallback: string): string {
  return `chain-insights: ${text}; unset it for the default (${fallback})`
}

describe('result settings', () => {
  it('reads the six defaults when nothing is set', () => {
    const settings = settingsOf({})
    expect({
      local_results: settings.local_results,
      page_rows: settings.page_rows,
      store_max: settings.store_max,
      store_max_bytes: settings.store_max_bytes,
      evidence_max: settings.evidence_max,
      answer_hint: settings.answer_hint,
    }).toEqual({
      local_results: 'on',
      page_rows: 200,
      store_max: 50,
      store_max_bytes: 134_217_728,
      evidence_max: 10,
      answer_hint: 'on',
    })
    expect(RESULT_SETTING_DEFAULTS.page_rows).toBe(200)
  })

  it('reads each word and each bound of every range', () => {
    const low = settingsOf({
      CIA_LOCAL_RESULTS: 'resource',
      CIA_RESULT_PAGE_ROWS: '10',
      CIA_RESULT_STORE_MAX: '1',
      CIA_RESULT_STORE_MAX_BYTES: '1048576',
      CIA_ANSWER_EVIDENCE_MAX: '1',
      CIA_ANSWER_HINT: 'off',
    })
    expect([low.local_results, low.page_rows, low.store_max, low.store_max_bytes, low.evidence_max, low.answer_hint])
      .toEqual(['resource', 10, 1, 1_048_576, 1, 'off'])
    const high = settingsOf({
      CIA_LOCAL_RESULTS: 'off',
      CIA_RESULT_PAGE_ROWS: '1000',
      CIA_RESULT_STORE_MAX: '500',
      CIA_RESULT_STORE_MAX_BYTES: '1073741824',
      CIA_ANSWER_EVIDENCE_MAX: '10',
    })
    expect([high.local_results, high.page_rows, high.store_max, high.store_max_bytes, high.evidence_max])
      .toEqual(['off', 1000, 500, 1_073_741_824, 10])
  })

  it('reads a word in any case and a value with spaces around it', () => {
    const settings = settingsOf({ CIA_LOCAL_RESULTS: ' ON ', CIA_ANSWER_HINT: 'Off', CIA_RESULT_PAGE_ROWS: ' 200 ' })
    expect([settings.local_results, settings.answer_hint, settings.page_rows]).toEqual(['on', 'off', 200])
  })

  it('reads an empty value as not set', () => {
    expect(settingsOf({ CIA_RESULT_PAGE_ROWS: '', CIA_LOCAL_RESULTS: '' }).page_rows).toBe(200)
  })

  it.each([
    [{ CIA_LOCAL_RESULTS: 'of' }, line('CIA_LOCAL_RESULTS must be on, resource or off, got of', 'on')],
    [{ CIA_ANSWER_HINT: 'yes' }, line('CIA_ANSWER_HINT must be on or off, got yes', 'on')],
    [{ CIA_RESULT_PAGE_ROWS: '9' }, line('CIA_RESULT_PAGE_ROWS must be a whole number from 10 to 1000, got 9', '200')],
    [{ CIA_RESULT_PAGE_ROWS: '1001' }, line('CIA_RESULT_PAGE_ROWS must be a whole number from 10 to 1000, got 1001', '200')],
    [{ CIA_RESULT_PAGE_ROWS: '20.5' }, line('CIA_RESULT_PAGE_ROWS must be a whole number from 10 to 1000, got 20.5', '200')],
    [{ CIA_RESULT_PAGE_ROWS: '2e2' }, line('CIA_RESULT_PAGE_ROWS must be a whole number from 10 to 1000, got 2e2', '200')],
    [{ CIA_RESULT_STORE_MAX: '0' }, line('CIA_RESULT_STORE_MAX must be a whole number from 1 to 500, got 0', '50')],
    [{ CIA_RESULT_STORE_MAX: '501' }, line('CIA_RESULT_STORE_MAX must be a whole number from 1 to 500, got 501', '50')],
    [
      { CIA_RESULT_STORE_MAX_BYTES: '1048575' },
      line('CIA_RESULT_STORE_MAX_BYTES must be a whole number from 1048576 to 1073741824, got 1048575', '134217728'),
    ],
    [
      { CIA_RESULT_STORE_MAX_BYTES: '1073741825' },
      line('CIA_RESULT_STORE_MAX_BYTES must be a whole number from 1048576 to 1073741824, got 1073741825', '134217728'),
    ],
    [{ CIA_ANSWER_EVIDENCE_MAX: '0' }, line('CIA_ANSWER_EVIDENCE_MAX must be a whole number from 1 to 10, got 0', '10')],
    // The bound may be lowered, never raised: the published schema says at most 10.
    [{ CIA_ANSWER_EVIDENCE_MAX: '11' }, line('CIA_ANSWER_EVIDENCE_MAX must be a whole number from 1 to 10, got 11', '10')],
  ])('refuses %o with one line, never a default', (env, line) => {
    expect(refusalOf(env)).toBe(line)
  })

  it('names the first bad setting only, in one line', () => {
    const line = refusalOf({ CIA_LOCAL_RESULTS: 'x', CIA_RESULT_PAGE_ROWS: '1' })
    expect(line.split('\n')).toHaveLength(1)
    expect(line.startsWith('chain-insights: CIA_LOCAL_RESULTS ')).toBe(true)
  })

  it('exits 2 with the one line on stderr when a value is bad', () => {
    const written: string[] = []
    const codes: number[] = []
    const io = {
      stderr: (text: string) => void written.push(text),
      exit: (code: number): never => {
        codes.push(code)
        throw new Error('exited')
      },
    }
    expect(() => exitOnBadResultSettings({ CIA_LOCAL_RESULTS: 'of' }, io)).toThrow('exited')
    expect(codes).toEqual([2])
    expect(written).toEqual(['chain-insights: CIA_LOCAL_RESULTS must be on, resource or off, got of; unset it for the default (on)\n'])
  })

  it('returns the settings and writes nothing when every value is good', () => {
    const written: string[] = []
    const io = {
      stderr: (text: string) => void written.push(text),
      exit: (code: number): never => {
        throw new Error(`exited ${code}`)
      },
    }
    expect(exitOnBadResultSettings({ CIA_RESULT_PAGE_ROWS: '50' }, io).page_rows).toBe(50)
    expect(written).toEqual([])
  })

  it('makes a 32-byte cursor key at start, a new one each start', () => {
    const one = settingsOf({}).cursor_key
    const two = settingsOf({}).cursor_key
    expect(one).toBeInstanceOf(Buffer)
    expect(one).toHaveLength(32)
    expect(one.equals(two)).toBe(false)
  })

  it('writes the cursor key nowhere: not in JSON, not in a printed object, not in a spread copy', () => {
    const settings = settingsOf({})
    const key = settings.cursor_key
    const forms = [key.toString('hex'), key.toString('base64'), key.toString('base64url')]
    const printed = [
      JSON.stringify(settings),
      inspect(settings, { depth: 5 }),
      JSON.stringify({ ...settings }),
      Object.keys(settings).join(','),
    ]
    for (const text of printed) {
      expect(text).not.toContain('cursor_key')
      for (const form of forms) expect(text).not.toContain(form)
    }
  })

  it('takes the key maker from the caller, so a test can pin it', () => {
    const fixed = Buffer.alloc(32, 7)
    const outcome = parseResultSettings({}, () => fixed)
    expect(outcome.ok && outcome.settings.cursor_key.equals(fixed)).toBe(true)
  })

  it('refuses a key maker that does not give 32 bytes', () => {
    expect(() => parseResultSettings({}, () => Buffer.alloc(16))).toThrow('32 bytes')
  })
})
