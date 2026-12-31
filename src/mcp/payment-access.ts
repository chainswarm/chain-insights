import { paymentNetworkNames, paymentNetworks } from '../investigation/payments/networks.js'
import type { NetworkCapabilitiesDocument, NetworkCapability } from './capabilities.js'

// An advertised relationship permits a lookup. It cannot prove a particular
// route, indexed transaction or wallet snapshot. The graph remains the
// authority for names, layer availability and its own history window.
function available(n: NetworkCapability) {
  const ready = n.status === 'live' && n.state === 'ready'
  const facts = n.layers?.facts
  const relationships =
    facts?.enabled === true && Array.isArray(facts.relationships) ? facts.relationships : []
  const evidence =
    ready &&
    n.tools.graph_query_batch === 'available' &&
    n.layers?.chain?.enabled === true &&
    n.chain_admission?.enabled !== false &&
    relationships.includes('TRANSFER')
  return {
    evidence,
    // The warehouse risk flag reports score rows, independently of the
    // versioned wallet reader. Only that reader can attest to paths.
    exposure: ready,
    bridge: evidence && relationships.includes('BRIDGE_CROSSING'),
  }
}

export function withPaymentAccess(document: NetworkCapabilitiesDocument) {
  const counts = new Map<string, number>()
  for (const { network } of document.networks) counts.set(network, (counts.get(network) ?? 0) + 1)
  const routes = document.networks.flatMap((graph) => {
    if (counts.get(graph.network) !== 1) return []
    const ledgers = paymentNetworkNames.filter((n) => paymentNetworks[n].graph === graph.network)
    return ledgers.length ? [{ graph, ledgers, ...available(graph) }] : []
  })
  return {
    ...document,
    payment_access: routes.map(({ graph, ledgers, evidence, exposure, bridge }) => ({
      graph: graph.network,
      ledgers,
      from_timestamp: graph.coverage?.from_timestamp ?? null,
      to_timestamp: graph.coverage?.to_timestamp ?? null,
      complete_through_block: graph.coverage?.complete_through_block ?? null,
      aml_money_trail: evidence ? 'receipt_lookup' : 'unavailable',
      aml_exposure: exposure ? 'wallet_snapshot_required' : 'unavailable',
      risk_layer: graph.layers?.risk?.enabled === true,
      // Other eligible graph endpoints only. Never infer a route from a
      // common symbol, address, transaction amount or catalogue listing.
      bridge_lookup_peers: bridge
        ? routes.filter((r) => r.bridge && r.graph !== graph).map((r) => r.graph.network)
        : [],
      bridge_delivery: 'message_and_receipts_required',
    })),
  }
}

export function formatPaymentAccess(document: NetworkCapabilitiesDocument) {
  const { payment_access } = withPaymentAccess(document)
  if (!payment_access.length) return ''
  return [
    'Payment lookups',
    ...payment_access.map((row) =>
      [
        row.ledgers.join(', '),
        row.aml_money_trail === 'receipt_lookup' ? 'Money trail lookup' : 'Money trail unavailable',
        row.aml_exposure === 'wallet_snapshot_required'
          ? 'Exposure needs a wallet snapshot'
          : 'Exposure unavailable',
        row.risk_layer ? 'Risk layer enabled' : 'Risk layer unavailable',
        row.bridge_lookup_peers.length
          ? 'Check bridge receipts with ' + row.bridge_lookup_peers.join(', ')
          : 'No other bridge graph advertised',
      ].join(' · ')
    ),
    'Check both history windows. A delivery requires a matching message and receipts.',
  ].join('\n')
}
