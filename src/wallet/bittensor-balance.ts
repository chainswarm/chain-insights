import type { ApiPromise } from '@polkadot/api'
import { FINNEY } from '../gamma/identity.js'
import { quietLibraryLogs, RECONNECTING } from '../gamma/quiet.js'

const READ_TIMEOUT_MS = 15_000

/**
 * The TAO and Gamma of one Bittensor wallet at the finalized block, over one
 * connection held until `close`. Gamma is the loose Gamma of the owner key
 * plus the deposit of the payer key when the owner holds it. A failed read
 * drops the connection; the next read opens a new one.
 */
export function bittensorBalances(owner: string, payer?: string) {
  let connection: Promise<ApiPromise> | null = null
  let closed = false
  // Said once per drop: the page shows Unavailable and the next read connects again.
  let lost = false
  quietLibraryLogs()

  function drop() {
    const old = connection
    connection = null
    void old?.then((api) => api.disconnect()).catch(() => undefined)
  }

  async function connect() {
    const { ApiPromise, WsProvider } = await import('@polkadot/api')
    // The same node list as every other Bittensor read, the test seam included.
    const { nodes } = await import('../gamma/wallet/chain.js')
    const provider = new WsProvider(nodes()[0], false, {}, READ_TIMEOUT_MS)
    await provider.connect()
    const api = await ApiPromise.create({ provider, noInitWarn: true, throwOnConnect: true })
    if (api.genesisHash.toHex() !== FINNEY.network_genesis) {
      await api.disconnect()
      throw new Error('Wrong network')
    }
    return api
  }

  async function read() {
    if (closed) throw new Error('Closed')
    connection ??= connect()
    const api = await connection
    // The one reader and the one formatter of every balance screen.
    const { readFunds } = await import('../gamma/wallet/chain.js')
    const { amount } = await import('../gamma/wallet/plan.js')
    const funds = await readFunds(api, { owner, payer: payer ?? owner })
    return { tao: amount(funds.tao), gamma: amount(funds.loose + (payer ? funds.deposit : 0n)) }
  }

  return {
    async read() {
      let timer: NodeJS.Timeout | undefined
      try {
        const result = await Promise.race([
          read(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('Finney read timed out')), READ_TIMEOUT_MS)
          }),
        ])
        lost = false
        return result
      } catch (error) {
        if (connection && !lost && !closed) {
          lost = true
          process.stderr.write(RECONNECTING + '\n')
        }
        drop()
        throw error
      } finally {
        clearTimeout(timer)
      }
    },
    close() {
      closed = true
      drop()
    },
  }
}
