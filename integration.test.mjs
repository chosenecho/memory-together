// Cross-layer integration tests for Memory Together.
//
// The real production modules run together under a throwaway DSH_HOME:
//
//   memory-store.mjs → MemoryStore / memoryEvents / state.json
//   snapshots.mjs    → real incremental SnapshotStore
//   runtime.mjs      → real prompt assembly, snapshot gating and grants
//   index.mjs        → real settings Host handler behind loopback HTTP
//
// `@deepseek-ai/dsh-atomic-write` is replaced by a faithful in-memory lock and
// atomic-write stub. No real DSH process, model, network peer, or user memory
// directory is touched. Scripted host scenarios under tests/scenarios are
// host fixtures, not MT-01..MT-05 real-model acceptance.

import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { createServer } from 'node:http'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path, { dirname, join } from 'node:path'
import vm from 'node:vm'

const SETTINGS_ROUTE = '/memory-together/settings'
const canonicalRoot = store => realpathSync.native(store.root)
const ATOMIC_STUB = 'data:text/javascript,' + encodeURIComponent(`
export const writeFileAtomic = (target, content, options) =>
  globalThis.__memoryTogetherAtomic.writeFileAtomic(target, content, options)
export const withFileLock = (lockPath, operation, options) =>
  globalThis.__memoryTogetherAtomic.withFileLock(lockPath, operation, options)
`)

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === '@deepseek-ai/dsh-atomic-write') {
      return { shortCircuit: true, url: ATOMIC_STUB }
    }
    return next(name, context)
  },
})
test.after(() => hooks.deregister())

const {
  MemoryStore,
  ROOTS,
  DEFAULT_DESCRIPTION,
  isMemoryEnabled,
  memoryDataDirectory,
  memoryFilesDirectory,
  memoryStatePath,
} = await import('./memory-store.mjs')
const { SnapshotStore } = await import('./snapshots.mjs')
const runtime = await import('./runtime.mjs')
const settings = await import('./index.mjs')

const GUIDANCE = readFileSync(new URL('./guidance.md', import.meta.url), 'utf8')
  .replaceAll('\r\n', '\n')
  .trim()
const CONTEXT_NAME = 'memory-together'
const TOPIC_NAME = 'Interests and desires'
const DESC_V1 = 'Learning piano; weekly lesson on Wednesday.'
const DESC_V2 = 'Piano practice, music theory, and Chopin.'
const BODY_V1 = 'ROOT_BODY_SENTINEL_ALPHA Learning piano, with a weekly lesson on Wednesday.'
const BODY_V2 = 'ROOT_BODY_SENTINEL_GAMMA Piano and music theory.'
const CHILD_BODY_V1 = 'CHILD_BODY_SENTINEL_BETA Chopin nocturnes.\n\n钢琴练习记录。'
const CHILD_BODY_V2 = 'CHILD_BODY_SENTINEL_DELTA Chopin practice every evening.\n\n钢琴练习记录。'
const SCENARIO_FILES = [
  'memory-together-chat.yaml',
  'memory-together-cordis.yaml',
  'memory-together-efficiency-l4.yaml',
  'memory-together-l4-mt-01-autonomous-formation.yaml',
  'memory-together-l4-mt-02-cross-session-use.yaml',
  'memory-together-l4-mt-03-correction.yaml',
  'memory-together-l4-mt-04-remember-forget.yaml',
  'memory-together-l4-mt-05-fact-and-inference.yaml',
  'memory-together-l4-mt-06-restore-all.yaml',
  'memory-together-l4-mt-06-restore.yaml',
  'memory-together-l4-mt-09-ptc.yaml',
  'memory-together-l4-mt-09-standard.yaml',
  'memory-together-l4-mt-10-linked.yaml',
  'memory-together-l4-ptc-native-files.yaml',
  'memory-together-minimal.yaml',
  'memory-together-mt-09.yaml',
  'memory-together-ptc.yaml',
  'memory-together-settings.yaml',
  'memory-together-standard.yaml',
  'memory-together-summary.yaml',
]

function rootDocument(name, description, body) {
  return '# ' + name + '\n\n> ' + description + '\n\n' + body
}

function writeRoot(rootDir, file, { name, description, body }) {
  writeFileSync(join(rootDir, file), rootDocument(name, description, body))
}

function writeChild(rootDir, file, content) {
  const target = join(rootDir, file)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, content)
}

function snapshotManifests(store) {
  try {
    return readdirSync(join(store.dataDir, 'snapshots', 'manifests'))
      .filter(name => name.endsWith('.json'))
      .sort()
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
}

function assertError(response, status, code) {
  assert.equal(response.status, status, `expected HTTP ${status} ${code}, got ${response.status}: ${response.text}`)
  assert.deepEqual(response.body, { error: code })
}

function mentionsDirectory(text, directory) {
  const json = JSON.stringify(directory)
  return [directory, directory.replaceAll('\\', '/'), json.slice(1, -1)]
    .some(value => text.includes(value))
}

function memoryContext(assembly) {
  const matches = assembly.contexts.filter(context => context.name === CONTEXT_NAME)
  assert.ok(matches.length <= 1)
  const context = matches[0]
  return context && typeof context.text === 'string' && context.text.length > 0 ? context : undefined
}

function assertMemoryContext(assembly, store, { roots, description, absent = [] }) {
  const context = memoryContext(assembly)
  assert.ok(context, 'memory-together context must be present')
  assert.equal(typeof context.text, 'string')
  const text = context.text
  assert.ok(path.isAbsolute(store.root))
  assert.ok(text.includes(GUIDANCE))
  assert.ok(mentionsDirectory(text, canonicalRoot(store)))
  const expectedRoots = roots ?? store.summary().roots
  assert.equal(expectedRoots.length, ROOTS.length)
  for (const root of expectedRoots) {
    assert.ok(text.includes(root.path), `missing root path ${root.path}`)
    assert.ok(text.includes(root.name), `missing root title ${root.name}`)
    assert.ok(text.includes(root.description), `missing root description ${root.description}`)
  }
  if (description !== undefined) assert.ok(text.includes(description))
  for (const piece of absent) assert.equal(text.includes(piece), false, `must not include ${piece}`)
  assert.equal(text.includes('memory_recall'), false)
  assert.equal(text.includes('memory_write'), false)
  assert.equal(text.includes(path.join(store.dataDir, 'snapshots')), false)
  return text
}

// ---------------------------------------------------------------------------
// Harnesses
// ---------------------------------------------------------------------------

function createHome(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'memory-together-integration-')))
  const workspace = join(home, 'workspace')
  mkdirSync(workspace, { recursive: true })
  const previousHome = process.env.DSH_HOME
  const previousAtomic = globalThis.__memoryTogetherAtomic
  process.env.DSH_HOME = home

  const atomic = {
    lockCalls: [],
    writes: [],
    failNextManifestWrite: 0,
  }
  globalThis.__memoryTogetherAtomic = {
    async writeFileAtomic(target, content, options = {}) {
      atomic.writes.push({ target, options })
      if (atomic.failNextManifestWrite > 0 && target.endsWith('.json') && /(?:^|[\\/])snapshots[\\/]manifests[\\/]/.test(target)) {
        atomic.failNextManifestWrite -= 1
        throw Object.assign(new Error('simulated snapshot manifest write failure'), { code: 'ENOSPC' })
      }
      await fs.mkdir(dirname(target), { recursive: true })
      await fs.writeFile(target, content, options)
    },
    async withFileLock(lockPath, operation, options) {
      atomic.lockCalls.push({ lockPath, options })
      return operation()
    },
  }

  const cleanups = []
  t.after(async () => {
    let failure = null
    for (const stop of cleanups.splice(0).reverse()) {
      try {
        await stop()
      } catch (error) {
        if (!failure) failure = error
      }
    }
    try {
      if (previousHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousHome
      if (previousAtomic === undefined) delete globalThis.__memoryTogetherAtomic
      else globalThis.__memoryTogetherAtomic = previousAtomic
    } finally {
      try {
        rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
      } catch { /* Windows may hold a handle briefly. */ }
    }
    if (failure) throw failure
  })
  return { home, workspace, atomic, onCleanup(stop) { cleanups.push(stop) } }
}

async function startSettings(env, options = {}) {
  const registrations = []
  const warnings = []
  const settingsStore = options.store || new MemoryStore()
  const applyOptions = { store: settingsStore, fileOps: options.fileOps }
  if ('snapshotStore' in options) applyOptions.snapshotStore = options.snapshotStore
  settings.apply({
    logger: { warn: (...args) => warnings.push(args.map(String).join(' ')) },
    effect: fn => fn(),
    webServer: { register(route) { registrations.push(route); return () => {} } },
  }, applyOptions)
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

function startRuntime(env) {
  const handlers = new Map()
  const effects = []
  const warnings = []
  const liveAgents = new Map()
  const liveSessions = new WeakSet()
  const modeBySession = new WeakMap()
  const registrations = new WeakMap()
  const registerCalls = []
  const globalPromptContexts = new Map()
  let disposed = false

  const removeHandler = (event, fn) => {
    const list = handlers.get(event)
    if (!list) return
    const index = list.indexOf(fn)
    if (index >= 0) list.splice(index, 1)
    if (list.length === 0) handlers.delete(event)
  }
  const emit = (event, ...args) => {
    for (const fn of [...(handlers.get(event) ?? [])]) fn(...args)
  }
  const entriesFor = session => [...(registrations.get(session)?.values() ?? [])]
  const addGrant = (session, directory, external) => {
    assert.ok(path.isAbsolute(directory))
    assert.ok(liveSessions.has(session), 'grant requires the exact live Session object')
    const token = Symbol(directory)
    let map = registrations.get(session)
    if (!map) {
      map = new Map()
      registrations.set(session, map)
    }
    map.set(token, { directory, external })
    let live = true
    return () => {
      if (!live) return
      live = false
      const current = registrations.get(session)
      if (!current) return
      current.delete(token)
      if (current.size === 0) registrations.delete(session)
    }
  }
  const sandboxPolicy = {
    resolve(request = {}) {
      const session = request.session
      const mode = request.mode ?? (session ? modeBySession.get(session) : undefined) ?? 'read-only'
      const extra = session ? [...new Set(entriesFor(session).map(entry => entry.directory))] : []
      return {
        mode,
        workspaceRoot: env.workspace,
        ...(extra.length > 0 ? { additionalWritableRoots: extra } : {}),
        ...(session ? { sessionId: session.id } : {}),
      }
    },
    registerWritableRoot(session, directory) {
      const call = { session, directory, disposed: false }
      registerCalls.push(call)
      const dispose = addGrant(session, directory, false)
      return () => {
        call.disposed = true
        dispose()
      }
    },
  }
  const systemPrompt = {
    context(definition) {
      if (globalPromptContexts.has(definition.name)) throw new Error(`duplicate prompt context ${definition.name}`)
      globalPromptContexts.set(definition.name, definition)
      return ctx.effect(() => () => {
        if (globalPromptContexts.get(definition.name) === definition) globalPromptContexts.delete(definition.name)
      })
    },
    variable() { return () => {} },
  }
  const ctx = {
    logger: {
      warn: (...args) => warnings.push(args.map(value => value instanceof Error ? value.message : String(value)).join(' ')),
      info() {}, debug() {},
      error: (...args) => warnings.push(args.map(value => value instanceof Error ? value.message : String(value)).join(' ')),
    },
    sandboxPolicy,
    systemPrompt,
    agents: { get: id => liveAgents.get(id) },
    get(name) {
      if (name === 'sandboxPolicy') return sandboxPolicy
      if (name === 'systemPrompt') return systemPrompt
      return undefined
    },
    on(event, fn, options) {
      const list = handlers.get(event) ?? []
      const prepend = options === true || (options && typeof options === 'object' && options.prepend === true)
      if (prepend) list.unshift(fn)
      else list.push(fn)
      handlers.set(event, list)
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

  const disposeHost = () => {
    if (disposed) return
    disposed = true
    for (const fn of [...(handlers.get('dispose') ?? [])]) {
      try { fn() } catch (error) { warnings.push(error instanceof Error ? error.message : String(error)) }
    }
    for (const stop of effects.splice(0).reverse()) stop()
    handlers.clear()
  }

  const resolvePromptContext = (definition, agentState, signal) => ({
    name: definition.name,
    text: typeof definition.text === 'function' ? definition.text({ agent: agentState.agent, signal }) : definition.text,
    ...(definition.interpolate !== undefined ? { interpolate: definition.interpolate } : {}),
  })

  const host = {
    handlers,
    warnings,
    disposeHost,
    sandbox: {
      calls: registerCalls,
      activeRoots: session => [...new Set(entriesFor(session).map(entry => entry.directory))].sort(),
      pluginRoots: session => [...new Set(entriesFor(session).filter(entry => !entry.external).map(entry => entry.directory))].sort(),
      grantExternal(session, directory) { return addGrant(session, directory, true) },
    },
    makeAgent({ id = 's1', preset = 'standard', mode = 'workspace-write' } = {}) {
      const session = { id, header: { cwd: env.workspace } }
      liveSessions.add(session)
      modeBySession.set(session, mode)
      const nativeNames = preset === 'chat'
        ? ['web_search', 'web_fetch', 'cua_run_code']
        : ['read', 'write', 'edit', 'apply_patch', 'glob', 'grep', 'bash']
      const hostTools = new Map(nativeNames.map(name => [name, { name, native: true }]))
      const registeredTools = new Map()
      const promptContexts = new Map()
      const scopeStops = []
      const toolCalls = { register: [], setRoot: [] }
      let sequence = 0
      const toolService = {
        register(tool) {
          toolCalls.register.push(tool)
          registeredTools.set(tool.name, tool)
          return () => registeredTools.delete(tool.name)
        },
        setRoot(registry) {
          toolCalls.setRoot.push(registry)
          return () => {}
        },
        getAll() { return [...hostTools.values(), ...registeredTools.values()] },
      }
      const agentCtx = {
        tools: toolService,
        systemPrompt: {
          context(definition) {
            if (promptContexts.has(definition.name)) throw new Error(`duplicate prompt context ${definition.name}`)
            promptContexts.set(definition.name, definition)
            return agentCtx.effect(() => () => {
              if (promptContexts.get(definition.name) === definition) promptContexts.delete(definition.name)
            })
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
      const state = {
        agent: { id, session, ctx: agentCtx },
        session,
        promptContexts,
        hostTools,
        toolCalls,
        scopeStops,
        toolNames: () => toolService.getAll().map(tool => tool.name).sort(),
        nextSeq: () => ++sequence,
      }
      liveAgents.set(id, state.agent)
      return state
    },
    async emitCreated(agentState) {
      for (const fn of [...(handlers.get('agent/created') ?? [])]) {
        await fn({ agent: agentState.agent, source: 'startup', signal: new AbortController().signal })
      }
    },
    beginTurn(agentState, turn = 1) {
      emit('session/event', agentState.session, {
        type: 'turn/start', seq: agentState.nextSeq(), time: Date.now(), data: { turn },
      })
    },
    endTurn(agentState, turn = 1) {
      emit('session/event', agentState.session, {
        type: 'turn/end', seq: agentState.nextSeq(), time: Date.now(), data: { turn, reason: { kind: 'completed' } },
      })
    },
    emitAgentDisposed(agentState) {
      liveSessions.delete(agentState.session)
      if (liveAgents.get(agentState.agent.id) === agentState.agent) liveAgents.delete(agentState.agent.id)
      for (const stop of agentState.scopeStops.splice(0).reverse()) stop()
      emit('agent/disposed', { agent: agentState.agent })
    },
    async assemble(agentState, { signal = new AbortController().signal } = {}) {
      const providers = new Map([...globalPromptContexts, ...agentState.promptContexts])
      const contexts = [
        { name: 'native-directory', text: `Working directory: ${env.workspace}`, interpolate: false },
        ...[...providers.entries()]
          .sort((a, b) => (a[1].order ?? 500) - (b[1].order ?? 500))
          .map(([, definition]) => resolvePromptContext(definition, agentState, signal)),
      ]
      const assembly = {
        sections: [{ name: 'harness:identity', order: -1000, text: 'Native system prompt.' }],
        contexts,
        variables: {},
      }
      const waterfall = [...(handlers.get('system-prompt/assemble') ?? [])]
      let index = 0
      const dispatch = () => {
        const fn = waterfall[index++]
        if (!fn) return Promise.resolve(assembly)
        let called = false
        const next = () => {
          if (called) throw new Error('next() called multiple times')
          called = true
          return dispatch()
        }
        return Promise.resolve(fn(assembly, { agent: agentState.agent, signal }, next))
      }
      const presented = (await dispatch()) ?? assembly
      return {
        sections: presented.sections ?? assembly.sections,
        contexts: presented.contexts ?? assembly.contexts,
        variables: presented.variables ?? {},
        tools: agentState.agent.ctx.tools.getAll().map(tool => ({ name: tool.name })),
      }
    },
  }
  runtime.apply(ctx)
  env.onCleanup(disposeHost)
  return host
}

function seedMemory(store, { description = DESC_V1, body = BODY_V1, child = CHILD_BODY_V1 } = {}) {
  store.ensure()
  writeRoot(store.root, 'interests.md', { name: TOPIC_NAME, description, body })
  writeChild(store.root, 'interests/piano.md', child)
  return store.summary().roots
}

// ---------------------------------------------------------------------------
// 1. Native files + runtime context + real snapshots + settings HTTP
// ---------------------------------------------------------------------------

test('native memory files, runtime assembly, incremental snapshots and settings HTTP share one memory across turns and sessions', async t => {
  const env = createHome(t)
  const store = new MemoryStore()
  const rootsV1 = seedMemory(store)

  assert.equal(store.dataDir, join(env.home, 'memory-together'))
  assert.equal(store.root, join(env.home, 'memory-together', 'memory'))
  assert.equal(memoryDataDirectory(), store.dataDir)
  assert.equal(memoryFilesDirectory(), store.root)
  assert.equal(memoryStatePath(), join(env.home, 'memory-together', 'state.json'))

  const http = await startSettings(env)
  const host = startRuntime(env)
  const agent = host.makeAgent({ id: 's-standard', preset: 'standard', mode: 'workspace-write' })
  const nativeTools = agent.toolNames()
  await host.emitCreated(agent.agent)
  host.beginTurn(agent, 1)

  const first = await host.assemble(agent)
  const textV1 = assertMemoryContext(first, store, {
    roots: rootsV1,
    description: DESC_V1,
    absent: [DESC_V2, BODY_V1, BODY_V2, CHILD_BODY_V1, CHILD_BODY_V2, 'interests/piano.md'],
  })
  assert.deepEqual(agent.toolCalls.register, [])
  assert.deepEqual(agent.toolCalls.setRoot, [])
  assert.deepEqual(agent.toolNames(), nativeTools)
  assert.deepEqual(host.sandbox.pluginRoots(agent.session), [canonicalRoot(store)])
  assert.equal(snapshotManifests(store).length, 1)

  const space1 = await http.post({ action: 'space' })
  assert.equal(space1.status, 200)
  assert.equal(space1.body.enabled, true)
  assert.equal(space1.body.memory.roots.find(root => root.path === 'interests.md').description, DESC_V1)
  const file1 = await http.post({ action: 'file-read', path: 'interests.md' })
  assert.equal(file1.status, 200)
  assert.equal(file1.body.file.content, BODY_V1)
  assert.equal(file1.body.file.description, DESC_V1)
  const child1 = await http.post({ action: 'file-read', path: 'interests/piano.md' })
  assert.equal(child1.status, 200)
  assert.equal(child1.body.file.content, CHILD_BODY_V1)
  const search1 = await http.post({ action: 'search', query: 'Chopin' })
  assert.equal(search1.status, 200)
  assert.deepEqual(search1.body.results.map(item => item.path), ['interests/piano.md'])

  // A native file edit during the same turn is not snapshotted or injected
  // until the next turn.
  writeRoot(store.root, 'interests.md', { name: TOPIC_NAME, description: DESC_V2, body: BODY_V2 })
  writeChild(store.root, 'interests/piano.md', CHILD_BODY_V2)
  const rootsV2 = store.summary().roots
  const sameTurn = await host.assemble(agent)
  assert.equal(assertMemoryContext(sameTurn, store, {
    roots: rootsV1,
    description: DESC_V1,
    absent: [DESC_V2, BODY_V2, CHILD_BODY_V2, 'interests/piano.md'],
  }), textV1)
  assert.equal(snapshotManifests(store).length, 1)

  host.endTurn(agent, 1)
  host.beginTurn(agent, 2)
  const second = await host.assemble(agent)
  assertMemoryContext(second, store, {
    roots: rootsV2,
    description: DESC_V2,
    absent: [DESC_V1, BODY_V1, BODY_V2, CHILD_BODY_V1, CHILD_BODY_V2, 'interests/piano.md'],
  })
  assert.equal(snapshotManifests(store).length, 2)
  assert.deepEqual(host.sandbox.pluginRoots(agent.session), [canonicalRoot(store)])

  const space2 = await http.post({ action: 'space' })
  assert.equal(space2.status, 200)
  assert.equal(space2.body.memory.roots.find(root => root.path === 'interests.md').description, DESC_V2)
  const file2 = await http.post({ action: 'file-read', path: 'interests.md' })
  assert.equal(file2.body.file.content, BODY_V2)
  const search2 = await http.post({ action: 'search', query: 'Chopin' })
  assert.deepEqual(search2.body.results.map(item => item.path).sort(), ['interests.md', 'interests/piano.md'])

  // A new session shares the same memory and index.
  const secondSession = host.makeAgent({ id: 's-ptc', preset: 'ptc', mode: 'workspace-write' })
  await host.emitCreated(secondSession.agent)
  host.beginTurn(secondSession, 1)
  const crossSession = await host.assemble(secondSession)
  assertMemoryContext(crossSession, store, {
    roots: rootsV2,
    description: DESC_V2,
    absent: [DESC_V1, BODY_V2, CHILD_BODY_V2],
  })
  assert.deepEqual(host.sandbox.pluginRoots(secondSession.session), [canonicalRoot(store)])
  assert.equal(snapshotManifests(store).length, 2, 'unchanged content reuses the latest snapshot')

  // Switching off through the real HTTP handler stops injection and releases
  // grants immediately while settings stay fully usable.
  const off = await http.post({ action: 'off' })
  assert.equal(off.status, 200)
  assert.deepEqual(off.body, { enabled: false })
  assert.equal(isMemoryEnabled(), false)
  assert.deepEqual(host.sandbox.pluginRoots(agent.session), [])
  assert.deepEqual(host.sandbox.pluginRoots(secondSession.session), [])
  host.endTurn(agent, 2)
  host.beginTurn(agent, 3)
  const offAssembly = await host.assemble(agent)
  assert.equal(memoryContext(offAssembly), undefined)
  const offSpace = await http.post({ action: 'space' })
  assert.equal(offSpace.status, 200)
  assert.equal(offSpace.body.enabled, false)
  assert.equal(offSpace.body.memory.roots.find(root => root.path === 'interests.md').description, DESC_V2)

  const on = await http.post({ action: 'on' })
  assert.equal(on.status, 200)
  assert.deepEqual(on.body, { enabled: true })
  assert.equal(isMemoryEnabled(), true)
  host.endTurn(agent, 3)
  host.beginTurn(agent, 4)
  const onAssembly = await host.assemble(agent)
  assertMemoryContext(onAssembly, store, { roots: rootsV2, description: DESC_V2, absent: [DESC_V1, BODY_V2] })
  assert.deepEqual(host.sandbox.pluginRoots(agent.session), [canonicalRoot(store)])
  assert.equal(host.warnings.length, 0)
  assert.equal(http.warnings.length, 0)
})

// ---------------------------------------------------------------------------
// 2. Snapshot failure pauses runtime but leaves settings usable; clear resets
// ---------------------------------------------------------------------------

test('snapshot failure pauses runtime injection and grants while settings remain usable; the next turn recovers and clear resets the index', async t => {
  const env = createHome(t)
  const store = new MemoryStore()
  const rootsV1 = seedMemory(store)
  const http = await startSettings(env)
  const host = startRuntime(env)

  const agent = host.makeAgent({ id: 's-failure', preset: 'standard', mode: 'workspace-write' })
  const nativeTools = agent.toolNames()
  await host.emitCreated(agent.agent)
  host.beginTurn(agent, 1)
  assertMemoryContext(await host.assemble(agent), store, {
    roots: rootsV1,
    description: DESC_V1,
    absent: [BODY_V1, CHILD_BODY_V1],
  })
  assert.deepEqual(host.sandbox.pluginRoots(agent.session), [canonicalRoot(store)])

  writeRoot(store.root, 'interests.md', { name: TOPIC_NAME, description: DESC_V2, body: BODY_V2 })
  writeChild(store.root, 'interests/piano.md', CHILD_BODY_V2)
  const rootsV2 = store.summary().roots
  env.atomic.failNextManifestWrite = 1
  host.endTurn(agent, 1)
  host.beginTurn(agent, 2)

  const failed = await host.assemble(agent)
  assert.equal(memoryContext(failed), undefined)
  assert.deepEqual(host.sandbox.pluginRoots(agent.session), [])
  assert.equal(snapshotManifests(store).length, 1)
  assert.equal(failed.sections[0].text, 'Native system prompt.')
  assert.deepEqual(agent.toolNames(), nativeTools)

  // The turn stays paused even after the write failure has been consumed.
  assert.equal(memoryContext(await host.assemble(agent)), undefined)
  assert.equal(snapshotManifests(store).length, 1)
  assert.deepEqual(host.sandbox.pluginRoots(agent.session), [])

  // Settings are independent of daily snapshot failure.
  const space = await http.post({ action: 'space' })
  assert.equal(space.status, 200)
  assert.equal(space.body.memory.roots.find(root => root.path === 'interests.md').description, DESC_V2)
  const read = await http.post({ action: 'file-read', path: 'interests.md' })
  assert.equal(read.status, 200)
  assert.equal(read.body.file.content, BODY_V2)

  host.endTurn(agent, 2)
  host.beginTurn(agent, 3)
  const recovered = await host.assemble(agent)
  assertMemoryContext(recovered, store, {
    roots: rootsV2,
    description: DESC_V2,
    absent: [DESC_V1, BODY_V1, BODY_V2, CHILD_BODY_V1, CHILD_BODY_V2],
  })
  assert.deepEqual(host.sandbox.pluginRoots(agent.session), [canonicalRoot(store)])
  assert.equal(snapshotManifests(store).length, 2)

  // Clearing through the real settings route resets memory and snapshots; the
  // next turn injects the nine empty topics with no stale content.
  const cleared = await http.post({ action: 'clear' })
  assert.equal(cleared.status, 200)
  assert.deepEqual(cleared.body, { ok: true })
  assert.equal(snapshotManifests(store).length, 0)
  host.endTurn(agent, 3)
  host.beginTurn(agent, 4)
  const afterClear = await host.assemble(agent)
  const text = assertMemoryContext(afterClear, store, {
    description: DEFAULT_DESCRIPTION,
    absent: [DESC_V2, BODY_V2, CHILD_BODY_V2, 'interests/piano.md'],
  })
  assert.ok(!text.includes('No entries yet.'))
  assert.equal(snapshotManifests(store).length, 1, 'the first turn after clear captures the empty memory')
  assert.deepEqual(host.sandbox.pluginRoots(agent.session), [canonicalRoot(store)])
  assert.equal(host.warnings.length, 0)
  assert.equal(http.warnings.length, 0)
})

// ---------------------------------------------------------------------------
// 3. Real SnapshotStore + settings restore, corruption, busy and clear
// ---------------------------------------------------------------------------

test('real SnapshotStore and settings HTTP expose snapshot data, preserve memory on failure and stay usable while disabled', async t => {
  const env = createHome(t)
  const store = new MemoryStore()
  store.ensure()
  let held = false
  let failNextSnapshotManifest = false
  const fileOps = {
    readFile: (p, e) => fs.readFile(p, e),
    readdir: (p, o) => fs.readdir(p, o),
    mkdir: (p, o) => fs.mkdir(p, o),
    rm: (p, o) => fs.rm(p, o),
    rename: (a, b) => fs.rename(a, b),
    stat: p => fs.stat(p),
    writeFileAtomic: async (p, content, options) => {
      if (failNextSnapshotManifest && p.endsWith('.json')) {
        failNextSnapshotManifest = false
        throw Object.assign(new Error('simulated snapshot manifest write failure'), { code: 'ENOSPC' })
      }
      await fs.mkdir(path.dirname(p), { recursive: true })
      await fs.writeFile(p, content, options)
    },
    withFileLock: async (_lockPath, operation) => {
      if (held) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
      return operation()
    },
  }
  let tick = 1000
  const snapshots = new SnapshotStore({ env: process.env, store, fileOps, now: () => tick++, random: () => `r${tick}` })
  const http = await startSettings(env, { store, snapshotStore: snapshots, fileOps })
  const initial = store.snapshotFiles()
  assert.equal(initial.ok, true)
  const childV1 = 'child-v1 sentinel\n'
  const childV2 = 'child-v2 changed\n'
  const rootV1 = initial.files.find(file => file.path === 'interests.md').content
  assert.deepEqual(store.restoreFiles([...initial.files, { path: 'interests/piano.md', content: childV1 }]), { ok: true })
  const captured = await snapshots.capture()
  assert.equal(captured.ok, true)
  assert.equal(captured.created, true)

  const listed = await http.post({ action: 'snapshot-list' })
  assert.equal(listed.status, 200)
  assert.equal(listed.body.ok, true)
  assert.equal(listed.body.items.length, 1)
  const manifest = listed.body.items[0]
  assert.equal(manifest.id, captured.id)
  assert.equal(manifest.version, 1)
  assert.equal(typeof manifest.createdAt, 'number')
  assert.ok(Number.isFinite(manifest.createdAt))
  const currentFiles = store.snapshotFiles()
  assert.equal(currentFiles.ok, true)
  assert.deepEqual(manifest.files.map(file => file.path), currentFiles.files.map(file => file.path))
  for (const file of manifest.files) {
    assert.deepEqual(Object.keys(file).sort(), ['path', 'sha256', 'size'])
    assert.match(file.sha256, /^[a-f0-9]{64}$/)
    assert.ok(Number.isInteger(file.size) && file.size >= 0)
  }
  assert.deepEqual(Object.keys(listed.body).sort(), ['items', 'ok'])

  const read = await http.post({ action: 'snapshot-read', id: captured.id, path: 'interests/piano.md' })
  assert.equal(read.status, 200)
  assert.deepEqual(read.body, { ok: true, id: captured.id, path: 'interests/piano.md', content: childV1 })

  const invalidIds = [
    { action: 'snapshot-read', path: 'interests/piano.md' },
    { action: 'snapshot-read', id: '', path: 'interests/piano.md' },
    { action: 'snapshot-read', id: 123, path: 'interests/piano.md' },
    { action: 'snapshot-read', id: null, path: 'interests/piano.md' },
    { action: 'snapshot-read', id: [], path: 'interests/piano.md' },
    { action: 'snapshot-restore', path: 'interests/piano.md' },
    { action: 'snapshot-restore', id: '', path: 'interests/piano.md' },
    { action: 'snapshot-restore', id: 123, path: 'interests/piano.md' },
    { action: 'snapshot-restore', id: null, path: 'interests/piano.md' },
    { action: 'snapshot-restore', id: [], path: 'interests/piano.md' },
  ]
  for (const body of invalidIds) {
    assertError(await http.post(body), 400, 'invalid_request')
  }
  assertError(await http.post({ action: 'snapshot-read', id: captured.id }), 400, 'invalid_path')
  for (const invalidPath of ['', 123, null, []]) {
    assertError(await http.post({ action: 'snapshot-read', id: captured.id, path: invalidPath }), 400, 'invalid_path')
    assertError(await http.post({ action: 'snapshot-restore', id: captured.id, path: invalidPath }), 400, 'invalid_path')
  }
  assertError(
    await http.post({ action: 'snapshot-read', id: 'missing-snapshot', path: 'interests/piano.md' }),
    404,
    'snapshot_not_found',
  )
  assertError(
    await http.post({ action: 'snapshot-restore', id: 'missing-snapshot' }),
    404,
    'snapshot_not_found',
  )
  assertError(
    await http.post({ action: 'snapshot-read', id: captured.id, path: 'missing.md' }),
    404,
    'snapshot_not_found',
  )
  assertError(
    await http.post({ action: 'snapshot-restore', id: captured.id, path: 'missing.md' }),
    404,
    'snapshot_not_found',
  )
  assert.deepEqual(store.snapshotFiles(), currentFiles)

  assert.deepEqual(store.restoreFile('interests.md', `${rootV1}changed root`), { ok: true, path: 'interests.md' })
  assert.deepEqual(store.restoreFile('interests/piano.md', childV2), { ok: true, path: 'interests/piano.md' })
  const beforeSingle = store.snapshotFiles()
  const single = await http.post({ action: 'snapshot-restore', id: captured.id, path: 'interests/piano.md' })
  assert.equal(single.status, 200)
  assert.deepEqual(single.body, { ok: true, snapshotId: captured.id, scope: 'file' })
  const afterSingle = store.snapshotFiles()
  assert.equal(afterSingle.files.find(file => file.path === 'interests/piano.md').content, childV1)
  assert.equal(afterSingle.files.find(file => file.path === 'interests.md').content, beforeSingle.files.find(file => file.path === 'interests.md').content)
  const singleRead = await http.post({ action: 'file-read', path: 'interests/piano.md' })
  assert.equal(singleRead.status, 200)
  assert.equal(singleRead.body.file.content, childV1)
  const singleSpace = await http.post({ action: 'space' })
  assert.equal(singleSpace.status, 200)
  assert.ok(singleSpace.body.memory.totalChars > 0)
  assert.ok((await http.post({ action: 'snapshot-list' })).body.items.length >= 2)

  assert.deepEqual(store.restoreFile('interests/piano.md', 'third version\n'), { ok: true, path: 'interests/piano.md' })
  assert.deepEqual(store.restoreFile('family.md', 'unrelated family\n'), { ok: true, path: 'family.md' })
  const full = await http.post({ action: 'snapshot-restore', id: captured.id })
  assert.equal(full.status, 200)
  assert.deepEqual(full.body, { ok: true, snapshotId: captured.id, scope: 'all' })
  const expectedRestored = [...initial.files, { path: 'interests/piano.md', content: childV1 }]
    .sort((a, b) => a.path.localeCompare(b.path))
  assert.deepEqual(store.snapshotFiles(), { ok: true, files: expectedRestored })
  const fullSpace = await http.post({ action: 'space' })
  assert.equal(fullSpace.status, 200)
  assert.ok(fullSpace.body.memory.roots.every(root => root.description === DEFAULT_DESCRIPTION))
  const fullRead = await http.post({ action: 'file-read', path: 'interests/piano.md' })
  assert.equal(fullRead.status, 200)
  assert.equal(fullRead.body.file.content, childV1)
  assertError(await http.post({ action: 'file-read', path: 'family.md' }), 404, 'not_found')

  const blob = join(env.home, 'memory-together', 'snapshots', 'files', manifest.files[0].sha256)
  const originalBlob = await fs.readFile(blob, 'utf8')
  const manifestPath = join(env.home, 'memory-together', 'snapshots', 'manifests', `${captured.id}.json`)
  const originalManifest = await fs.readFile(manifestPath, 'utf8')
  await fs.writeFile(blob, 'damaged blob')
  const beforeCorrupt = store.snapshotFiles()
  const corruptBlob = await http.post({ action: 'snapshot-restore', id: captured.id })
  assertError(corruptBlob, 500, 'snapshot_corrupt')
  assert.deepEqual(store.snapshotFiles(), beforeCorrupt)
  await fs.writeFile(manifestPath, '{ broken')
  const corruptManifest = await http.post({ action: 'snapshot-read', id: captured.id, path: 'interests/piano.md' })
  assertError(corruptManifest, 500, 'snapshot_corrupt')
  assert.deepEqual(store.snapshotFiles(), beforeCorrupt)
  await fs.writeFile(blob, originalBlob)
  await fs.writeFile(manifestPath, originalManifest)

  assert.deepEqual(store.restoreFile('interests/piano.md', 'changed before failed restore\n'), {
    ok: true,
    path: 'interests/piano.md',
  })
  const beforeFailureMemory = store.snapshotFiles()
  const beforeFailureList = (await http.post({ action: 'snapshot-list' })).body.items
  failNextSnapshotManifest = true
  const failedSnapshot = await http.post({ action: 'snapshot-restore', id: captured.id })
  assertError(failedSnapshot, 500, 'capture_failed')
  assert.equal(failNextSnapshotManifest, false)
  assert.deepEqual(store.snapshotFiles(), beforeFailureMemory)
  assert.deepEqual((await http.post({ action: 'snapshot-list' })).body.items, beforeFailureList)
  const retriedRestore = await http.post({ action: 'snapshot-restore', id: captured.id })
  assert.equal(retriedRestore.status, 200)
  assert.deepEqual(retriedRestore.body, { ok: true, snapshotId: captured.id, scope: 'all' })
  assert.equal(store.snapshotFiles().files.find(file => file.path === 'interests/piano.md').content, childV1)

  const beforeBusyMemory = store.snapshotFiles()
  const beforeBusyList = (await http.post({ action: 'snapshot-list' })).body.items
  held = true
  const busyRestore = await http.post({ action: 'snapshot-restore', id: captured.id })
  const busyClear = await http.post({ action: 'clear' })
  assertError(busyRestore, 409, 'busy')
  assertError(busyClear, 409, 'busy')
  held = false
  assert.deepEqual(store.snapshotFiles(), beforeBusyMemory)
  assert.deepEqual((await http.post({ action: 'snapshot-list' })).body.items, beforeBusyList)
  const retriedBusyRestore = await http.post({ action: 'snapshot-restore', id: captured.id, path: 'interests/piano.md' })
  assert.equal(retriedBusyRestore.status, 200)
  assert.deepEqual(retriedBusyRestore.body, { ok: true, snapshotId: captured.id, scope: 'file' })

  const off = await http.post({ action: 'off' })
  assert.equal(off.status, 200)
  assert.deepEqual(off.body, { enabled: false })
  const offSpace = await http.post({ action: 'space' })
  assert.equal(offSpace.status, 200)
  assert.equal(offSpace.body.enabled, false)
  assert.ok(offSpace.body.memory.totalChars > 0)
  const offFile = await http.post({ action: 'file-read', path: 'interests/piano.md' })
  assert.equal(offFile.status, 200)
  assert.equal(offFile.body.file.content, childV1)
  const offSearch = await http.post({ action: 'search', query: 'sentinel' })
  assert.equal(offSearch.status, 200)
  assert.ok(offSearch.body.results.some(item => item.path === 'interests/piano.md'))
  const disabledList = await http.post({ action: 'snapshot-list' })
  assert.equal(disabledList.status, 200)
  assert.ok(disabledList.body.items.length >= 1)
  const disabledRead = await http.post({ action: 'snapshot-read', id: captured.id, path: 'interests/piano.md' })
  assert.equal(disabledRead.status, 200)
  assert.equal(disabledRead.body.content, childV1)
  const countBeforeOffRestore = disabledList.body.items.length
  assert.deepEqual(store.restoreFile('interests/piano.md', 'changed while disabled\n'), {
    ok: true,
    path: 'interests/piano.md',
  })
  const offRestore = await http.post({ action: 'snapshot-restore', id: captured.id, path: 'interests/piano.md' })
  assert.equal(offRestore.status, 200)
  assert.deepEqual(offRestore.body, { ok: true, snapshotId: captured.id, scope: 'file' })
  assert.equal((await http.post({ action: 'file-read', path: 'interests/piano.md' })).body.file.content, childV1)
  assert.ok((await http.post({ action: 'snapshot-list' })).body.items.length > countBeforeOffRestore)

  const cleared = await http.post({ action: 'clear' })
  assert.equal(cleared.status, 200)
  assert.deepEqual(cleared.body, { ok: true })
  const afterClearSpace = await http.post({ action: 'space' })
  assert.equal(afterClearSpace.status, 200)
  assert.equal(afterClearSpace.body.enabled, false)
  assert.equal(afterClearSpace.body.memory.totalChars, 0)
  assert.ok(afterClearSpace.body.memory.roots.every(root => root.description === DEFAULT_DESCRIPTION))
  assert.deepEqual((await http.post({ action: 'snapshot-list' })).body, { ok: true, items: [] })
  assert.equal(store.snapshotFiles().files.length, ROOTS.length)
  assertError(await http.post({ action: 'file-read', path: 'interests/piano.md' }), 404, 'not_found')
  assert.deepEqual((await http.post({ action: 'search', query: 'sentinel' })).body.results, [])
  assert.equal(snapshotManifests(store).length, 0)
  assert.equal(existsSync(join(env.home, 'memory-together', 'snapshots')), false)
})

// ---------------------------------------------------------------------------
// 4. Bundle wiring + native-tool scenario fixtures (static; no real DSH)
// ---------------------------------------------------------------------------

test('bundle wiring and scripted host scenarios use native tools without legacy memory tools or chat setRoot behavior', () => {
  const rootUrl = new URL('./', import.meta.url)
  const pkg = JSON.parse(readFileSync(new URL('package.json', rootUrl), 'utf8'))
  assert.equal(pkg.name, 'dsh-memory-together')
  assert.match(pkg.version, /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/)
  const changelog = readFileSync(new URL('CHANGELOG.md', rootUrl), 'utf8')
  assert.equal(changelog.match(/^##[ \t]+(.+)$/m)?.[1].trim(), pkg.version, 'first changelog entry must match the package version')
  assert.equal(pkg.type, 'module')
  assert.deepEqual(pkg.exports, {
    './locale/en.json': './locale/en.json',
    './locale/zh.json': './locale/zh.json',
    './locale/ja.json': './locale/ja.json',
    './locale/es.json': './locale/es.json',
    './locale/fr.json': './locale/fr.json',
    './locale/de.json': './locale/de.json',
    './locale/ru.json': './locale/ru.json',
    './locale/pt.json': './locale/pt.json',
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
  assert.equal(pkg.scripts.check, 'node tests/check-plugin.mjs')

  for (const file of [
    'locale/en.json',
    'locale/zh.json',
    'locale/ja.json',
    'locale/es.json',
    'locale/fr.json',
    'locale/de.json',
    'locale/ru.json',
    'locale/pt.json',
    'icons/icon.png',
    'cordis.patch.yml',
    'index.mjs',
    'runtime.mjs',
    'memory-store.mjs',
    'snapshots.mjs',
    'guidance.md',
    'client.js',
    'docs/PRD.md',
    'docs/architecture.md',
    'docs/ui-design.md',
    'docs/testing.md',
  ]) {
    assert.ok(pkg.files.includes(file), `package whitelist must ship ${file}`)
  }
  for (const file of pkg.files) assert.ok(existsSync(new URL(file, rootUrl)), `${file} must exist`)
  assert.equal(pkg.files.some(file => file.endsWith('.test.mjs')), false, 'tests never enter the published package')
  assert.equal(pkg.files.includes('integration.test.mjs'), false)
  assert.equal(pkg.files.includes('memory-tools.mjs'), false)
  assert.equal(pkg.files.includes('docs/product-design.md'), false, 'superseded product design must not enter the published package')
  assert.equal(pkg.engines.dsh, '0.4.1-alpha.1')
  assert.deepEqual(pkg.peerDependencies, { '@deepseek-ai/dsh-atomic-write': pkg.engines.dsh })

  const clientSource = readFileSync(new URL('client.js', rootUrl), 'utf8')
  let definition = null
  vm.runInNewContext(clientSource, {
    window: { __ModuleLoader__: { load(value) { definition = value } } },
  }, { filename: 'client.js' })
  assert.ok(definition)
  assert.equal(definition.id, 'dsh-memory-together')
  assert.equal(definition.id, pkg.name)
  assert.equal(typeof definition.factory, 'function')
  assert.equal((clientSource.match(/__ModuleLoader__\.load\(/g) || []).length, 1)

  const patch = readFileSync(new URL('cordis.patch.yml', rootUrl), 'utf8')
  const yamlText = patch.split(/\r?\n/).filter(line => !/^\s*#/.test(line)).join('\n')
  assert.deepEqual([...yamlText.matchAll(/^\s*-\s+id:\s*(\S+)/gm)].map(match => match[1]), ['memory-together-settings', 'memory-together-runtime'])
  assert.deepEqual([...yamlText.matchAll(/^\s*name:\s*(\S+)/gm)].map(match => match[1]), ['dsh-memory-together', 'dsh-memory-together/runtime'])
  assert.doesNotMatch(yamlText, /presets|agentPresets|memory-tools/i)

  const scenarioDir = new URL('tests/scenarios/', rootUrl)
  assert.ok(existsSync(scenarioDir) && statSync(scenarioDir).isDirectory())
  assert.deepEqual(readdirSync(scenarioDir).filter(name => name.endsWith('.yaml')).sort(), SCENARIO_FILES)
  const scenarios = Object.fromEntries(SCENARIO_FILES.map(file => [
    file,
    readFileSync(new URL(file, scenarioDir), 'utf8').replaceAll('\r\n', '\n'),
  ]))

  for (const file of SCENARIO_FILES) {
    const text = scenarios[file]
    assert.match(text, /-l4[-.]/.test(file) ? /^level: L4$/m : /^level: L3$/m, file)
    const id = file.replace(/\.yaml$/, '')
    assert.match(text, new RegExp(`^id: ${id}$`, 'm'), file)
    assert.match(text, /^plugins: \[memory-together\]$/m, file)
    assert.match(text, /^covers: \[MT-[0-9, MT-]+\]$/m, file)
    assert.match(text, /^steps:$/m, file)
    assert.doesNotMatch(text, /explore_together|explore-together|memory_recall|memory_write|memory-tools/i, `${file} must not expect dedicated memory tools or legacy identifiers`)
    for (const line of text.split('\n')) {
      if (line.includes('一起探索')) {
        assert.match(line, /:\s*0(?:\s*[,}])/, `${file}: the legacy persona may only appear as a count-0 negative expectation`)
      }
    }
  }

  const realScenarios = SCENARIO_FILES
    .filter(file => file.startsWith('memory-together-l4-mt'))
    .map(file => scenarios[file])
  assert.deepEqual(
    new Set(realScenarios.flatMap(text => [...text.matchAll(/^covers: \[(?:MT-02, )?(MT-0[1-69]|MT-10)\]$/gm)].map(match => match[1]))),
    new Set(['MT-01', 'MT-02', 'MT-03', 'MT-04', 'MT-05', 'MT-06', 'MT-09', 'MT-10']),
  )
  for (const text of realScenarios) {
    assert.match(text, /^level: L4$/m)
    assert.doesNotMatch(text, /^\s*script:/m, 'real-model scenarios must not prescribe tool calls')
  }

  // standard: native read/write on the real memory directory, new session,
  // and the settings page can inspect and clear the same memory.
  const standard = scenarios['memory-together-standard.yaml']
  assert.match(standard, /^covers: \[MT-02, MT-03, MT-04, MT-05(?:, MT-07)?\]$/m)
  assert.match(standard, /^\s*- tool: read$/m)
  assert.match(standard, /^\s*- tool: write$/m)
  assert.match(standard, /file_path: \.\.\/\.\.\/\.\.\/\.dsh\/memory-together\/memory\/interests\.md/)
  assert.match(standard, /^\s*- \{new_session: true\}$/m)
  for (const label of ['name: 一起记忆', 'name: 长期记忆', 'name: 清空全部记忆']) {
    assert.ok(standard.includes(label), `standard scenario should cover ${label}`)
  }

  // chat / minimal: official personas stay intact without a chat
  // allowlist rewrite or any memory tool registration.
  const personaScenarios = [
    ['memory-together-chat.yaml', '聊天模式', '该助手为DeepSeek，由深度求索公司创造。'],
    ['memory-together-minimal.yaml', '极简模式', 'You are a helpful software engineer assistant.'],
  ]
  for (const [file, preset, officialPersona] of personaScenarios) {
    const text = scenarios[file]
    assert.match(text, /^covers: \[MT-08\]$/m, file)
    assert.match(text, new RegExp(`^preset: ${preset}$`, 'm'), file)
    assert.ok(text.includes(`"${officialPersona}": 1`), `${file} keeps its official persona`)
    assert.doesNotMatch(text, /^\s*offered:\s*\[.*memory/i, file)
  }
  assert.match(scenarios['memory-together-chat.yaml'], /^\s*offered: \[web_fetch\]$/m)
  const alias = scenarios['memory-together-cordis.yaml']
  assert.match(alias, /^preset: cordis$/m)
  assert.ok(alias.includes('"You help the user customize DeepSeek Harness itself.": 0'))
  assert.match(alias, /^\s*offered: \[read, write\]$/m)

  // ptc: native file tools are reached through the standard programmatic
  // `tools` binding; Alpha omits them from the outer model tool list.
  const ptc = scenarios['memory-together-ptc.yaml']
  assert.match(ptc, /^covers: \[MT-08\]$/m)
  assert.doesNotMatch(ptc, /^preset:/m, 'Alpha selects its PTC default without opening the legacy selector')
  assert.match(ptc, /^\s*- tool: run_code$/m)
  const offered = [...ptc.matchAll(/^\s*offered:([^\n]*)\n((?:[ \t]+-[^\n]*\n?)*)/gm)]
  assert.equal(offered.length, 3)
  for (const match of offered) {
    assert.equal(match[1].trim(), '')
    assert.deepEqual(match[2].split('\n').filter(Boolean).map(line => line.replace(/^\s*-\s*/, '')), ['run_code'])
  }
  for (const [index, step] of ptc.split(/^\s*- say:/m).slice(1).entries()) {
    const source = step.split(/^\s+tools:/m)[0].split('code: |')[1].split(/\n\s+files:/)[0]
    const code = source.split('\n').filter(line => /inspect\(result\)|await tools\.|^const result =|\}\)/.test(line)).join('\n')
    assert.match(code, index === 1 ? /await tools\.write\(/ : /await tools\.read\(/, 'each fixture actually calls the expected native file tool')
    assert.match(code, /inspect\(result\)/, 'native result, not a script literal, must be returned')
    assert.doesNotMatch(code, /Updated file|Piano practice notes\.|"Piano|Piano practice notes/, 'fixture cannot forge file content or native results')
  }
  assert.equal(ptc.includes('tools.memory_'), false)
  assert.match(scenarios['memory-together-standard.yaml'], /^preset: 传统模式$/m)
})

test('M-B invalid persisted switch blocks startup context and grants until explicit recovery',async t=>{
  const env=createHome(t)
  const store=new MemoryStore()
  seedMemory(store)
  const http=await startSettings(env)
  assert.equal((await http.post({action:'off'})).status,200)
  writeFileSync(memoryStatePath(),'{')
  const host=startRuntime(env)
  const agent=host.makeAgent({id:'state',preset:'standard',mode:'workspace-write'})
  await host.emitCreated(agent.agent)
  host.beginTurn(agent,1)
  assert.equal(!!memoryContext(await host.assemble(agent)),false)
  assert.deepEqual(host.sandbox.pluginRoots(agent.session),[])
  const space=await http.post({action:'space'})
  assert.equal(space.body.enabled,false)
  assert.equal(space.body.stateError,true)
  assert.equal(readFileSync(memoryStatePath(),'utf8'),'{')
  assert.equal((await http.post({action:'on'})).body.enabled,true)
  host.endTurn(agent,1)
  host.beginTurn(agent,2)
  assert.ok(memoryContext(await host.assemble(agent)))
  assert.deepEqual(host.sandbox.pluginRoots(agent.session),[canonicalRoot(store)])
})

for(const action of ['space','off','snapshot-list','snapshot-read','file','all','clear']) test('M-E broken header on restart permits '+action,async t=>{
  const env=createHome(t)
  const store=new MemoryStore()
  seedMemory(store)
  const s=new SnapshotStore({store})
  const {id,ok}=await s.capture()
  assert.ok(ok)
  const path='interests.md', target=join(store.root,path)
  const original=readFileSync(target,'utf8')
  writeFileSync(target,'broken header')
  const http=await startSettings(env)
  assert.equal(http.warnings.length,0)
  if(action==='file'||action==='all'){
    const result=await http.post({action:'snapshot-restore',id,...(action==='file'?{path}:{})})
    assert.equal(result.status,200,result.text)
    assert.equal(readFileSync(target,'utf8'),original)
    const backup=(await s.list()).items.find(m=>m.id!==id)
    assert.ok(backup)
    assert.equal((await s.read(backup.id,path)).content,'broken header')
    return
  }
  const result=await http.post({action,id,path})
  assert.equal(result.status,200,result.text)
  if(action==='space') assert.equal(result.body.memory.roots.length,9)
  if(action==='off') assert.equal(isMemoryEnabled(),false)
  if(action==='snapshot-list') assert.equal(result.body.items[0].id,id)
  if(action==='snapshot-read') assert.equal(result.body.content,original)
  if(action==='clear'){
    assert.equal(store.summary().totalChars,0)
    assert.deepEqual((await s.list()).items,[])
  }else assert.equal(readFileSync(target,'utf8'),'broken header')
})

test('off and on within one turn never repeat capture',async t=>{
  const env=createHome(t)
  const http=await startSettings(env), host=startRuntime(env)
  const agent=host.makeAgent({id:'same',preset:'standard',mode:'workspace-write'})
  await host.emitCreated(agent.agent)
  host.beginTurn(agent,1)
  assert.ok(memoryContext(await host.assemble(agent)))
  const locks=env.atomic.lockCalls.length
  assert.equal(locks,1)
  for(const action of ['off','on']) assert.equal((await http.post({action})).status,200)
  await host.assemble(agent)
  assert.equal(env.atomic.lockCalls.length,locks)
  host.endTurn(agent,1)
  host.beginTurn(agent,2)
  assert.ok(memoryContext(await host.assemble(agent)))
  assert.equal(env.atomic.lockCalls.length,locks+1)
})

test('settings exposes nonblank topics even before the model refreshes a default description',async t=>{
  const env=createHome(t),store=new MemoryStore()
  store.ensure()
  await fs.appendFile(join(store.root,'identity.md'),'actual body')
  writeChild(store.root,'interests/hobby.md','piano')
  const http=await startSettings(env)
  const result=await http.post({action:'space'})
  for(const name of ['identity.md','interests.md']){
    assert.equal(result.body.memory.roots.find(r=>r.path===name).hasContent,true)
  }
})
