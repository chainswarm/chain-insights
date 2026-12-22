import type { ApiPromise } from '@polkadot/api'
import { FINNEY } from '../gamma/identity.js'
import { quietLibraryLogs, RECONNECTING } from '../gamma/quiet.js'

// Each node gets this long. The page asks again every 12 seconds.
const NODE_TIMEOUT_MS = 8_000

/**
 * The TAO and Gamma of one Bittensor wallet at the finalized block, over one
 * connection held until `close`. Gamma is the loose Gamma of the owner key
 * plus the deposit of the payer key when the owner holds it. A node that does
 * not answer is dropped and the next one is asked, within the same read.
 */
export function bittensorBalances(owner: string, payer?: string) {
  let connection: Promise<ApiPromise> | null = null
  let node = 0
  let closed = false
  // Said once per outage: the page shows Unavailable and the next read connects again.
  let lost = false
  quietLibraryLogs()

  /** Leave a connection. Two reads that shared it move to the next node once, not twice. */
  function drop(old: Promise<ApiPromise> | null) {
    if (!old || connection !== old) return
    connection = null
    node += 1
    void old.then((api) => api.disconnect()).catch(() => undefined)
  }

  async function connect() {
    const { ApiPromise, WsProvider } = await import('@polkadot/api')
    // The same node list as every other Bittensor read, the test seam included.
    const { nodes } = await import('../gamma/wallet/chain.js')
    const list = nodes()
    const provider = new WsProvider(list[node % list.length], false, {}, NODE_TIMEOUT_MS)
    try {
      await provider.connect()
      const api = await ApiPromise.create({ provider, noInitWarn: true, throwOnConnect: true })
      if (api.genesisHash.toHex() !== FINNEY.network_genesis) throw new Error('Wrong network')
      return api
    } catch (error) {
      await provider.disconnect().catch(() => undefined)
      throw error
    }
  }

  async function readOnce(open: Promise<ApiPromise>) {
    const api = await open
    // The one reader and the one formatter of every balance screen.
    const { readFunds } = await import('../gamma/wallet/chain.js')
    const { amount } = await import('../gamma/wallet/plan.js')
    const funds = await readFunds(api, { owner, payer: payer ?? owner })
    return { tao: amount(funds.tao), gamma: amount(funds.loose + (payer ? funds.deposit : 0n)) }
  }

  /** One node, one time limit. A failure leaves that node. */
  async function attempt() {
    if (closed) throw new Error('Closed')
    const open = (connection ??= connect())
    let timer: NodeJS.Timeout | undefined
    try {
      return await Promise.race([
        readOnce(open),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Finney read timed out')), NODE_TIMEOUT_MS)
        }),
      ])
    } catch (error) {
      drop(open)
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    async read() {
      try {
        const result = await attempt().catch(attempt)
        lost = false
        return result
      } catch (error) {
        if (!lost && !closed) {
          lost = true
          process.stderr.write(RECONNECTING + '\n')
        }
        throw error
      }
    },
    close() {
      closed = true
      drop(connection)
    },
  }
}
