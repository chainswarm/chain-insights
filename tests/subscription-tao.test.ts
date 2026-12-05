import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { checkedQuote, purchase, receiptText } from '../src/subscription/tao.js'

const beneficiary = '0x' + 'ab'.repeat(20)
const payer = '5' + 'A'.repeat(47)
const q = {
  quote: 'signed',
  quote_id: 'a'.repeat(32),
  beneficiary,
  payer,
  receiver: '5' + 'B'.repeat(47),
  genesis_hash: '0x' + '00'.repeat(32),
  amount_rao: '2150000',
  days: 7,
  issued_at: '2026-01-30T12:00:00Z',
  expires_at: '2026-01-30T12:10:00Z',
  consent_message: ['cia-tao-consent-v1', 'a'.repeat(32), beneficiary, payer].join('\n'),
}

describe('native TAO quote and receipt', () => {
  it('binds the external signature to the requested account, payer and duration', () => {
    const req = { days: 7, payer }
    expect(checkedQuote(q, beneficiary, req)).toEqual(q)
    for (const change of [
      { days: 9 },
      { beneficiary: '0x' + 'cc'.repeat(20) },
      { consent_message: 'other' },
    ]) {
      expect(() => checkedQuote({ ...q, ...change }, beneficiary, req)).toThrow()
    }
  })
  it('binds the receipt signature to one event in one finalized block', () => {
    const block = '0x' + 'ef'.repeat(32)
    expect(receiptText(q, block, 0)).toEqual(
      ['cia-tao-receipt-v1', q.quote_id, block, '0'].join('\n')
    )
  })
  it('replays the saved signed receipt after a lost response without asking for payment again', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tao-purchase-'))
    const log = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const srSignature = '0x' + 'ab'.repeat(64)
    const answers = [srSignature, '123', '0x' + 'ff'.repeat(32), '1', srSignature]
    const ask = async () => {
      const answer = answers.shift()
      if (!answer) throw new Error('unexpected question')
      return answer
    }
    const resume = { kind: 'resume', quoteId: q.quote_id } as const
    let originalProof: unknown
    try {
      await expect(
        purchase({ kind: 'buy', days: 7, payer }, beneficiary, dir, ask, async (path, body) => {
          if (path === 'quote')
            return Response.json({
              ...q,
              issued_at: new Date().toISOString(),
              expires_at: new Date(Date.now() + 600000).toISOString(),
            })
          if (path === 'consent') {
            expect(log.mock.calls.flat().join('')).not.toContain('Send exactly')
            return Response.json({ status: 'confirmed' })
          }
          originalProof = body
          throw new Error('connection lost')
        })
      ).rejects.toThrow('connection lost')
      expect(answers).toEqual([])
      const paid = await purchase(resume, beneficiary, dir, ask, async (path, body) => {
        expect(path).toBe('redeem')
        expect(body).toEqual(originalProof)
        return Response.json({ status: 'credited', grant_id: 'receipt-grant' })
      })
      expect(paid.status).toBe('credited')
      expect(
        log.mock.calls
          .flat()
          .join('')
          .match(/Send exactly/g)
      ).toHaveLength(1)
    } finally {
      log.mockRestore()
      await rm(dir, { recursive: true, force: true })
    }
  })
})
