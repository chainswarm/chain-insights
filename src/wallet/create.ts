import type { Hex } from 'viem'
import { generatePrivateKey } from 'viem/accounts'

export function generateWalletPrivateKey(): Hex {
  return generatePrivateKey()
}

