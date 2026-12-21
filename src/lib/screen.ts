// One look for every terminal screen: the title of the USDC top-up card and `Label:  value` rows.
const WIDTH = 13

export const screen = {
  title: (text: string) => 'Chain Insights  ·  ' + text,
  /** An empty label continues the row above. */
  row: (label: string, value: string) => (label ? label + ':' : '').padEnd(WIDTH) + value,
}
