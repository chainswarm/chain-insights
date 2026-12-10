import { loadConfig } from '../config/index.js'
import { createConfiguredGraphMcpFetch, WalletProofRequiredError } from './client.js'

export async function forgetSessions(): Promise<void> {
  let response: Response
  try {
    const config = await loadConfig()
    const send = await createConfiguredGraphMcpFetch(config, undefined, { requireWalletProof: true })
    response = await send(new URL('/session/forget', config.graphMcpEndpoint), {
      method: 'POST',
      redirect: 'error',
    })
  } catch (error) {
    if (error instanceof WalletProofRequiredError) throw error
    throw new Error('Could not send the signed removal request to the hosted server.')
  }
  if (!response.ok) {
    throw new Error(`The hosted server refused the removal request (HTTP ${response.status}).`)
  }
  console.log('The hosted server accepted the removal request.')
}
