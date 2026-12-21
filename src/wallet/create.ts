import type { Hex } from 'viem'
import { generatePrivateKey } from 'viem/accounts'

export function generateWalletPrivateKey(): Hex {
  return generatePrivateKey()
}

export function isWalletBackupConfirmed(answer: string): boolean {
  return answer === 'BACKED UP'
}
