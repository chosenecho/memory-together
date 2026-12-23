// MT-10 counts committed provider records, never streaming deltas.
// Use only the isolated single-turn, read-only office benchmark.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { resolve, join, relative, isAbsolute } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

const dir = resolve(process.argv[2])
const home = join(dir, 'host/home/.dsh')
const result = JSON.parse(readFileSync(join(dir, 'result.json')))
const sessions = join(home, 'sessions')
const paths = readdirSync(sessions, {recursive:true}).filter(p => p.endsWith('session.v4.jsonl.zstd'))
assert.equal(paths.length, 1)
const bytes = readFileSync(join(sessions, paths[0]))
const magic = Buffer.from('28b52ffd', 'hex')
const chunks = []
for (let start = 0; start < bytes.length;) {
  assert.ok(bytes.subarray(start,start+4).equals(magic))
  const next = bytes.indexOf(magic, start+4)
  const end = next === -1 ? bytes.length : next
  chunks.push(zstdDecompressSync(bytes.subarray(start, end)))
  start = end
}
const rows = Buffer.concat(chunks).toString('utf8').trim().split('\n').map(line => JSON.parse(line))
const events = type => rows.filter(r => r.type === type).map(r => r.data)
const usage = events('assistant/message').map(d => d.usage)
assert.ok(usage.length && usage.every(u => Number.isFinite(u?.inputTokens) && Number.isFinite(u.outputTokens)))
const sum = field => usage.reduce((n,u) => n + (u[field] ?? 0), 0)
const input = sum('inputTokens'), cached = sum('cacheReadTokens'), written = sum('cacheWriteTokens')
const output = sum('outputTokens'), total = input + cached + written + output
assert.equal(total, result.usage.total_tokens)
assert.equal(input + cached + written, result.usage.prompt_tokens)
assert.equal(output, result.usage.completion_tokens)
for (const u of usage) assert.equal(u.totalTokens, u.inputTokens + u.outputTokens + (u.cacheReadTokens??0) + (u.cacheWriteTokens??0))
const calls = events('tool/call')
const dispatched = events('tool/ptc-dispatch')
const errors = events('tool/result').filter(d => d.message.isError).length + dispatched.filter(d => d.isError).length
const batches = [...new Set(calls.map(c => c.step))].map(step => {
  const group = calls.filter(c => c.step === step)
  return { step, tools: group.map(c => c.name),
    inner: dispatched.filter(d => group.some(c => c.callId === d.rootCallId)).map(d => d.name) }
})
const observed = [...calls,...dispatched].every(c => ['read','glob','grep','run_code'].includes(c.name)) && calls.every(c => c.name !== 'run_code' || dispatched.some(d => d.rootCallId === c.callId))
const files = []
let searches = 0
const root = resolve(home,'memory-together/memory')
for (const c of [...calls,...dispatched]) {
  if (['grep','glob'].includes(c.name)) searches++
  if (c.name !== 'read') continue
  const args = typeof c.arguments === 'string' ? JSON.parse(c.arguments) : c.arguments
  const path = resolve(dir,'host/home/Documents/deepseek-harness/default-workspace',args.file_path)
  const name = relative(root, path)
  assert.ok(name && !isAbsolute(name) && !name.startsWith('..'))
  files.push(name)
}
// This particular fixture has one nonempty file. Never read a model-supplied path.
assert.ok(files.every(name => /^[a-z]+\.md$/.test(name)))
const empty = files.filter(p=>p !== 'material.md').length
const header = events('request/header')[0].header
const sample = {
  status:result.status, preset:result.preset, models:result.models, dsh:result.dsh,
  package:result.builds['memory-together'].pack_sha512,
  toolsHash:createHash('sha256').update(JSON.stringify(header.tools)).digest('hex'),
  first: usage[0].inputTokens+(usage[0].cacheReadTokens??0)+(usage[0].cacheWriteTokens??0),
  firstCache:usage[0].cacheReadTokens??0, input,cached,written,output,total,
  requests:usage.length, calls:calls.length, batches, errors,
  reads:observed?files.length:null, empty:observed?empty:null, searches:observed?searches:null,
  repeated:observed?files.length-new Set(files).size:null, files, seconds:result.steps[0].seconds,
}
writeFileSync(join(dir,'metrics.json'), JSON.stringify(sample,null,2))
console.log(JSON.stringify({status:sample.status,requests:sample.requests,reads:sample.reads,empty:sample.empty,total}))
