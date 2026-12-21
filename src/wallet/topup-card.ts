// Every top-up rail shares this wallet card. The caller supplies the QR image
// and the balance line below the badge.
export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

export function walletCard(options: {
  logo: string
  background: string
  subtitle: string
  badge: string
  qrSvg: string
  address: string
  /** A 48-character Bittensor address: smaller text and padding, one line at 400px. */
  narrowAddress?: boolean
}) {
  const { logo, background, subtitle, badge, qrSvg, address, narrowAddress } = options
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body {
    font-family: Inter, -apple-system, BlinkMacSystemFont, sans-serif;
    background: rgba(10, 12, 17, 1) url('${background}') top left / contain no-repeat;
    color: rgba(255, 255, 255, 0.9);
    display: flex;
    justify-content: center;
    padding: 24px;
    line-height: 1.3;
  }
  .card {
    max-width: 400px;
    width: 100%;
    background: rgba(19, 19, 24, 1);
    border: 1px solid rgba(255, 255, 255, 0.06);
    border-radius: 12px;
    padding: 28px 24px;
    text-align: center;
  }
  .logo { margin-bottom: 8px; }
  .logo img { height: 24px; }
  .subtitle { color: rgba(255, 255, 255, 0.5); font-size: 13px; margin-bottom: 20px; }
  .qr { margin-bottom: 16px; }
  .qr svg { border-radius: 12px; background: #fff; padding: 10px; }
  .address-wrap {
    position: relative;
    margin-bottom: 16px;
  }
  .address {
    width: 100%;
    background: rgba(10, 12, 17, 1);
    border: 1px solid rgba(255, 255, 255, 0.06);
    border-radius: 8px;
    padding: 10px 14px;
    font-family: 'SF Mono', 'Fira Code', monospace;
    font-size: 11px; color: #f2dda6; word-break: break-all;
    cursor: pointer; text-align: center;
    transition: border-color 0.3s linear;
    -webkit-user-select: all; user-select: all;
    outline: none;
  }
  .address.narrow { padding: 10px 6px; font-size: 10px; }
  .address:focus { border-color: #ae9d71; }
  .address-hint {
    font-size: 10px; color: rgba(255,255,255,0.3);
    text-align: center; margin-top: 4px;
  }
  .badge {
    display: inline-flex; align-items: center; gap: 6px;
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid rgba(255, 255, 255, 0.06);
    border-radius: 20px; padding: 5px 12px;
    font-size: 11px; color: rgba(255, 255, 255, 0.5); margin-bottom: 20px;
  }
  .badge .dot { width: 7px; height: 7px; border-radius: 50%; background: #f2dda6; }
  .balance-line {
    font-size: 13px;
    color: rgba(255, 255, 255, 0.5);
    margin-bottom: 20px;
    line-height: 1.4;
  }
  .balance-line .amount {
    color: #4feb69;
    font-weight: 600;
  }
  .balance-line .gas {
    color: #f2dda6;
    font-weight: 600;
  }
  @keyframes flash { 0%{opacity:0.4} 100%{opacity:1} }
  .balance-line.flash .amount { animation: flash 1s ease-out; }
  .hint {
    margin-top: 14px; font-size: 12px;
    color: rgba(255, 255, 255, 0.3);
    line-height: 1.5;
  }
</style>
</head>
<body>
<div class="card">
  <div class="logo"><img src="${logo}" alt="Chain Insights"></div>
  <p class="subtitle">${subtitle}</p>
  <div class="qr">${qrSvg}</div>
  <div class="address-wrap">
    <div class="address${narrowAddress ? ' narrow' : ''}" id="addr">${escapeHtml(address)}</div>
    <div class="address-hint" id="addrHint">Click to copy address</div>
  </div>
  <div class="badge"><span class="dot"></span>${badge}</div>
`
}

export const copyAddressScript = `function selectAndCopy() {
  var addr = document.getElementById('addr');
  var hint = document.getElementById('addrHint');
  // Select the text
  var r = document.createRange();
  r.selectNodeContents(addr);
  var s = window.getSelection();
  s.removeAllRanges();
  s.addRange(r);
  // Try every clipboard method available
  var copied = false;
  try { copied = document.execCommand('copy'); } catch(e) {}
  if (!copied && navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(addr.textContent).then(function() {
      hint.textContent = 'Copied!'; hint.style.color = '#4feb69';
      setTimeout(function() { hint.textContent = 'Click to copy address'; hint.style.color = ''; }, 2000);
    }).catch(function() {});
  }
  if (copied) {
    hint.textContent = 'Copied!'; hint.style.color = '#4feb69';
    setTimeout(function() { hint.textContent = 'Click to copy address'; hint.style.color = ''; }, 2000);
  } else {
    hint.textContent = 'Selected — press Ctrl+C'; hint.style.color = '#f2dda6';
    setTimeout(function() { hint.textContent = 'Click to copy address'; hint.style.color = ''; }, 3000);
  }
}
`
