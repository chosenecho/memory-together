import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
for (const [entry, name, inject] of [
  ['.', 'memory-together-settings', ['webServer']],
  ['./runtime', 'memory-together-runtime',
    ['agentPresets', 'systemPrompt', 'agents', 'sandboxPolicy', 'fs', 'tools']]
]) {
  const plugin = await import(pathToFileURL(resolve(pkg.exports[entry])))
  assert.equal(plugin.name, name)
  assert.equal(typeof plugin.apply, 'function')
  assert.deepEqual(plugin.inject, inject)
}
