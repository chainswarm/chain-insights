type Topup = {
  token: 'USDC' | 'TAO' | 'Gamma'
  network: string
  address: string
  qr: string
  url?: string
  hotkey?: string
}

export function topupText({ token, network, address, qr, url, hotkey }: Topup) {
  return [
    'Chain Insights  ·  ' + token + ' on ' + network.split(' (')[0],
    '',
    qr,
    ...(url ? ['Top-up URL: ' + url] : []),
    'Wallet:     ' + address,
    ...(hotkey ? ['Hotkey:     ' + hotkey] : []),
    'Network:    ' + network,
    'Token:      ' + token,
  ].join('\n')
}
