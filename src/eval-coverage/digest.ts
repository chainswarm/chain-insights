import { createHash } from 'node:crypto'
import { LEFT_OUT, type Digest, type TrackedFile } from './types.js'

export function canonicalOf(path: string, text: string): string {
  const value = JSON.parse(text)
  if (path === 'plugin/.mcp.json') {
    const pin = '--package=chain-insights@'
    const version = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/
    for (const server of Object.values<{ args?: string[] }>(value.mcpServers)) {
      if (server.args)
        server.args = server.args.map((arg) =>
          arg.startsWith(pin) && version.test(arg.slice(pin.length)) ? pin : arg
        )
    }
  } else {
    value.version = ''
    if (path === 'package-lock.json') value.packages[''].version = ''
  }
  return JSON.stringify(value, null, 2) + '\n'
}
export function included({ path }: TrackedFile) {
  return !LEFT_OUT.some((item) => (item.endsWith('/') ? path.startsWith(item) : path === item))
}
export function digestOf(files: TrackedFile[]): Digest {
  const hash = createHash('sha256')
  for (const { path, mode, id } of files
    .filter(included)
    .sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)))) {
    hash.update(path + '\0' + mode + '\0' + id + '\n')
  }
  return hash.digest('hex') as Digest
}
