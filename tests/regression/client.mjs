// Verify the artifact a loader receives, not the source used to build it.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
assert.equal(pkg.name, 'dsh-memory-together')
assert.equal(pkg.exports['.'], './index.mjs')
assert.equal(pkg.exports['./client'], './client.js')
assert.deepEqual(pkg.dsh.client, {
  "platform": "web",
  "immediately": true,
  "inject": [
    "@deepseek-ai/dsh-client-ui-settings-general"
  ]
})
const seen = []
globalThis.window = { __ModuleLoader__: { load: module => seen.push(module) } }

await import(pathToFileURL(resolve(pkg.exports['./client'])))
assert.deepEqual(seen.map(m => [m.id, typeof m.factory]), [[pkg.name, 'function']])
