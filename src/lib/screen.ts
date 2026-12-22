// One look for every terminal screen: the title of the USDC top-up card and `Label:  value` rows.
const WIDTH = 13

export const screen = {
  title: (text: string) => 'Chain Insights  ·  ' + text,
  /** An empty label continues the row above. A long label still keeps one space before the value. */
  row: (label: string, value: string) => {
    const head = label ? label + ':' : ''
    return head.padEnd(Math.max(WIDTH, head.length + 1)) + value
  },
  /** Coldkeys and hotkeys have the same format, so a screen names which one it shows. */
  coldkey: (address: string) => address + ' (coldkey)',
}
