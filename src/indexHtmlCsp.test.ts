// The Content-Security-Policy allows index.html's inline theme script by its hash, so an edit to
// that script must update the hash in both places the policy is defined (Cloudflare and Vercel),
// or browsers block it and the saved theme flashes in late.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

describe("index.html's inline script", () => {
  const scripts = [...read('index.html').matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1])
  const hashes = scripts.map((script) => `'sha256-${createHash('sha256').update(script).digest('base64')}'`)

  it.each(['public/_headers', 'vercel.json'])('is allowed by the policy in %s', (file) => {
    expect(hashes.length).toBeGreaterThan(0)
    for (const hash of hashes) expect(read(file)).toContain(hash)
  })
})
