import type { Hex } from 'viem'
import type { PaymentApprovalResult } from './tools.js'

type Approval = {
  submit(): Promise<Hex>
  confirm(hash: Hex): Promise<'success' | 'reverted'>
  read(): Promise<bigint | null>
}

/** Once submission starts, every subsequent operation must be a read. */
export async function runApproval(
  current: bigint | null,
  minimum: bigint,
  service: Approval
): Promise<PaymentApprovalResult> {
  if (current === null) throw new Error('Cannot verify your USDC allowance. No approval was sent.')
  if (current >= minimum) {
    return { status: 'already_ready', paymentApprovalUnits: current, minimumApprovalUnits: minimum }
  }
  let hash: Hex | undefined
  let status: 'success' | 'reverted'
  try {
    hash = await service.submit()
    status = await service.confirm(hash)
  } catch {
    const ref = hash && /^0x[0-9a-f]{64}$/i.test(hash) ? ' (' + hash + ')' : ''
    throw new Error(
      'USDC approval unconfirmed' +
        ref +
        '. Check the original transaction on Base before trying again.'
    )
  }
  if (status === 'reverted') throw new Error('The USDC approval reverted on Base.')
  const actual = await service.read()
  if (actual === null) {
    throw new Error('Approval confirmed. Check the current allowance with cia wallet approval.')
  }
  return {
    status: 'approved',
    txHash: hash,
    paymentApprovalUnits: actual,
    minimumApprovalUnits: minimum,
  }
}
