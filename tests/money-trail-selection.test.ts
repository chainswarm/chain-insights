import { describe, expect, it } from 'vitest'
import { principal, type Debit } from '../src/investigation/payments/principal.js'
import { selectPayment, type Payment } from '../src/mcp/payment-evidence.js'

const address = (n: string) => '0x' + n.repeat(40)
const debit: Debit = {
  network: 'robinhood',
  transaction: '0x' + '1'.repeat(64),
  blockHash: '0x' + '2'.repeat(64),
  block: 90,
  contract: address('3'),
  sender: address('4'),
  receiver: address('5'),
  raw: '9007199254740993',
  decimals: 18,
  dispatchLog: 23,
}
function transfer(event: number, patch: Partial<Payment> = {}): Payment {
  return {
    key: [debit.network, debit.transaction, event, 0],
    block: 90,
    time: 1000,
    version: debit.blockHash,
    position: 1,
    kind: 'erc20',
    from: debit.sender,
    to: debit.receiver,
    raw: debit.raw,
    asset: { network: debit.network, contract: debit.contract, symbol: 'TOKEN', decimals: 18 },
    destination: { kind: 'wallet' },
    proof: 'log-' + event,
    ...patch,
  }
}
describe('economic debit', () => {
  it('distinguishes missing native calls from an unverified token sibling', () => {
    const token = transfer(9, { ambiguous: true, incomplete: true, ambiguityScope: 'native-only' })
    expect(principal([token], debit)).toBe(token)
    expect(principal([token, transfer(8, { ambiguous: true })], debit)).toBeUndefined()
    expect(
      selectPayment({ network: debit.network, tx_hash: debit.transaction }, [token], () => true)
        .kind
    ).toBe('choose')
  })
  it('uses the pinned parties, contract and exact integer even when another transfer is larger', () => {
    const expected = transfer(11)
    const siblings = [
      transfer(3, { raw: '9007199254740994' }),
      transfer(4, { to: address('a') }),
      transfer(6, { asset: { ...expected.asset, contract: address('b') } }),
      expected,
      transfer(32),
    ]
    expect(principal(siblings, debit)).toBe(expected)
    const plain = selectPayment(
      { network: debit.network, tx_hash: debit.transaction },
      siblings,
      () => true
    )
    expect(plain.kind).toBe('choose')
  })
  it('leaves duplicate, ambiguous, conflicting and partially known contenders unresolved', () => {
    const first = transfer(6)
    for (const extra of [
      transfer(7),
      transfer(7, { ambiguous: true }),
      transfer(7, { version: '0x' + 'f'.repeat(64) }),
      transfer(7, { asset: { ...first.asset, rawUnits: true } }),
      transfer(7, { asset: { ...first.asset, decimals: 8 } }),
    ]) {
      expect(principal([first, extra], debit)).toBeUndefined()
    }
    expect(principal([first], { ...debit, network: 'ethereum' })).toBeUndefined()
    expect(principal([first], { ...debit, raw: '9007199254740992' })).toBeUndefined()
  })
})
