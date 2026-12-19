// Cross-layer integration regression for Memory Together.
//
// This file wires the real production modules together under a throwaway
// DSH_HOME (never the real user data directory):
//
//   memory-store.mjs  → real MemoryStore / memoryEvents / state.json
//   memory-tools.mjs  → real createMemoryTools + actual tool.execute()
//   runtime.mjs       → real Host plugin injected into a fake Host / Agent
//   index.mjs         → real settings Host handler behind a small real HTTP server
//
// Only the DSH host packages (not installed in this folder) are stubbed via
// registerHooks: `defineTool` is the identity function and
// `@deepseek-ai/dsh-tools/pipeline` is a faithful in-memory NativeToolRegistry.
// No real DSH process, model, network peer or user directory is used.
//
// Run alone with:  node --test --test-isolation=none integration.test.mjs

import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { createServer } from 'node:http'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import vm from 'node:vm'

const SETTINGS_ROUTE = '/memory-together/settings'

const PIPELINE_STUB = 'data:text/javascript,' + encodeURIComponent(`
export class NativeToolRegistry {
  constructor(label = 'native') { this.label = label; this.entries = new Map(); this.sources = [] }
  register(tool) {
    if (this.entries.has(tool.name)) throw new Error('duplicate tool ' + tool.name)
    this.entries.set(tool.name, tool)
    let live = true
    return () => { if (!live) return; live = false; if (this.entries.get(tool.name) === tool) this.entries.delete(tool.name) }
  }
  include(source) {
    this.sources.push(source)
    let live = true
    return () => { if (!live) return; live = false; const index = this.sources.indexOf(source); if (index >= 0) this.sources.splice(index, 1) }
  }
  getAll(scope) {
    const merged = new Map(this.entries)
    for (const source of this.sources) for (const tool of source.getAll(scope)) merged.set(tool.name, tool)
    return [...merged.values()]
  }
  get(name, scope) {
    for (let index = this.sources.length - 1; index >= 0; index--) {
      const tool = this.sources[index].get(name, scope)
      if (tool) return tool
    }
    return this.entries.get(name)
  }
}
`)

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === '@deepseek-ai/dsh-tools') {
      return { shortCircuit: true, url: 'data:text/javascript,export const defineTool = x => x' }
    }
    if (name === '@deepseek-ai/dsh-tools/pipeline') {
      return { shortCircuit: true, url: PIPELINE_STUB }
    }
    return next(name, context)
  },
})
test.after(() => hooks.deregister())

const {
  MemoryStore,
  ROOTS,
  LIMITS,
  DEFAULT_DESCRIPTION,
  memoryEvents,
  isMemoryEnabled,
  memoryDataDirectory,
  memoryStatePath,
} = await import('./memory-store.mjs')
const { createMemoryTools, MEMORY_TOOL_NAMES } = await import('./memory-tools.mjs')
const runtime = await import('./runtime.mjs')
const settings = await import('./index.mjs')

const GUIDANCE = readFileSync(new URL('./guidance.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n').trim()

const TOPIC_NAME = 'Interests and desires'
const DESC_V1 = 'Learning piano; weekly lesson on Wednesday.'
const DESC_V2 = 'Piano practice, music theory, and Chopin.'
const ROOT_BODY_V1 = 'ROOT_BODY_SENTINEL_ALPHA Learning piano, with a weekly lesson on Wednesday.\n\nSee [piano notes](interests/piano.md).'
const ROOT_BODY_V2 = 'ROOT_BODY_SENTINEL_GAMMA Piano and music theory.\n\nSee [piano notes](interests/piano.md).'
const CHILD_BODY_V1 = 'CHILD_BODY_SENTINEL_BETA Chopin nocturnes.\n\n钢琴练习记录。'
const CHILD_APPEND_V2 = '\n\nCHILD_BODY_SENTINEL_DELTA Practices every evening.'
const FAMILY_BODY = 'FAMILY_BODY_SENTINEL Sister calls on Sundays.'
const SCENARIO_FILES = [
  'memory-together-chat.yaml',
  'memory-together-cordis.yaml',
  'memory-together-minimal.yaml',
  'memory-together-ptc.yaml',
  'memory-together-standard.yaml',
]

// ---------------------------------------------------------------------------
// Harnesses
// ---------------------------------------------------------------------------

// Temporary DSH_HOME per test. Cleanups registered through onCleanup run in
// reverse order (runtime host, HTTP server, …) before the env is restored and
// the directory is removed.
function createHome(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'memory-together-integration-')))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const cleanups = []
  t.after(async () => {
    let failure = null
    for (const stop of cleanups.splice(0).reverse()) {
      try { await stop() } catch (error) { if (!failure) failure = error }
    }
    try {
      if (previous === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previous
    } finally {
      try { rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) } catch { /* Windows may hold a handle briefly. */ }
    }
    if (failure) throw failure
  })
  return { home, onCleanup(stop) { cleanups.push(stop) } }
}

// Execute a real memory tool exactly like the host would and decode its single
// text block. Every business result (success or error) must be JSON text.
async function invoke(tool, args) {
  const text = await tool.execute(args)
  assert.equal(typeof text, 'string', `${tool.name} must return a string`)
  assert.deepEqual(tool.output.render({}, text), [{ type: 'text', text }])
  return JSON.parse(text)
}

// Activate the real settings Host plugin and put a tiny real HTTP server in
// front of the single route it registers. Requests go over loopback with the
// real custom header, exactly like the settings page.
async function startSettings(env) {
  const registrations = []
  const warnings = []
  settings.apply({
    logger: { warn: (...args) => warnings.push(args.map(String).join(' ')) },
    effect: fn => fn(),
    webServer: { register(route) { registrations.push(route); return () => {} } },
  })
  assert.equal(registrations.length, 1, 'settings Host must register exactly one route')
  const route = registrations[0]
  assert.equal(route.path, SETTINGS_ROUTE)
  assert.equal(route.kind, 'exact')
  assert.equal(route.auth, 'required')

  const server = createServer((req, res) => {
    Promise.resolve(route.handler(req, res)).catch(() => {
      try {
        if (!res.headersSent) res.writeHead(500)
        res.end()
      } catch { /* response already finished */ }
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const origin = `http://127.0.0.1:${server.address().port}`
  env.onCleanup(async () => {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })

  async function post(body) {
    const response = await fetch(origin + SETTINGS_ROUTE, {
      method: 'POST',
      headers: { 'X-Memory-Together-Settings': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const text = await response.text()
    let json
    try { json = text ? JSON.parse(text) : undefined } catch { json = undefined }
    return { status: response.status, headers: Object.fromEntries(response.headers), text, body: json }
  }

  return { route, registrations, warnings, origin, post }
}

function makeAgent(host, { id, preset }) {
  const session = { id }
  const tools = new Map()
  const contexts = new Map()
  const scopeStops = []
  let registerCalls = 0
  let contextCalls = 0
  let setRootCalls = 0
  let rootDisposeCalls = 0
  let root = null
  let rootDispose = null
  // What the host/preset layers offer this Agent; chat's filtered root must
  // hide everything except the two web tools and the two memory tools.
  const hostTools = new Map(['web_search', 'web_fetch', 'cua_run_code', 'bash', 'read_file'].map(name => [name, { name, host: true }]))

  const toolService = {
    register(tool) {
      registerCalls += 1
      if (tools.has(tool.name)) throw new Error('duplicate tool ' + tool.name)
      tools.set(tool.name, tool)
      let live = true
      return () => { if (!live) return; live = false; if (tools.get(tool.name) === tool) tools.delete(tool.name) }
    },
    setRoot(registry) {
      setRootCalls += 1
      if (root) throw new Error('Only one root tool registry may be installed in each scope')
      registry.include({
        get: (name, scope) => hostTools.get(name) ?? tools.get(name),
        getAll: () => [...hostTools.values(), ...tools.values()],
      })
      root = registry
      let live = true
      rootDispose = () => {
        rootDisposeCalls += 1
        if (!live) return
        live = false
        root = null
        rootDispose = null
      }
      return rootDispose
    },
    get(name, scope) {
      return root ? root.get(name, scope) : tools.get(name) ?? hostTools.get(name)
    },
    getAll(scope) {
      return root ? root.getAll(scope) : [...hostTools.values(), ...tools.values()]
    },
  }

  const agentCtx = {
    tools: toolService,
    systemPrompt: {
      context(value) {
        contextCalls += 1
        if (contexts.has(value.name)) throw new Error('duplicate context ' + value.name)
        contexts.set(value.name, value)
        let live = true
        return () => { if (!live) return; live = false; if (contexts.get(value.name) === value) contexts.delete(value.name) }
      },
    },
    effect(fn) {
      const cleanup = fn()
      let live = true
      const stop = () => {
        if (!live) return
        live = false
        if (typeof cleanup === 'function') cleanup()
      }
      scopeStops.push(stop)
      return stop
    },
  }

  const agent = { id, session, ctx: agentCtx }
  host.presetByCtx.set(agentCtx, preset)
  host.presetBySession.set(session, preset)
  host.liveAgents.set(id, agent)

  return {
    agent,
    ctx: agentCtx,
    tools,
    contexts,
    scopeStops,
    names: () => [...tools.keys()].sort(),
    visibleToolNames: () => toolService.getAll().map(tool => tool.name).sort(),
    context: () => contexts.get('memory-together'),
    // What the host would render for the required dynamic context this turn.
    text: () => contexts.get('memory-together')?.text({ agent }),
    registerCalls: () => registerCalls,
    contextCalls: () => contextCalls,
    setRootCalls: () => setRootCalls,
    rootInstalled: () => root !== null,
    rootDisposeCalls: () => rootDisposeCalls,
  }
}

// Minimal faithful fake Host for runtime.apply(): live composed preset,
// recorded fallback, event bus, effect scope and live Agent lookup.
function startRuntime(env) {
  const handlers = new Map()
  const effects = []
  const warnings = []
  const presetByCtx = new WeakMap()
  const presetBySession = new WeakMap()
  const liveAgents = new Map()
  let disposed = false

  const removeHandler = (event, fn) => {
    const list = handlers.get(event)
    if (!list) return
    const index = list.indexOf(fn)
    if (index >= 0) list.splice(index, 1)
    if (list.length === 0) handlers.delete(event)
  }

  const ctx = {
    logger: { warn: (...args) => warnings.push(args.map(value => value instanceof Error ? value.message : String(value)).join(' ')) },
    tools: {},
    systemPrompt: {},
    agents: { get: id => liveAgents.get(id) },
    agentPresets: {
      composedPreset: agentCtx => presetByCtx.get(agentCtx),
      presetForSession: session => presetBySession.get(session) ?? null,
    },
    on(event, fn) {
      handlers.set(event, [...(handlers.get(event) ?? []), fn])
      return () => removeHandler(event, fn)
    },
    effect(fn) {
      const cleanup = fn()
      let live = true
      const stop = () => {
        if (!live) return
        live = false
        if (typeof cleanup === 'function') cleanup()
      }
      effects.push(stop)
      return stop
    },
  }

  const host = { ctx, warnings, handlers, presetByCtx, presetBySession, liveAgents }
  host.makeAgent = options => makeAgent(host, options)
  host.emitCreated = async (agent, extra = {}) => {
    for (const fn of [...(handlers.get('agent/created') ?? [])]) {
      await fn({ agent, source: 'startup', signal: new AbortController().signal, ...extra })
    }
  }
  host.emitStatus = (agent, status = 'running') => {
    for (const fn of [...(handlers.get('agent/status') ?? [])]) fn({ agent, status })
  }
  host.disposeHost = () => {
    if (disposed) return
    disposed = true
    for (const stop of effects.splice(0).reverse()) stop()
    handlers.clear()
  }

  runtime.apply(ctx)
  env.onCleanup(host.disposeHost)
  return host
}

// ---------------------------------------------------------------------------
// 1. Real store + real tools + real settings HTTP handler
// ---------------------------------------------------------------------------

test('real tools + store + settings HTTP: a batch replace/create/setMeta updates the index and both read surfaces see the same new memory', async t => {
  const env = createHome(t)
  const store = new MemoryStore()
  assert.equal(store.dataDir, join(env.home, 'memory-together'))
  assert.equal(store.root, join(env.home, 'memory-together', 'memory'))
  assert.equal(memoryDataDirectory(), store.dataDir)
  assert.equal(memoryStatePath(), join(env.home, 'memory-together', 'state.json'))
  assert.ok(store.root.startsWith(env.home), 'memory must live under the temporary DSH_HOME, never the real user directory')
  store.ensure()
  const http = await startSettings(env)

  const [recall, write] = createMemoryTools(store)
  assert.deepEqual([recall.name, write.name], [...MEMORY_TOOL_NAMES])
  assert.equal(http.warnings.length, 0)

  const empty = await http.post({ action: 'space' })
  assert.equal(empty.status, 200)
  assert.equal(empty.headers['cache-control'], 'no-store')
  assert.equal(empty.headers['content-type'], 'application/json')
  assert.equal(empty.body.enabled, true)
  assert.equal(empty.body.archiveCount, 0)
  assert.equal(empty.body.memory.roots.length, 9)
  assert.ok(empty.body.memory.roots.every(root => root.description === DEFAULT_DESCRIPTION))

  // One memory_write batch: rewrite the root, create a linked child, then
  // change only the description through setMeta.
  const written = await invoke(write, {
    operations: [
      { action: 'replace', path: 'interests.md', content: ROOT_BODY_V1, name: TOPIC_NAME },
      { action: 'create', path: 'interests/piano.md', content: CHILD_BODY_V1 },
      { action: 'setMeta', path: 'interests.md', description: DESC_V1 },
    ],
  })
  assert.deepEqual(written, { ok: true, changed: ['interests.md', 'interests/piano.md'], indexUpdated: true })

  // Strict front matter is written only by the store; the body stays clean.
  const rawRoot = readFileSync(join(store.root, 'interests.md'), 'utf8')
  assert.equal(rawRoot, `---\nname: "${TOPIC_NAME}"\ndescription: "${DESC_V1}"\n---\n\n${ROOT_BODY_V1}`)
  assert.equal(readFileSync(join(store.root, 'interests', 'piano.md'), 'utf8'), CHILD_BODY_V1)
  const indexOnDisk = readFileSync(join(store.root, 'MEMORY.md'), 'utf8')
  assert.equal(indexOnDisk, store.readIndex())

  const snapshot = () => ({
    index: readFileSync(join(store.root, 'MEMORY.md'), 'utf8'),
    root: readFileSync(join(store.root, 'interests.md'), 'utf8'),
    child: readFileSync(join(store.root, 'interests', 'piano.md'), 'utf8'),
    values: readFileSync(join(store.root, 'values.md'), 'utf8'),
    stateFileExists: existsSync(join(env.home, 'memory-together', 'state.json')),
  })
  const beforeReads = snapshot()

  // memory_recall(): the generated index, never bodies or child paths.
  const index = await invoke(recall)
  assert.equal(index.ok, true)
  assert.equal(index.path, 'MEMORY.md')
  assert.equal(index.content, indexOnDisk)
  const indexLines = index.content.replace(/\n$/, '').split('\n')
  assert.equal(indexLines.length, 9)
  assert.ok(indexLines.every(line => /^- \[[^\]\n]+\]\([a-z]+\.md\) — /.test(line)), 'each index line carries only path, title and description')
  assert.ok(indexLines.includes(`- [${TOPIC_NAME}](interests.md) — ${DESC_V1}`))
  for (const bodyMarker of ['ROOT_BODY_SENTINEL_ALPHA', 'CHILD_BODY_SENTINEL_BETA', 'Chopin nocturnes', '钢琴练习记录', 'piano notes', 'interests/piano.md']) {
    assert.equal(index.content.includes(bodyMarker), false, `index must not contain body text: ${bodyMarker}`)
  }
  assert.equal((index.content.match(/No entries yet\./g) || []).length, 8)

  // memory_recall({path}) for a root and a child.
  const byPath = await invoke(recall, { path: 'interests.md' })
  assert.equal(byPath.ok, true)
  assert.equal(byPath.path, 'interests.md')
  assert.equal(byPath.content, ROOT_BODY_V1)
  assert.equal(byPath.name, TOPIC_NAME)
  assert.equal(byPath.description, DESC_V1)
  assert.equal(typeof byPath.version, 'string')
  assert.equal(byPath.content.includes('name:'), false, 'front matter is never returned as body content')
  assert.equal('nextCursor' in byPath, false)

  const child = await invoke(recall, { path: 'interests/piano.md' })
  assert.equal(child.ok, true)
  assert.equal(child.path, 'interests/piano.md')
  assert.equal(child.content, CHILD_BODY_V1)
  assert.equal(child.name, undefined)
  assert.equal(child.description, undefined)
  assert.equal(typeof child.version, 'string')

  // memory_recall({query}) searches active memory locally.
  const searchChopin = await invoke(recall, { query: 'Chopin' })
  assert.equal(searchChopin.ok, true)
  assert.equal(searchChopin.query, 'Chopin')
  assert.deepEqual(searchChopin.results.map(item => item.path), ['interests/piano.md'])
  assert.match(searchChopin.results[0].snippet, /Chopin nocturnes/)
  assert.equal('nextCursor' in searchChopin, false)

  // The generated index and archived/generated paths stay unreadable.
  const readOnlyIndex = await invoke(recall, { path: 'MEMORY.md' })
  assert.equal(readOnlyIndex.ok, false)
  assert.equal(readOnlyIndex.error, 'invalid_path')

  // Settings HTTP reads the exact state the tools produced.
  const space = await http.post({ action: 'space' })
  assert.equal(space.status, 200)
  assert.equal(space.headers['cache-control'], 'no-store')
  assert.equal(space.body.enabled, true)
  assert.equal(space.body.archiveCount, 0)
  assert.deepEqual(space.body.memory.roots.map(root => root.path), ROOTS.map(root => root.path))
  assert.deepEqual(space.body.memory.roots.find(root => root.path === 'interests.md'), { path: 'interests.md', name: TOPIC_NAME, description: DESC_V1 })
  assert.equal(space.body.memory.index, index.content)
  assert.equal(space.body.memory.totalChars, [...ROOT_BODY_V1].length + [...CHILD_BODY_V1].length)
  assert.deepEqual(space.body.memory.limits, { ...LIMITS })
  assert.equal(space.body.memory.index.includes('ROOT_BODY_SENTINEL_ALPHA'), false)

  const fileRoot = await http.post({ action: 'file-read', path: 'interests.md' })
  assert.equal(fileRoot.status, 200)
  assert.equal(fileRoot.body.file.ok, true)
  assert.equal(fileRoot.body.file.content, ROOT_BODY_V1)
  assert.equal(fileRoot.body.file.name, TOPIC_NAME)
  assert.equal(fileRoot.body.file.description, DESC_V1)
  assert.equal(fileRoot.body.file.version, byPath.version)

  const fileChild = await http.post({ action: 'file-read', path: 'interests/piano.md' })
  assert.equal(fileChild.status, 200)
  assert.equal(fileChild.body.file.content, CHILD_BODY_V1)

  const httpSearch = await http.post({ action: 'search', query: 'Chopin' })
  assert.equal(httpSearch.status, 200)
  assert.deepEqual(httpSearch.body, searchChopin)

  const missing = await http.post({ action: 'file-read', path: 'interests/missing.md' })
  assert.equal(missing.status, 404)
  assert.deepEqual(missing.body, { error: 'not_found' })
  assert.equal(missing.text.includes('missing'), false)

  // recall, search, file-read and space never change a byte or the switch.
  assert.deepEqual(snapshot(), beforeReads, 'recall, search, file-read and space must be read-only')
  assert.equal(isMemoryEnabled(), true)
  assert.equal(http.warnings.length, 0)
})

// ---------------------------------------------------------------------------
// 2. Runtime context + injected tools + settings HTTP + memoryEvents switch
// ---------------------------------------------------------------------------

test('runtime context, injected tools and settings HTTP share one memory: new descriptions reach the next context, old ones and bodies never do; HTTP off/on releases and restores injection', async t => {
  const env = createHome(t)
  const store = new MemoryStore()
  store.ensure()
  const http = await startSettings(env)

  const listenerBaseline = memoryEvents.listenerCount('change')
  const changes = []
  const onChange = value => { changes.push(value) }
  memoryEvents.on('change', onChange)
  env.onCleanup(() => memoryEvents.off('change', onChange))

  const host = startRuntime(env)
  assert.equal(memoryEvents.listenerCount('change'), listenerBaseline + 2, 'the runtime and this observer subscribe to the same memoryEvents instance')

  const standard = host.makeAgent({ id: 's-standard', preset: 'standard' })
  const minimal = host.makeAgent({ id: 's-minimal', preset: 'minimal' })
  const chat = host.makeAgent({ id: 's-chat', preset: 'chat' })
  await host.emitCreated(standard.agent)
  await host.emitCreated(minimal.agent)
  await host.emitCreated(chat.agent)
  host.emitStatus(chat.agent, 'running')

  for (const agent of [standard, minimal, chat]) {
    assert.deepEqual(agent.names(), ['memory_recall', 'memory_write'])
    assert.equal(agent.contexts.size, 1)
  }
  assert.equal(standard.registerCalls(), 2)
  assert.equal(minimal.registerCalls(), 2)
  assert.equal(chat.setRootCalls(), 1)
  assert.equal(chat.rootInstalled(), true)
  assert.deepEqual(chat.visibleToolNames(), ['memory_recall', 'memory_write', 'web_fetch', 'web_search'])

  const descriptor = standard.context()
  assert.equal(descriptor.name, 'memory-together')
  assert.equal(descriptor.order, 500)
  assert.equal(descriptor.required, true)
  assert.equal(descriptor.interpolate, false)
  assert.equal(typeof descriptor.text, 'function')
  assert.equal(standard.text(), `${GUIDANCE}\n\n${store.readIndex().trim()}`)
  assert.equal(host.warnings.length, 0)

  // Drive the memory through the tools the runtime actually registered.
  const recall = standard.tools.get('memory_recall')
  const write = standard.tools.get('memory_write')
  assert.equal(typeof recall?.execute, 'function')
  assert.equal(typeof write?.execute, 'function')

  const v1 = await invoke(write, {
    operations: [
      { action: 'replace', path: 'interests.md', content: ROOT_BODY_V1, name: TOPIC_NAME },
      { action: 'create', path: 'interests/piano.md', content: CHILD_BODY_V1 },
      { action: 'setMeta', path: 'interests.md', description: DESC_V1 },
    ],
  })
  assert.equal(v1.ok, true, JSON.stringify(v1))

  // The same dynamic context re-renders from the store: guidance + fresh index.
  const textV1 = standard.text()
  assert.equal(textV1, `${GUIDANCE}\n\n${store.readIndex().trim()}`)
  assert.equal(textV1, `${GUIDANCE}\n\n${readFileSync(join(store.root, 'MEMORY.md'), 'utf8').trim()}`)
  assert.ok(textV1.includes(DESC_V1))
  for (const marker of ['ROOT_BODY_SENTINEL_ALPHA', 'CHILD_BODY_SENTINEL_BETA', 'Chopin nocturnes', '钢琴练习记录', 'piano notes', 'interests/piano.md']) {
    assert.equal(textV1.includes(marker), false, `runtime context must not carry body or child text: ${marker}`)
  }

  // Second batch: rewrite the body + description, append to the child.
  const v2 = await invoke(write, {
    operations: [
      { action: 'replace', path: 'interests.md', content: ROOT_BODY_V2, name: TOPIC_NAME, description: DESC_V2 },
      { action: 'append', path: 'interests/piano.md', text: CHILD_APPEND_V2 },
    ],
  })
  assert.equal(v2.ok, true, JSON.stringify(v2))
  assert.deepEqual(v2.changed, ['interests.md', 'interests/piano.md'])

  const textV2 = standard.text()
  assert.equal(textV2, `${GUIDANCE}\n\n${store.readIndex().trim()}`)
  assert.ok(textV2.includes(DESC_V2), 'the new description must be in the next context')
  assert.equal(textV2.includes(DESC_V1), false, 'the previous description must be gone from the injected context')
  for (const marker of ['ROOT_BODY_SENTINEL_ALPHA', 'ROOT_BODY_SENTINEL_GAMMA', 'CHILD_BODY_SENTINEL_BETA', 'CHILD_BODY_SENTINEL_DELTA', 'Chopin nocturnes', '钢琴练习记录', 'practices every evening']) {
    assert.equal(textV2.toLowerCase().includes(marker.toLowerCase()), false, `runtime context must not carry body text: ${marker}`)
  }
  // Dynamic re-render, not re-registration: one context + two tools since attach.
  assert.equal(standard.contextCalls(), 1)
  assert.equal(standard.registerCalls(), 2)
  assert.equal(standard.context(), descriptor)
  assert.equal(chat.text(), textV2)
  assert.equal(minimal.text(), textV2)

  const indexV2 = await invoke(recall)
  assert.equal(indexV2.content, store.readIndex())
  assert.ok(indexV2.content.includes(DESC_V2))
  assert.equal(indexV2.content.includes(DESC_V1), false)
  assert.equal(indexV2.content.includes('ROOT_BODY_SENTINEL_GAMMA'), false)
  assert.equal(indexV2.content.includes('CHILD_BODY_SENTINEL_DELTA'), false)

  const rootV2 = await invoke(recall, { path: 'interests.md' })
  assert.equal(rootV2.content, ROOT_BODY_V2)
  assert.equal(rootV2.description, DESC_V2)
  const childV2 = await invoke(recall, { path: 'interests/piano.md' })
  assert.equal(childV2.content, CHILD_BODY_V1 + CHILD_APPEND_V2)
  const search = await invoke(recall, { query: 'chopin' })
  assert.deepEqual(search.results.map(item => item.path).sort(), ['interests.md', 'interests/piano.md'])

  const space = await http.post({ action: 'space' })
  assert.equal(space.status, 200)
  assert.equal(space.body.enabled, true)
  assert.equal(space.body.memory.index, indexV2.content)
  assert.deepEqual(space.body.memory.roots.find(root => root.path === 'interests.md'), { path: 'interests.md', name: TOPIC_NAME, description: DESC_V2 })
  const fileRead = await http.post({ action: 'file-read', path: 'interests.md' })
  assert.equal(fileRead.status, 200)
  assert.equal(fileRead.body.file.content, ROOT_BODY_V2)
  assert.equal(fileRead.body.file.description, DESC_V2)
  const httpSearch = await http.post({ action: 'search', query: 'chopin' })
  assert.equal(httpSearch.status, 200)
  assert.deepEqual(httpSearch.body, search)

  // --- switch off through the real HTTP handler ---------------------------
  const firstRecall = recall
  const off = await http.post({ action: 'off' })
  assert.equal(off.status, 200)
  assert.deepEqual(off.body, { enabled: false })
  assert.equal(isMemoryEnabled(), false)
  assert.deepEqual(JSON.parse(readFileSync(join(env.home, 'memory-together', 'state.json'), 'utf8')), { enabled: false })
  assert.deepEqual(changes, [false], 'the HTTP handler and the runtime must share the same memoryEvents instance')

  for (const agent of [standard, minimal, chat]) {
    assert.equal(agent.tools.size, 0, 'memory tools must be released when off')
    assert.equal(agent.contexts.size, 0, 'the required context must be released when off')
    assert.equal(agent.text(), undefined)
  }
  assert.equal(chat.rootInstalled(), true, 'the chat root lives for the Agent scope, not for the memory switch')
  assert.equal(chat.setRootCalls(), 1)
  assert.equal(chat.rootDisposeCalls(), 0)
  assert.deepEqual(chat.visibleToolNames(), ['web_fetch', 'web_search'])
  assert.equal(standard.registerCalls(), 2, 'turning memory off only releases registrations; it adds none')

  // Settings stay fully usable while the model-side switch is off.
  const offSpace = await http.post({ action: 'space' })
  assert.equal(offSpace.status, 200)
  assert.equal(offSpace.body.enabled, false)
  assert.equal(offSpace.body.memory.roots.find(root => root.path === 'interests.md').description, DESC_V2)
  const offFile = await http.post({ action: 'file-read', path: 'interests.md' })
  assert.equal(offFile.status, 200)
  assert.equal(offFile.body.file.content, ROOT_BODY_V2)
  const offSearch = await http.post({ action: 'search', query: 'chopin' })
  assert.equal(offSearch.status, 200)
  assert.deepEqual(offSearch.body, search)

  // New Agents created while off receive nothing; chat does not even get a root.
  const lateStandard = host.makeAgent({ id: 's-late-standard', preset: 'standard' })
  await host.emitCreated(lateStandard.agent)
  assert.equal(lateStandard.tools.size, 0)
  assert.equal(lateStandard.contexts.size, 0)
  assert.equal(lateStandard.registerCalls(), 0)
  const lateChat = host.makeAgent({ id: 's-late-chat', preset: 'chat' })
  await host.emitCreated(lateChat.agent)
  host.emitStatus(lateChat.agent, 'running')
  assert.equal(lateChat.tools.size, 0)
  assert.equal(lateChat.contexts.size, 0)
  assert.equal(lateChat.setRootCalls(), 0)
  assert.equal(lateChat.rootInstalled(), false)

  // --- switch on through the real HTTP handler ----------------------------
  const on = await http.post({ action: 'on' })
  assert.equal(on.status, 200)
  assert.deepEqual(on.body, { enabled: true })
  assert.equal(isMemoryEnabled(), true)
  assert.deepEqual(JSON.parse(readFileSync(join(env.home, 'memory-together', 'state.json'), 'utf8')), { enabled: true })
  assert.deepEqual(changes, [false, true])

  for (const agent of [standard, minimal, chat, lateStandard]) {
    assert.deepEqual(agent.names(), ['memory_recall', 'memory_write'])
    assert.equal(agent.contexts.size, 1)
    assert.equal(agent.text(), `${GUIDANCE}\n\n${store.readIndex().trim()}`)
    assert.ok(agent.text().includes(DESC_V2))
    assert.equal(agent.text().includes(DESC_V1), false)
    assert.equal(agent.text().includes('ROOT_BODY_SENTINEL_GAMMA'), false)
  }
  assert.equal(standard.registerCalls(), 4)
  assert.equal(minimal.registerCalls(), 4)
  assert.equal(chat.registerCalls(), 4)
  assert.equal(lateStandard.registerCalls(), 2)
  assert.notEqual(standard.tools.get('memory_recall'), firstRecall, 'restored tools are fresh definitions')
  assert.equal(chat.setRootCalls(), 1, 'the chat root survives off/on and is never installed twice')
  assert.equal(chat.rootDisposeCalls(), 0)
  assert.deepEqual(chat.visibleToolNames(), ['memory_recall', 'memory_write', 'web_fetch', 'web_search'])
  assert.equal(lateChat.tools.size, 0, 'a chat Agent that first ran while off waits for its next running event')
  host.emitStatus(lateChat.agent, 'running')
  assert.equal(lateChat.setRootCalls(), 1)
  assert.equal(lateChat.rootInstalled(), true)
  assert.deepEqual(lateChat.names(), ['memory_recall', 'memory_write'])
  assert.equal(lateChat.contexts.size, 1)
  assert.ok(lateChat.text().includes(DESC_V2))

  // Restored injected tools still drive the same store and settings view.
  const afterOn = await invoke(standard.tools.get('memory_recall'), { path: 'interests.md' })
  assert.equal(afterOn.content, ROOT_BODY_V2)
  assert.equal(afterOn.description, DESC_V2)
  const onSpace = await http.post({ action: 'space' })
  assert.equal(onSpace.status, 200)
  assert.equal(onSpace.body.enabled, true)
  assert.equal(onSpace.body.memory.index, indexV2.content)

  host.disposeHost()
  assert.equal(memoryEvents.listenerCount('change'), listenerBaseline + 1, 'plugin disposal unsubscribes its memoryEvents listener')
  memoryEvents.off('change', onChange)
  assert.equal(memoryEvents.listenerCount('change'), listenerBaseline)
  assert.equal(host.warnings.length, 0)
  assert.equal(http.warnings.length, 0)
})

// ---------------------------------------------------------------------------
// 3. Atomic failure across every layer
// ---------------------------------------------------------------------------

test('a failing memory_write batch leaves no partial change visible in the store, the settings HTTP API or the runtime context', async t => {
  const env = createHome(t)
  const store = new MemoryStore()
  store.ensure()
  const http = await startSettings(env)
  const host = startRuntime(env)

  const agent = host.makeAgent({ id: 's-atomic', preset: 'standard' })
  await host.emitCreated(agent.agent)
  const recall = agent.tools.get('memory_recall')
  const write = agent.tools.get('memory_write')

  const seeded = await invoke(write, {
    operations: [
      { action: 'replace', path: 'interests.md', content: ROOT_BODY_V1, name: TOPIC_NAME, description: DESC_V1 },
      { action: 'create', path: 'interests/piano.md', content: CHILD_BODY_V1 },
    ],
  })
  assert.equal(seeded.ok, true, JSON.stringify(seeded))

  const rawSnapshot = () => ({
    'MEMORY.md': readFileSync(join(store.root, 'MEMORY.md'), 'utf8'),
    'interests.md': readFileSync(join(store.root, 'interests.md'), 'utf8'),
    'interests/piano.md': readFileSync(join(store.root, 'interests', 'piano.md'), 'utf8'),
    'history.md': readFileSync(join(store.root, 'history.md'), 'utf8'),
    'values.md': readFileSync(join(store.root, 'values.md'), 'utf8'),
    interestsDir: readdirSync(join(store.root, 'interests')).sort(),
  })
  const observe = async () => ({
    index: store.readIndex(),
    root: store.readActive('interests.md'),
    history: store.readActive('history.md'),
    search: store.recall({ query: 'chopin' }),
    context: agent.text(),
    space: (await http.post({ action: 'space' })).body,
    file: (await http.post({ action: 'file-read', path: 'interests.md' })).body,
    searchHttp: (await http.post({ action: 'search', query: 'chopin' })).body,
  })

  const before = await observe()
  assert.equal(before.root.content, ROOT_BODY_V1)
  assert.equal(before.root.description, DESC_V1)
  assert.deepEqual(before.search.results.map(item => item.path), ['interests/piano.md'])
  assert.ok(before.context.includes(DESC_V1))
  const rawBefore = rawSnapshot()

  // Batch 1: a valid root rewrite and child create followed by a patch that cannot match.
  const failedPatch = await invoke(write, {
    operations: [
      { action: 'replace', path: 'interests.md', content: 'SHOULD_NOT_APPEAR_BODY', name: 'SHOULD_NOT_APPEAR_NAME', description: 'SHOULD_NOT_APPEAR_DESC' },
      { action: 'create', path: 'interests/should-not-exist.md', content: 'SHOULD_NOT_APPEAR_CHILD' },
      { action: 'patch', path: 'history.md', oldText: 'TEXT_THAT_DOES_NOT_EXIST_ANYWHERE', newText: 'x' },
    ],
  })
  assert.equal(failedPatch.ok, false)
  assert.equal(failedPatch.error, 'text_not_found')
  assert.equal(typeof failedPatch.message, 'string')
  assert.ok(failedPatch.message.length > 0)
  assert.deepEqual(await observe(), before, 'a failed patch must leave the old version visible in every layer')
  assert.deepEqual(rawSnapshot(), rawBefore, 'a failed patch must not touch any file on disk')
  assert.equal(existsSync(join(store.root, 'interests', 'should-not-exist.md')), false)
  const missingAfterPatch = await http.post({ action: 'file-read', path: 'interests/should-not-exist.md' })
  assert.equal(missingAfterPatch.status, 404)
  assert.deepEqual(missingAfterPatch.body, { error: 'not_found' })

  // Batch 2: a valid metadata change followed by a path that escapes the memory root.
  const failedEscape = await invoke(write, {
    operations: [
      { action: 'setMeta', path: 'interests.md', description: 'SHOULD_NOT_APPEAR_DESC_2' },
      { action: 'create', path: '../escape.md', content: 'SHOULD_NOT_APPEAR_ESCAPE' },
    ],
  })
  assert.equal(failedEscape.ok, false)
  assert.equal(failedEscape.error, 'invalid_path')
  assert.deepEqual(await observe(), before, 'an out-of-root path must roll back the earlier setMeta too')
  assert.deepEqual(rawSnapshot(), rawBefore)
  assert.equal(existsSync(join(store.root, '..', 'escape.md')), false)
  assert.equal(existsSync(join(env.home, 'escape.md')), false)
  assert.equal(readdirSync(join(env.home, 'memory-together')).includes('escape.md'), false)

  // Batch 3: a valid child create followed by setMeta without name or description.
  const failedMeta = await invoke(write, {
    operations: [
      { action: 'create', path: 'interests/should-not-exist-2.md', content: 'SHOULD_NOT_APPEAR_CHILD_2' },
      { action: 'setMeta', path: 'interests.md' },
    ],
  })
  assert.equal(failedMeta.ok, false)
  assert.equal(failedMeta.error, 'invalid_request')
  assert.deepEqual(await observe(), before)
  assert.deepEqual(rawSnapshot(), rawBefore)

  // No failure leaked its intermediate state into any read surface.
  for (const surface of [before.searchHttp, before.space, before.file, before.search]) {
    assert.equal(JSON.stringify(surface).includes('SHOULD_NOT_APPEAR'), false)
  }
  assert.equal(before.context.includes('SHOULD_NOT_APPEAR'), false)
  const httpBadSearch = await http.post({ action: 'search', query: 'SHOULD_NOT_APPEAR' })
  assert.equal(httpBadSearch.status, 200)
  assert.deepEqual(httpBadSearch.body.results, [])
  assert.deepEqual((await invoke(recall, { query: 'SHOULD_NOT_APPEAR' })).results, [])

  // The store is not wedged: a later valid batch still commits through every layer.
  const recovered = await invoke(write, { operations: [{ action: 'setMeta', path: 'values.md', description: 'VALUES_AFTER_RECOVERY' }] })
  assert.deepEqual(recovered, { ok: true, changed: ['values.md'], indexUpdated: true })
  const afterRecovery = await observe()
  assert.ok(afterRecovery.context.includes('VALUES_AFTER_RECOVERY'))
  assert.ok(afterRecovery.index.includes('VALUES_AFTER_RECOVERY'))
  assert.equal(afterRecovery.space.memory.roots.find(root => root.path === 'values.md').description, 'VALUES_AFTER_RECOVERY')
  assert.equal(afterRecovery.file.file.ok, true)
  assert.equal(afterRecovery.file.file.content, ROOT_BODY_V1)
  assert.equal(afterRecovery.root.description, DESC_V1)
  assert.equal(afterRecovery.context.includes('SHOULD_NOT_APPEAR'), false)
  assert.equal(host.warnings.length, 0)
  assert.equal(http.warnings.length, 0)
})

// ---------------------------------------------------------------------------
// 4. Settings HTTP clear → empty topics everywhere; clear while off
// ---------------------------------------------------------------------------

test('settings HTTP clear resets store, tools, archive and runtime context to nine empty topics, and clear while off keeps the switch off', async t => {
  const env = createHome(t)
  const store = new MemoryStore()
  store.ensure()
  const http = await startSettings(env)
  const host = startRuntime(env)

  const agent = host.makeAgent({ id: 's-clear', preset: 'standard' })
  await host.emitCreated(agent.agent)
  const recall = agent.tools.get('memory_recall')
  const write = agent.tools.get('memory_write')

  const seeded = await invoke(write, {
    operations: [
      { action: 'replace', path: 'interests.md', content: ROOT_BODY_V2, name: TOPIC_NAME, description: DESC_V2 },
      { action: 'create', path: 'interests/piano.md', content: CHILD_BODY_V1 },
      { action: 'create', path: 'relations/family.md', content: FAMILY_BODY },
    ],
  })
  assert.equal(seeded.ok, true, JSON.stringify(seeded))

  // Delete through the tool: the child moves to .archive, settings lists it,
  // and tool recall/search no longer see it.
  const archived = await invoke(write, { operations: [{ action: 'delete', path: 'relations/family.md' }] })
  assert.equal(archived.ok, true, JSON.stringify(archived))
  let space = await http.post({ action: 'space' })
  assert.equal(space.status, 200)
  assert.equal(space.body.archiveCount, 1)
  const listed = await http.post({ action: 'archive-list' })
  assert.equal(listed.status, 200)
  assert.equal(listed.body.items.length, 1)
  const item = listed.body.items[0]
  assert.equal(item.path, '.archive/relations/family.md')
  assert.equal(item.originalPath, 'relations/family.md')
  assert.equal(item.kind, 'file')
  assert.equal(typeof item.size, 'number')
  assert.deepEqual((await invoke(recall, { query: 'FAMILY_BODY_SENTINEL' })).results, [])
  assert.deepEqual((await http.post({ action: 'search', query: 'FAMILY_BODY_SENTINEL' })).body.results, [])
  assert.equal(existsSync(join(store.root, '.archive', 'relations', 'family.md')), true)
  assert.equal(agent.text().includes('FAMILY_BODY_SENTINEL'), false)

  // Restore via HTTP: the real store brings the file back and the tool finds it again.
  const restored = await http.post({ action: 'archive-restore', path: item.path })
  assert.equal(restored.status, 200)
  assert.equal(restored.body.ok, true)
  assert.equal(restored.body.path, 'relations/family.md')
  const found = await invoke(recall, { query: 'FAMILY_BODY_SENTINEL' })
  assert.deepEqual(found.results.map(entry => entry.path), ['relations/family.md'])
  assert.deepEqual((await http.post({ action: 'archive-list' })).body, { items: [] })
  assert.equal((await http.post({ action: 'space' })).body.archiveCount, 0)

  // Archive it again so clear has both active and archived content to wipe.
  assert.equal((await invoke(write, { operations: [{ action: 'delete', path: 'relations/family.md' }] })).ok, true)
  assert.equal((await http.post({ action: 'space' })).body.archiveCount, 1)
  const beforeClearText = agent.text()
  assert.ok(beforeClearText.includes(DESC_V2))
  assert.equal(beforeClearText.includes('ROOT_BODY_SENTINEL_GAMMA'), false)

  // --- clear through the real HTTP handler --------------------------------
  const cleared = await http.post({ action: 'clear' })
  assert.equal(cleared.status, 200)
  assert.deepEqual(cleared.body, { ok: true })

  space = await http.post({ action: 'space' })
  assert.equal(space.status, 200)
  assert.equal(space.body.enabled, true)
  assert.equal(space.body.archiveCount, 0)
  assert.deepEqual(space.body.memory.roots, ROOTS.map(({ path, name, description }) => ({ path, name, description })))
  assert.equal(space.body.memory.totalChars, 0)
  assert.deepEqual(space.body.memory.limits, { ...LIMITS })
  assert.equal(space.body.memory.index, store.readIndex())
  const clearLines = space.body.memory.index.replace(/\n$/, '').split('\n')
  assert.equal(clearLines.length, 9)
  for (const definition of ROOTS) assert.ok(clearLines.includes(`- [${definition.name}](${definition.path}) — ${DEFAULT_DESCRIPTION}`))
  for (const stale of [DESC_V2, 'ROOT_BODY_SENTINEL_GAMMA', 'CHILD_BODY_SENTINEL_BETA', 'FAMILY_BODY_SENTINEL', 'piano notes']) {
    assert.equal(space.body.memory.index.includes(stale), false, `cleared index must not keep ${stale}`)
  }
  assert.deepEqual((await http.post({ action: 'archive-list' })).body, { items: [] })
  assert.equal(existsSync(join(store.root, '.archive', 'relations', 'family.md')), false)
  const archiveLeaves = readdirSync(join(store.root, '.archive'), { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && !entry.name.startsWith('.'))
  assert.deepEqual(archiveLeaves, [])

  // HTTP, the store and the still-injected tools all show empty templates.
  const emptyFile = await http.post({ action: 'file-read', path: 'interests.md' })
  assert.equal(emptyFile.status, 200)
  assert.equal(emptyFile.body.file.content, '')
  assert.equal(emptyFile.body.file.name, TOPIC_NAME)
  assert.equal(emptyFile.body.file.description, DEFAULT_DESCRIPTION)
  const missingChild = await http.post({ action: 'file-read', path: 'interests/piano.md' })
  assert.equal(missingChild.status, 404)
  assert.deepEqual(missingChild.body, { error: 'not_found' })
  for (const query of ['piano', 'chopin', 'FAMILY_BODY_SENTINEL', 'ROOT_BODY_SENTINEL_GAMMA']) {
    assert.deepEqual((await http.post({ action: 'search', query })).body.results, [], `settings search still finds ${query}`)
    assert.deepEqual((await invoke(recall, { query })).results, [], `memory_recall still finds ${query}`)
  }
  const emptyRecall = await invoke(recall)
  assert.equal(emptyRecall.content, space.body.memory.index)
  const emptyRoot = await invoke(recall, { path: 'interests.md' })
  assert.equal(emptyRoot.ok, true)
  assert.equal(emptyRoot.content, '')
  assert.equal(emptyRoot.description, DEFAULT_DESCRIPTION)
  assert.equal((await store.readActive('interests/piano.md')).error, 'not_found')
  assert.equal(agent.contextCalls(), 1, 'clear does not re-register the dynamic context')
  assert.equal(agent.registerCalls(), 2)
  assert.equal(agent.text(), `${GUIDANCE}\n\n${space.body.memory.index.trim()}`)
  assert.ok(agent.text().includes('No entries yet.'))
  assert.equal(agent.text().includes(DESC_V2), false)

  // --- clear while switched off keeps the switch off ----------------------
  const wroteAfterClear = await invoke(write, { operations: [{ action: 'setMeta', path: 'values.md', description: 'AFTER_CLEAR_DESC' }] })
  assert.equal(wroteAfterClear.ok, true)
  assert.ok(agent.text().includes('AFTER_CLEAR_DESC'))

  const off = await http.post({ action: 'off' })
  assert.equal(off.status, 200)
  assert.deepEqual(off.body, { enabled: false })
  assert.equal(agent.tools.size, 0)
  assert.equal(agent.contexts.size, 0)

  const clearedOff = await http.post({ action: 'clear' })
  assert.equal(clearedOff.status, 200)
  assert.deepEqual(clearedOff.body, { ok: true })
  const offSpace = await http.post({ action: 'space' })
  assert.equal(offSpace.status, 200)
  assert.equal(offSpace.body.enabled, false)
  assert.equal(offSpace.body.archiveCount, 0)
  assert.equal(offSpace.body.memory.totalChars, 0)
  assert.equal(offSpace.body.memory.roots.find(root => root.path === 'values.md').description, DEFAULT_DESCRIPTION)
  assert.equal(offSpace.body.memory.index.includes('AFTER_CLEAR_DESC'), false)
  assert.deepEqual(JSON.parse(readFileSync(join(env.home, 'memory-together', 'state.json'), 'utf8')), { enabled: false })
  assert.equal(isMemoryEnabled(), false)
  assert.equal(agent.tools.size, 0)
  assert.equal(agent.contexts.size, 0)

  const on = await http.post({ action: 'on' })
  assert.equal(on.status, 200)
  assert.deepEqual(on.body, { enabled: true })
  assert.equal(isMemoryEnabled(), true)
  assert.equal(agent.tools.size, 2)
  assert.equal(agent.contexts.size, 1)
  assert.equal(agent.text(), `${GUIDANCE}\n\n${offSpace.body.memory.index.trim()}`)
  assert.equal(agent.text().includes('AFTER_CLEAR_DESC'), false)
  assert.equal(agent.registerCalls(), 4)
  const finalSpace = await http.post({ action: 'space' })
  assert.equal(finalSpace.status, 200)
  assert.equal(finalSpace.body.enabled, true)
  assert.equal(finalSpace.body.memory.index, store.readIndex())
  assert.equal(host.warnings.length, 0)
  assert.equal(http.warnings.length, 0)
})

// ---------------------------------------------------------------------------
// 5. Bundle wiring + L3 scenario fixtures (static; no real DSH is launched)
// ---------------------------------------------------------------------------

test('bundle wiring and L3 scenario fixtures stay aligned with the new contract (static checks, no real DSH launched)', () => {
  const rootUrl = new URL('./', import.meta.url)
  const pkg = JSON.parse(readFileSync(new URL('package.json', rootUrl), 'utf8'))
  assert.equal(pkg.name, 'dsh-memory-together')
  assert.equal(pkg.version, '0.1.0')
  assert.equal(pkg.type, 'module')
  assert.deepEqual(pkg.exports, {
    '.': './index.mjs',
    './runtime': './runtime.mjs',
    './client': './client.js',
    './package.json': './package.json',
  })
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.deepEqual(pkg.dsh.client, {
    platform: 'web',
    immediately: true,
    inject: ['@deepseek-ai/dsh-client-ui-settings-general'],
  })
  assert.equal(pkg.scripts.test, 'node --test *.test.mjs')

  const shipped = [
    'icons/icon.png',
    'cordis.patch.yml',
    'index.mjs',
    'runtime.mjs',
    'memory-store.mjs',
    'memory-tools.mjs',
    'guidance.md',
    'client.js',
    'docs/product-design.md',
    'docs/testing.md',
  ]
  for (const file of shipped) {
    assert.ok(pkg.files.includes(file), `package whitelist must ship ${file}`)
    assert.ok(existsSync(new URL(file, rootUrl)), `${file} must exist`)
  }
  assert.equal(pkg.files.some(file => file.endsWith('.test.mjs')), false, 'tests never enter the published package')
  assert.equal(pkg.files.includes('integration.test.mjs'), false)
  assert.equal(pkg.files.includes('docs/implementation-plan.md'), false)
  assert.equal(pkg.files.includes('docs/architecture-contract.md'), false)

  // The client loader id must be the npm package name; a mismatch makes the
  // real DSH host load the same bundle twice (observed and fixed in L3).
  const clientSource = readFileSync(new URL('client.js', rootUrl), 'utf8')
  let definition = null
  vm.runInNewContext(clientSource, {
    window: { __ModuleLoader__: { load(value) { definition = value } } },
  }, { filename: 'client.js' })
  assert.ok(definition, 'client.js must register through window.__ModuleLoader__.load')
  assert.equal(definition.id, 'dsh-memory-together')
  assert.equal(definition.id, pkg.name, 'the client loader id must equal the package name')
  assert.equal(typeof definition.factory, 'function')
  assert.equal((clientSource.match(/__ModuleLoader__\.load\(/g) || []).length, 1)

  // The bundle patch only inserts the two new Host entries; it never declares
  // or overrides an Agent preset and carries no old identifiers.
  const patch = readFileSync(new URL('cordis.patch.yml', rootUrl), 'utf8')
  const yamlText = patch.split(/\r?\n/).filter(line => !/^\s*#/.test(line)).join('\n')
  assert.deepEqual([...yamlText.matchAll(/^\s*-\s+id:\s*(\S+)/gm)].map(match => match[1]), ['memory-together-settings', 'memory-together-runtime'])
  assert.deepEqual([...yamlText.matchAll(/^\s*name:\s*(\S+)/gm)].map(match => match[1]), ['dsh-memory-together', 'dsh-memory-together/runtime'])
  assert.doesNotMatch(yamlText, /presets|agentPresets|explore/i, 'the patch must not touch Agent presets or legacy entries')

  // Five L3 scenario fixtures under tests/scenarios with their key fields.
  const scenarioDir = new URL('tests/scenarios/', rootUrl)
  assert.ok(existsSync(scenarioDir) && statSync(scenarioDir).isDirectory(), 'tests/scenarios must exist')
  assert.deepEqual(readdirSync(scenarioDir).filter(name => name.endsWith('.yaml')).sort(), SCENARIO_FILES)
  const scenarios = Object.fromEntries(SCENARIO_FILES.map(file => [file, readFileSync(new URL(file, scenarioDir), 'utf8').replaceAll('\r\n', '\n')]))

  for (const file of SCENARIO_FILES) {
    const text = scenarios[file]
    const id = file.replace(/\.yaml$/, '')
    assert.match(text, new RegExp(`^id: ${id}$`, 'm'), file)
    assert.match(text, /^plugins: \[memory-together\]$/m, file)
    assert.match(text, /^covers: \[MT-[0-9, MT-]+\]$/m, file)
    assert.match(text, /^steps:$/m, file)
    assert.doesNotMatch(text, /explore_together|explore-together/, `${file} must not reference old tool or plugin identifiers`)
    for (const line of text.split('\n')) {
      if (line.includes('一起探索')) assert.match(line, /:\s*0(?:\s*[,}])/, `${file}: the legacy persona may only appear as a count-0 negative expectation`)
    }
  }

  // standard: autonomous two-tool write, metadata update, new session, settings UI.
  const standard = scenarios['memory-together-standard.yaml']
  assert.match(standard, /^covers: \[MT-02, MT-03, MT-04, MT-05, MT-07\]$/m)
  assert.match(standard, /^\s*offered: \[memory_recall, memory_write\]$/m)
  assert.match(standard, /^\s*- tool: memory_recall$/m)
  assert.match(standard, /^\s*- tool: memory_write$/m)
  assert.match(standard, /^\s*- action: replace$/m)
  assert.match(standard, /^\s*- action: setMeta$/m)
  assert.match(standard, /^\s*- \{new_session: true\}$/m)
  assert.ok(standard.includes("result_contains: ['\"ok\":true', '\"indexUpdated\":true']"))
  for (const label of ['name: Memory Together', 'name: 记忆总开关', 'name: 清空全部记忆']) assert.ok(standard.includes(label), `standard scenario should cover ${label}`)

  // chat / minimal / cordis: each official persona is preserved and both memory tools are offered.
  const personaScenarios = [
    ['memory-together-chat.yaml', '聊天模式', '该助手为DeepSeek，由深度求索公司创造。'],
    ['memory-together-minimal.yaml', '极简模式', 'You are a helpful software engineer assistant.'],
    ['memory-together-cordis.yaml', '创造模式', 'You help the user customize DeepSeek Harness itself.'],
  ]
  for (const [file, preset, officialPersona] of personaScenarios) {
    const text = scenarios[file]
    assert.match(text, /^covers: \[MT-08\]$/m, file)
    assert.match(text, new RegExp(`^preset: ${preset}$`, 'm'), file)
    assert.match(text, /^\s*offered: \[memory_recall, memory_write\]$/m, file)
    assert.ok(text.includes(`"${officialPersona}": 1`), `${file} keeps its official persona`)
    assert.ok(text.includes("'\"ok\":true', 'Interests and desires', 'No entries yet.'"), `${file} exercises memory_recall against the empty topics`)
  }

  // ptc: memory tools are reached through the in-program `tools` binding.
  const ptc = scenarios['memory-together-ptc.yaml']
  assert.match(ptc, /^covers: \[MT-08\]$/m)
  assert.match(ptc, /^preset: PTC 模式$/m)
  assert.match(ptc, /^\s*- tool: run_code$/m)
  assert.match(ptc, /^\s*offered: \[run_code\]$/m)
  assert.ok(ptc.includes('tools.memory_recall({ path: "interests.md" })'))
  assert.ok(ptc.includes("'Interests and desires', 'No entries yet.'"))
})
