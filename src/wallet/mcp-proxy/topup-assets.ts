import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))

// Pre-load assets — try dist/assets first (installed), then src/assets (dev)
function loadAsset(name: string): Buffer {
  const paths = [
    join(__dirname, 'assets', name), // dist/assets/ (global install)
    join(__dirname, '..', 'src', 'assets', name), // src/assets/ (dev)
  ]
  for (const p of paths) {
    try {
      return readFileSync(p)
    } catch {
      /* try next */
    }
  }
  console.error(`[chain-insights] Warning: asset ${name} not found`)
  return Buffer.alloc(0)
}

export const logoPng = loadAsset('logo.png')
export const bgPatternPng = loadAsset('bg-pattern.png')
