// Host-contract tests for the Memory Together runtime plugin.
//
// The real runtime, MemoryStore and SnapshotStore run against a temporary
// DSH_HOME. A small fake of the RC.2 Host mirrors the pieces the runtime
// is allowed to use:
//   - ctx.sandboxPolicy.resolve({ session }) and
//     ctx.sandboxPolicy.registerWritableRoot(session, directory);
//   - the scoped `system-prompt/assemble` waterfall, whose context carries
//     `agent` (and the agent's session);
//   - `session/event` turn boundaries and `agent/disposed` / `session/disposed`;
//   - `systemPrompt.context` providers plus `refreshContext` under runtime
//     context suppression.
//
// `@deepseek-ai/dsh-atomic-write` is replaced by a faithful tiny file-lock /
// atomic-write stub so the real SnapshotStore can run. No real DSH process,
// model, or user memory directory is used.

import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path, { dirname, join } from 'node:path'
import { assertSingleRawCollection, trackFileAccess } from './tests/helpers/file-access.mjs'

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

const runtime = await import('./runtime.mjs')
const {
  MemoryStore,
  ROOTS,
  memoryFilesDirectory,
  isMemoryEnabled,
  setMemoryEnabled,
  memoryEvents,
} = await import('./memory-store.mjs')
const { MemoryMutationGate, SnapshotStore } = await import('./snapshots.mjs')

const OFFICIAL_PRESETS = ['standard', 'chat', 'ptc', 'minimal', 'cordis']
const CONTEXT_NAME = 'memory-together'
const GUIDANCE = readFileSync(new URL('./guidance.md', import.meta.url), 'utf8')
  .replaceAll('\r\n', '\n')
  .trim()
const ROOT_NAME = 'Interests and desires'
const DESC_V1 = 'Learning piano; weekly lesson on Wednesday.'
const DESC_V2 = 'Piano practice, music theory, and Chopin. ' + '🎹'.repeat(201)
const BODY_V1 = 'ROOT_BODY_SENTINEL_ALPHA Learning piano, with a weekly lesson on Wednesday.'
const BODY_V2 = 'ROOT_BODY_SENTINEL_GAMMA Piano and music theory.'
const CHILD_V1 = 'CHILD_BODY_SENTINEL_BETA Chopin nocturnes.'
const CHILD_V2 = 'CHILD_BODY_SENTINEL_DELTA Practices every evening.'
const canonicalRoot = store => realpathSync.native(store.root)

const NATIVE_TOOLS = {
  standard: ['read', 'write', 'edit', 'apply_patch', 'glob', 'grep', 'bash', 'web_search', 'web_fetch'],
  chat: ['web_search', 'web_fetch', 'cua_run_code'],
  ptc: ['run_code'],
  minimal: ['bash', 'read_file', 'write_file'],
  cordis: ['read', 'write', 'edit', 'apply_patch', 'glob', 'grep', 'cua_run_code'],
}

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

function mentionsDirectory(text, directory) {
  const json = JSON.stringify(directory)
  const variants = [
    directory,
    directory.replaceAll('\\', '/'),
    json.slice(1, -1),
  ]
  return variants.some(value => text.includes(value))
}

function memoryContext(assembly) {
  const matches = assembly.contexts.filter(context => context.name === CONTEXT_NAME)
  assert.ok(matches.length <= 1, 'the memory context must be unique within one assembly')
  const context = matches[0]
  // DSH drops empty contexts at render time. A registered required provider
  // may leave an empty placeholder during a paused turn; that is not an
  // injected memory context.
  return context && typeof context.text === 'string' && context.text.length > 0 ? context : undefined
}

function assertMemoryContext(assembly, store, { roots = store.summary().roots, description, absent = [] } = {}) {
  const context = memoryContext(assembly)
  assert.ok(context, 'memory-together context must be present')
  assert.equal(typeof context.text, 'string')
  const text = context.text

  assert.ok(path.isAbsolute(store.root), 'the memory directory must be absolute')
  assert.ok(text.includes(GUIDANCE), 'the English guidance from guidance.md must be injected')
  const physicalDirectory = canonicalRoot(store)
  assert.ok(mentionsDirectory(text, physicalDirectory), `the absolute memory directory must be injected: ${physicalDirectory}`)
  assert.equal(roots.length, ROOTS.length)
  for (const root of roots) {
    assert.ok(text.includes(root.path), `missing root path ${root.path}`)
    assert.ok(text.includes(root.name), `missing root title ${root.name}`)
    assert.ok(text.includes(root.description), `missing root description ${root.description}`)
  }
  if (description !== undefined) assert.ok(text.includes(description), `missing description ${description}`)
  for (const piece of absent) assert.equal(text.includes(piece), false, `must not include ${piece}`)
  assert.equal(text.includes('memory_recall'), false, 'the prompt must not mention the removed memory_recall tool')
  assert.equal(text.includes('memory_write'), false, 'the prompt must not mention the removed memory_write tool')
  assert.equal(text.includes(path.join(store.dataDir, 'snapshots')), false, 'snapshots must not be injected')
  return text
}

function assertNativeUntouched(agent, expectedTools) {
  assert.deepEqual(agent.toolCalls.register, [], 'the runtime must not register dedicated tools')
  assert.deepEqual(agent.toolCalls.setRoot, [], 'the runtime must not replace or wrap an Agent tool root')
  assert.equal(agent.rootInstalled(), false)
  assert.deepEqual(agent.toolNames(), [...expectedTools].sort())
}

function createRuntimeHost(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'memory-together-runtime-')))
  const workspace = join(home, 'workspace')
  mkdirSync(workspace, { recursive: true })
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home

  const previousAtomic = globalThis.__memoryTogetherAtomic
  const atomic = {
    lockCalls: [],
    writes: [],
    holdNextLock: null,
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
      const held = atomic.holdNextLock
      if (held) {
        atomic.holdNextLock = null
        await held
      }
      return operation()
    },
  }

  const handlers = new Map()
  const effects = []
  const warnings = []
  const liveAgents = new Map()
  const liveSessions = new WeakSet()
  const modeBySession = new WeakMap()
  const presetByContext = new WeakMap()
  const presetBySession = new WeakMap()
  const registrations = new WeakMap()
  const registerCalls = []
  const jobListeners = new Set()
  const killedJobs = []
  const globalPromptContexts = new Map()
  let runtimeContextSuppressed = false
  let hostDisposed = false
  let restored = false

  const removeHandler = (event, fn) => {
    const list = handlers.get(event)
    if (!list) return
    const index = list.indexOf(fn)
    if (index >= 0) list.splice(index, 1)
    if (list.length === 0) handlers.delete(event)
  }

  const addRegistration = (session, directory, external) => {
    assert.equal(typeof directory, 'string')
    assert.ok(path.isAbsolute(directory), `writable root must be absolute: ${directory}`)
    assert.equal(directory.includes('\0'), false)
    assert.ok(liveSessions.has(session), 'a grant requires the exact live Session object')
    const token = Symbol(directory)
    let map = registrations.get(session)
    if (!map) {
      map = new Map()
      registrations.set(session, map)
    }
    const entry = { directory, external, disposed: false }
    map.set(token, entry)
    let live = true
    return () => {
      if (!live) return
      live = false
      entry.disposed = true
      const current = registrations.get(session)
      if (!current) return
      current.delete(token)
      if (current.size === 0) registrations.delete(session)
    }
  }

  const entriesFor = session => [...(registrations.get(session)?.values() ?? [])]
  const fsService = {
    async resolve(value) {
      return { path: realpathSync.native(path.resolve(value)) }
    },
    contains(parent, child) {
      if (typeof parent?.path !== 'string' || typeof child?.path !== 'string') return false
      const relative = path.relative(parent.path, child.path)
      return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
    },
  }
  const sandboxPolicy = {
    resolve(request = {}) {
      const session = request.session
      const mode = request.mode ?? (session ? modeBySession.get(session) : undefined) ?? 'read-only'
      const extra = session ? [...new Set(entriesFor(session).map(entry => entry.directory))] : []
      return {
        mode,
        workspaceRoot: workspace,
        ...(extra.length > 0 ? { additionalWritableRoots: extra } : {}),
        ...(session ? { sessionId: session.id } : {}),
      }
    },
    registerWritableRoot(session, directory) {
      const call = { session, directory, disposed: false }
      registerCalls.push(call)
      const dispose = addRegistration(session, directory, false)
      return () => {
        call.disposed = true
        dispose()
      }
    },
  }
  const jobs = {
    events: {
      subscribe(_filter, listener) {
        jobListeners.add(listener)
        return () => jobListeners.delete(listener)
      },
    },
    kill(id, owner, reason) {
      killedJobs.push({ id, owner, reason })
      return 'requested'
    },
  }

  const systemPrompt = {
    context(definition) {
      if (globalPromptContexts.has(definition.name)) {
        throw new Error(`duplicate prompt context ${definition.name}`)
      }
      globalPromptContexts.set(definition.name, definition)
      return ctx.effect(() => () => {
        if (globalPromptContexts.get(definition.name) === definition) globalPromptContexts.delete(definition.name)
      })
    },
    variable() {
      return () => {}
    },
    suppressRuntimeContext() {
      runtimeContextSuppressed = true
      return ctx.effect(() => () => {
        runtimeContextSuppressed = false
      })
    },
  }

  const ctx = {
    logger: {
      warn(...args) {
        warnings.push(args.map(value => value instanceof Error ? value.message : String(value)).join(' '))
      },
      info() {},
      debug() {},
      error(...args) {
        warnings.push(args.map(value => value instanceof Error ? value.message : String(value)).join(' '))
      },
    },
    sandboxPolicy,
    jobs,
    fs: fsService,
    systemPrompt,
    agents: { get: id => liveAgents.get(id) },
    agentPresets: {
      composedPreset: agentCtx => presetByContext.get(agentCtx),
      presetForSession: session => presetBySession.get(session) ?? null,
    },
    get(name) {
      if (name === 'sandboxPolicy') return sandboxPolicy
      if (name === 'systemPrompt') return systemPrompt
      if (name === 'jobs') return jobs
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
    if (hostDisposed) return
    hostDisposed = true
    for (const fn of [...(handlers.get('dispose') ?? [])]) {
      try {
        fn()
      } catch (error) {
        warnings.push(error instanceof Error ? error.message : String(error))
      }
    }
    for (const stop of effects.splice(0).reverse()) stop()
    handlers.clear()
    jobListeners.clear()
  }

  const restore = () => {
    disposeHost()
    if (restored) return
    restored = true
    try {
      if (previousHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousHome
      if (previousAtomic === undefined) delete globalThis.__memoryTogetherAtomic
      else globalThis.__memoryTogetherAtomic = previousAtomic
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }
  t.after(restore)

  const emit = (event, ...args) => {
    for (const fn of [...(handlers.get(event) ?? [])]) fn(...args)
  }

  const resolvePromptContext = (definition, agentState, signal) => ({
    name: definition.name,
    text: typeof definition.text === 'function'
      ? definition.text({ agent: agentState.agent, signal })
      : definition.text,
    ...(definition.interpolate !== undefined ? { interpolate: definition.interpolate } : {}),
  })

  const h = {
    home,
    workspace,
    ctx,
    handlers,
    warnings,
    atomic,
    killedJobs,
    sandbox: {
      resolve: request => sandboxPolicy.resolve(request),
      calls: registerCalls,
      callsFor: session => registerCalls.filter(call => call.session === session),
      activeRoots: session => [...new Set(entriesFor(session).map(entry => entry.directory))].sort(),
      pluginRoots: session => [...new Set(entriesFor(session).filter(entry => !entry.external).map(entry => entry.directory))].sort(),
      activePluginCount: session => entriesFor(session).filter(entry => !entry.external).length,
      grantExternal(session, directory) {
        return addRegistration(session, directory, true)
      },
    },
    disposeHost,
    restore,
    holdNextSnapshotLock() {
      let release
      const promise = new Promise(resolve => { release = resolve })
      atomic.holdNextLock = promise
      return {
        release() {
          if (atomic.holdNextLock === promise) atomic.holdNextLock = null
          release()
        },
      }
    },
    failNextSnapshotWrite() {
      atomic.failNextManifestWrite += 1
    },
    suppressRuntimeContext(value = true) {
      runtimeContextSuppressed = value === true
    },
    async start(config) {
      await runtime.apply(ctx, config ?? {})
    },
    runTool(exec, body) {
      const waterfall = [...(handlers.get('tools/execute') ?? [])]
      let index = 0
      const dispatch = () => {
        const fn = waterfall[index++]
        if (!fn) return Promise.resolve(body())
        let called = false
        return Promise.resolve().then(() => fn(exec, () => {
          if (called) throw new Error('next() called multiple times')
          called = true
          return dispatch()
        }))
      }
      return dispatch()
    },
    emitIntent(event, target, actor) {
      const waterfall = [...(handlers.get(event) ?? [])]
      let index = 0
      const dispatch = () => {
        const fn = waterfall[index++]
        if (!fn) return Promise.resolve(undefined)
        let called = false
        return Promise.resolve().then(() => fn(target, actor, () => {
          if (called) throw new Error('next() called multiple times')
          called = true
          return dispatch()
        }))
      }
      return dispatch()
    },
    emitJob(type, job) {
      for (const listener of [...jobListeners]) listener({ type, job })
    },
    makeAgent({ id = 's1', preset = 'standard', mode = 'workspace-write', nativeTools } = {}) {
      const session = { id, header: { cwd: workspace } }
      liveSessions.add(session)
      modeBySession.set(session, mode)
      const hostToolNames = nativeTools ?? NATIVE_TOOLS[preset] ?? NATIVE_TOOLS.standard
      const hostTools = new Map(hostToolNames.map(name => [name, { name, native: true }]))
      const registeredTools = new Map()
      const promptContexts = new Map()
      const scopeStops = []
      const toolCalls = { register: [], setRoot: [] }
      let rootRegistry = null
      let scopeDisposed = false
      let sequence = 0
      const toolService = {
        register(tool) {
          toolCalls.register.push(tool)
          if (registeredTools.has(tool.name)) throw new Error(`duplicate tool ${tool.name}`)
          registeredTools.set(tool.name, tool)
          let live = true
          return () => {
            if (!live) return
            live = false
            if (registeredTools.get(tool.name) === tool) registeredTools.delete(tool.name)
          }
        },
        setRoot(registry) {
          toolCalls.setRoot.push(registry)
          const previous = rootRegistry
          rootRegistry = registry
          let live = true
          return () => {
            if (!live) return
            live = false
            if (rootRegistry === registry) rootRegistry = previous
          }
        },
        get(name, scope) {
          if (rootRegistry) return rootRegistry.get(name, scope)
          return registeredTools.get(name) ?? hostTools.get(name)
        },
        getAll(scope) {
          if (rootRegistry) return rootRegistry.getAll(scope)
          return [...hostTools.values(), ...registeredTools.values()]
        },
      }
      const agentCtx = {
        tools: toolService,
        systemPrompt: {
          context(definition) {
            if (promptContexts.has(definition.name)) {
              throw new Error(`duplicate prompt context ${definition.name}`)
            }
            promptContexts.set(definition.name, definition)
            return agentCtx.effect(() => () => {
              if (promptContexts.get(definition.name) === definition) promptContexts.delete(definition.name)
            })
          },
          suppressRuntimeContext() {
            runtimeContextSuppressed = true
            return agentCtx.effect(() => () => {
              runtimeContextSuppressed = false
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
      const agent = { id, session, ctx: agentCtx }
      liveAgents.set(id, agent)
      presetByContext.set(agentCtx, preset)
      presetBySession.set(session, preset)
      const state = {
        agent,
        session,
        ctx: agentCtx,
        toolService,
        promptContexts,
        hostTools,
        toolCalls,
        scopeStops,
        toolNames: () => toolService.getAll().map(tool => tool.name).sort(),
        rootInstalled: () => rootRegistry !== null,
        scopeDisposed: () => scopeDisposed,
        nextSeq: () => ++sequence,
      }
      return state
    },
    async emitCreated(agentState, extra = {}) {
      for (const fn of [...(handlers.get('agent/created') ?? [])]) {
        await fn({ agent: agentState.agent, source: 'startup', signal: new AbortController().signal, ...extra })
      }
    },
    emitStatus(agentState, status = 'running') {
      emit('agent/status', { agent: agentState.agent, status })
    },
    selectPreset(agentState, preset) {
      presetByContext.set(agentState.agent.ctx, preset)
      presetBySession.set(agentState.session, preset)
      emit('agent-preset/selected', agentState.agent.id, preset)
    },
    beginTurn(agentState, turn = 1) {
      const event = { type: 'turn/start', seq: agentState.nextSeq(), time: Date.now(), data: { turn } }
      emit('session/event', agentState.session, event)
    },
    endTurn(agentState, turn = 1) {
      const event = { type: 'turn/end', seq: agentState.nextSeq(), time: Date.now(), data: { turn, reason: { kind: 'completed' } } }
      emit('session/event', agentState.session, event)
    },
    emitAgentDisposed(agentState) {
      if (liveAgents.get(agentState.agent.id) === agentState.agent) liveAgents.delete(agentState.agent.id)
      liveSessions.delete(agentState.session)
      for (const stop of agentState.scopeStops.splice(0).reverse()) stop()
      emit('agent/disposed', { agent: agentState.agent })
    },
    emitSessionDisposed(session) {
      liveSessions.delete(session)
      emit('session/disposed', session)
    },
    async assemble(agentState, { signal = new AbortController().signal, extraContexts = [] } = {}) {
      const contextBase = { agent: agentState.agent, signal }
      const providers = new Map([...globalPromptContexts, ...agentState.promptContexts])
      const contexts = [
        { name: 'native-directory', text: `Working directory: ${workspace}`, interpolate: false },
        ...[...providers.entries()]
          .filter(([, definition]) => !runtimeContextSuppressed || definition.required === true)
          .sort((a, b) => (a[1].order ?? 500) - (b[1].order ?? 500))
          .map(([, definition]) => resolvePromptContext(definition, agentState, signal)),
        ...extraContexts,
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
        return Promise.resolve(fn(assembly, contextBase, next))
      }
      const presented = await dispatch()
      const result = presented ?? assembly
      return {
        sections: result.sections ?? assembly.sections,
        contexts: result.contexts ?? assembly.contexts,
        variables: result.variables ?? {},
        tools: agentState.toolService.getAll().map(tool => ({ name: tool.name })),
      }
    },
    refreshContext(assembly, agentState, { signal = new AbortController().signal } = {}) {
      const providers = new Map([...globalPromptContexts, ...agentState.promptContexts])
      const contexts = []
      for (const accepted of assembly.contexts) {
        const provider = providers.get(accepted.name)
        if (runtimeContextSuppressed && provider?.required !== true) continue
        contexts.push(provider === undefined ? accepted : resolvePromptContext(provider, agentState, signal))
      }
      for (const [name, provider] of providers) {
        if (provider.required !== true || contexts.some(context => context.name === name)) continue
        contexts.push(resolvePromptContext(provider, agentState, signal))
      }
      return { ...assembly, contexts }
    },
  }

  return h
}

function seedMemory(store) {
  store.ensure()
  writeRoot(store.root, 'interests.md', { name: ROOT_NAME, description: DESC_V1, body: BODY_V1 })
  writeChild(store.root, 'interests/piano.md', CHILD_V1)
  return store.summary().roots
}

// ---------------------------------------------------------------------------
// Native tools and chat neutrality
// ---------------------------------------------------------------------------

test('native tool systems stay untouched for every preset; chat gets no deferred setRoot special case', async t => {
  const h = createRuntimeHost(t)
  const store = new MemoryStore()
  const roots = seedMemory(store)
  await h.start()

  for (const preset of OFFICIAL_PRESETS) {
    const agent = h.makeAgent({ id: `preset-${preset}`, preset })
    const nativeTools = agent.toolNames()
    await h.emitCreated(agent.agent)
    h.beginTurn(agent, 1)
    const assembly = await h.assemble(agent)

    assertMemoryContext(assembly, store, { roots, description: DESC_V1, absent: [BODY_V1, CHILD_V1] })
    assertNativeUntouched(agent, nativeTools)
    assert.equal(assembly.tools.some(tool => tool.name === 'memory_recall' || tool.name === 'memory_write'), false)

    if (preset === 'chat') {
      // Chat receives memory context at assembly without first entering
      // agent/status:running and without a filtered or replacement tool root.
      assert.equal(agent.toolCalls.setRoot.length, 0)
      assert.equal(agent.toolCalls.register.length, 0)
      h.emitStatus(agent, 'running')
      assertNativeUntouched(agent, nativeTools)
      const afterStatus = await h.assemble(agent)
      assertMemoryContext(afterStatus, store, { roots, description: DESC_V1, absent: [BODY_V1, CHILD_V1] })
    }
    h.endTurn(agent, 1)
  }

  const custom = h.makeAgent({ id: 'preset-custom', preset: 'custom', mode: 'workspace-write' })
  h.beginTurn(custom, 1)
  const skipped = await h.assemble(custom)
  assert.equal(memoryContext(skipped), undefined)
  assert.deepEqual(h.sandbox.pluginRoots(custom.session), [])

  h.selectPreset(custom, 'standard')
  const allowed = await h.assemble(custom)
  assertMemoryContext(allowed, store, { roots, description: DESC_V1, absent: [BODY_V1, CHILD_V1] })
  assert.deepEqual(h.sandbox.pluginRoots(custom.session), [canonicalRoot(store)])

  h.selectPreset(custom, 'custom')
  const removed = await h.assemble(custom)
  assert.equal(memoryContext(removed), undefined)
  assert.deepEqual(h.sandbox.pluginRoots(custom.session), [])
  h.endTurn(custom, 1)
  assert.equal(h.warnings.length, 0)
})

// ---------------------------------------------------------------------------
// Per-turn snapshot check, prompt injection, reuse and refresh
// ---------------------------------------------------------------------------

test('first assembly awaits snapshot capture, injects guidance + absolute directory + index without bodies, reuses the turn, and refreshes on the next turn', async t => {
  const h = createRuntimeHost(t)
  const store = new MemoryStore()
  const rootsV1 = seedMemory(store)
  await h.start()

  const agent = h.makeAgent({ id: 's-main', preset: 'standard', mode: 'workspace-write' })
  const nativeTools = agent.toolNames()
  await h.emitCreated(agent.agent)
  h.beginTurn(agent, 1)

  const gate = h.holdNextSnapshotLock()
  let settled = false
  const pending = h.assemble(agent).then(value => {
    settled = true
    return value
  })
  await new Promise(resolve => setImmediate(resolve))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, false, 'prompt assembly must wait for the snapshot check before returning')
  assert.equal(snapshotManifests(store).length, 0)

  gate.release()
  const first = await pending
  assert.equal(settled, true)
  assert.equal(snapshotManifests(store).length, 1)
  const locksAfterFirst = h.atomic.lockCalls.length
  assert.equal(locksAfterFirst, 1)
  assertNativeUntouched(agent, nativeTools)
  assert.equal(first.contexts.find(context => context.name === 'native-directory').text, `Working directory: ${h.workspace}`)
  assert.equal(first.sections[0].text, 'Native system prompt.')
  const textV1 = assertMemoryContext(first, store, {
    roots: rootsV1,
    description: DESC_V1,
    absent: [DESC_V2, BODY_V1, BODY_V2, CHILD_V1, CHILD_V2, 'interests/piano.md'],
  })
  assert.match(textV1, /conversation and index to decide what to look up and when to stop/i)
  assert.match(textV1, /check across topics as needed, including notes without summaries/i)
  assert.match(textV1, /read only what the task requires/i)
  assert.match(textV1, /if accounts conflict, explain both and ask which is current/i)
  assert.doesNotMatch(textV1, /start with the index|single closest|topic first|do not search or read further|stop as soon as/i)
  assert.deepEqual(h.sandbox.pluginRoots(agent.session), [canonicalRoot(store)])
  assert.equal(h.sandbox.activePluginCount(agent.session), 1)

  // A native file edit later in the same turn must not re-check the snapshot
  // or refresh the injected index; this turn reuses its prepared result.
  writeRoot(store.root, 'interests.md', { name: ROOT_NAME, description: DESC_V2, body: BODY_V2 })
  writeChild(store.root, 'interests/piano.md', CHILD_V2)
  const rootsV2 = store.summary().roots

  const second = await h.assemble(agent)
  const textV1Again = assertMemoryContext(second, store, {
    roots: rootsV1,
    description: DESC_V1,
    absent: [DESC_V2, BODY_V2, CHILD_V2, 'interests/piano.md'],
  })
  assert.equal(textV1Again, textV1)
  assert.equal(snapshotManifests(store).length, 1)
  assert.equal(h.atomic.lockCalls.length, locksAfterFirst)
  assertNativeUntouched(agent, nativeTools)
  assert.equal(h.sandbox.activePluginCount(agent.session), 1)

  // The next turn checks a fresh snapshot and refreshes the index.
  h.endTurn(agent, 1)
  h.beginTurn(agent, 2)
  const third = await h.assemble(agent)
  const textV2 = assertMemoryContext(third, store, {
    roots: rootsV2,
    description: DESC_V2,
    absent: [DESC_V1, BODY_V1, BODY_V2, CHILD_V1, CHILD_V2, 'interests/piano.md'],
  })
  assert.notEqual(textV2, textV1)
  assert.equal(snapshotManifests(store).length, 2)
  assert.equal(h.atomic.lockCalls.length, locksAfterFirst + 1)
  assert.equal(h.sandbox.activePluginCount(agent.session), 1)
  assert.deepEqual(h.sandbox.pluginRoots(agent.session), [canonicalRoot(store)])
  assertNativeUntouched(agent, nativeTools)

  // An unchanged turn still checks, but SnapshotStore deduplicates the manifest.
  h.endTurn(agent, 2)
  h.beginTurn(agent, 3)
  const fourth = await h.assemble(agent)
  assertMemoryContext(fourth, store, { roots: rootsV2, description: DESC_V2, absent: [DESC_V1, BODY_V2, CHILD_V2] })
  assert.equal(snapshotManifests(store).length, 2)
  assert.equal(h.warnings.length, 0)
})

test('PTC nested writes hold the snapshot gate only for the inner execution and respect session grants', async t => {
  const h = createRuntimeHost(t)
  const store = new MemoryStore()
  seedMemory(store)
  await h.start()
  const writable = h.makeAgent({ id: 'nested-ptc', preset: 'ptc', mode: 'workspace-write' })
  const readonly = h.makeAgent({ id: 'nested-readonly', preset: 'ptc', mode: 'read-only' })
  for (const current of [writable, readonly]) {
    await h.emitCreated(current.agent)
    h.beginTurn(current, 1)
    await h.assemble(current)
    assertNativeUntouched(current, ['run_code'])
  }
  const target = await h.ctx.fs.resolve(join(store.root, 'interests.md'))
  const parent = { token: Symbol('program'), name: 'run_code', agent: writable.agent }
  const snapshots = new SnapshotStore({ store })
  await h.runTool(parent, async () => {
    assert.deepEqual(h.sandbox.pluginRoots(writable.session), [canonicalRoot(store)])
    assert.deepEqual(h.sandbox.pluginRoots(readonly.session), [])
    for (const name of ['write', 'edit']) {
      const child = { name, token: Symbol(name), agent: parent.agent, parent: { token: parent.token } }
      await h.runTool(child, async () => {
        await h.emitIntent(`fs/${name}-intent`, target, child)
        assert.equal((await snapshots.capture()).error, 'busy')
      })
      assert.equal((await snapshots.capture()).ok, true)
    }
    setMemoryEnabled(false)
    assert.deepEqual(h.sandbox.pluginRoots(writable.session), [])
  })
  h.emitAgentDisposed(writable)
  assert.deepEqual(h.sandbox.pluginRoots(writable.session), [])
})

test('an omitted summary returns on the next turn when another topic frees space', async t => {
  const h = createRuntimeHost(t)
  const store = new MemoryStore()
  store.ensure()
  const long = 'Project A ' + '🌍'.repeat(1600)
  const short = 'Project B ' + '字'.repeat(1400)
  writeRoot(store.root, 'activities.md', { name: 'Projects', description: long, body: 'PRIVATE_BODY' })
  writeRoot(store.root, 'values.md', { name: 'Values', description: short, body: 'OTHER_BODY' })
  const original = readFileSync(join(store.root, 'activities.md'), 'utf8')
  await h.start()
  const agent = h.makeAgent({ id: 'budget-refresh', preset: 'standard', mode: 'workspace-write' })
  await h.emitCreated(agent.agent)
  h.beginTurn(agent, 1)
  const first = memoryContext(await h.assemble(agent)).text
  assert.ok(first.includes(short))
  assert.match(first, /\[Projects\]\(activities\.md\) \[Has notes\]/)
  assert.doesNotMatch(first, /Project A|🌍|PRIVATE_BODY|OTHER_BODY/)

  writeRoot(store.root, 'values.md', { name: 'Values', description: 'Concise', body: 'OTHER_BODY' })
  h.endTurn(agent, 1)
  h.beginTurn(agent, 2)
  const next = memoryContext(await h.assemble(agent)).text
  assert.ok(next.includes(long))
  assert.match(next, /Concise/)
  assert.doesNotMatch(next, /Project B|PRIVATE_BODY|OTHER_BODY/)
  assert.equal(readFileSync(join(store.root, 'activities.md'), 'utf8'), original)
})

test('expanding root bodies and child files leaves the complete memory context text and size unchanged', async t => {
  const h = createRuntimeHost(t)
  const store = new MemoryStore()
  store.ensure()
  const fixedRoots = ROOTS.map((root, index) => ({
    path: root.path,
    name: root.name,
    description: `Fixed summary ${index + 1}.`,
  }))
  for (const root of ROOTS.slice(0, 6)) writeChild(store.root, root.path.slice(0, -3) + '/seed.md', 'seed')
  for (const root of fixedRoots) writeRoot(store.root, root.path, { ...root, body: '' })
  await h.start()

  const agent = h.makeAgent({ id: 's-stable-context', preset: 'standard', mode: 'workspace-write' })
  await h.emitCreated(agent.agent)
  h.beginTurn(agent, 1)
  const beforeText = assertMemoryContext(await h.assemble(agent), store, { roots: fixedRoots })
  const before = {
    index: store.readIndex(),
    text: beforeText,
    codePoints: [...beforeText].length,
    utf8Bytes: Buffer.byteLength(beforeText, 'utf8'),
  }

  for (const [index, root] of fixedRoots.entries()) {
    writeRoot(store.root, root.path, {
      ...root,
      body: `ROOT_BODY_SENTINEL_${index} ${'记'.repeat(2000)}`,
    })
  }
  const childFiles = ROOTS.slice(0, 6).flatMap((root, index) => (
    ['a', 'b'].map(suffix => ({
      path: `${root.path.slice(0, -3)}/detail/${String(index).padStart(2, '0')}-${suffix}.md`,
      content: `CHILD_BODY_SENTINEL_${index}_${suffix} ${'子'.repeat(400)}`,
    }))
  ))
  for (const file of childFiles) writeChild(store.root, file.path, file.content)

  h.endTurn(agent, 1)
  h.beginTurn(agent, 2)
  const afterText = assertMemoryContext(await h.assemble(agent), store, { roots: fixedRoots })
  assert.equal(store.readIndex(), before.index)
  assert.equal(afterText, before.text)
  assert.equal([...afterText].length, before.codePoints)
  assert.equal(Buffer.byteLength(afterText, 'utf8'), before.utf8Bytes)
  assert.equal(afterText.includes('ROOT_BODY_SENTINEL_'), false)
  assert.equal(afterText.includes('CHILD_BODY_SENTINEL_'), false)
  for (const file of childFiles) assert.equal(afterText.includes(file.path), false)
  assert.deepEqual(store.summary().roots, fixedRoots)
  assert.equal(h.warnings.length, 0)
})

// ---------------------------------------------------------------------------
// Runtime-context suppression and refreshContext
// ---------------------------------------------------------------------------

test('memory context survives refreshContext when runtime context suppression is enabled', async t => {
  const h = createRuntimeHost(t)
  const store = new MemoryStore()
  const roots = seedMemory(store)
  // A normal optional context must still be dropped by suppression; this
  // checks that the fake Host mirrors DSH refreshContext rather than merely
  // preserving every context.
  h.ctx.systemPrompt.context({ name: 'optional-native', order: 20, text: 'Optional native context.' })
  h.suppressRuntimeContext(true)
  await h.start()

  const agent = h.makeAgent({ id: 's-suppressed', preset: 'standard', mode: 'workspace-write' })
  await h.emitCreated(agent.agent)
  h.beginTurn(agent, 1)

  const assembled = await h.assemble(agent)
  assert.equal(assembled.contexts.some(context => context.name === 'optional-native'), false)
  assertMemoryContext(assembled, store, { roots, description: DESC_V1, absent: [BODY_V1, CHILD_V1] })

  const refreshed = h.refreshContext(assembled, agent)
  assert.equal(refreshed.contexts.some(context => context.name === 'optional-native'), false)
  assertMemoryContext(refreshed, store, { roots, description: DESC_V1, absent: [BODY_V1, CHILD_V1] })
})

// ---------------------------------------------------------------------------
// Snapshot failure pauses this turn and retries next turn
// ---------------------------------------------------------------------------

test('snapshot failure suppresses injection and the plugin grant for the whole turn, conversation continues, and the next turn recovers', async t => {
  const h = createRuntimeHost(t)
  const store = new MemoryStore()
  const rootsV1 = seedMemory(store)
  await h.start()

  const agent = h.makeAgent({ id: 's-failure', preset: 'standard', mode: 'workspace-write' })
  const nativeTools = agent.toolNames()
  await h.emitCreated(agent.agent)
  h.beginTurn(agent, 1)
  const first = await h.assemble(agent)
  assertMemoryContext(first, store, { roots: rootsV1, description: DESC_V1, absent: [BODY_V1, CHILD_V1] })
  assert.deepEqual(h.sandbox.pluginRoots(agent.session), [canonicalRoot(store)])

  const extraDirectory = join(h.home, 'existing-extra-permission')
  mkdirSync(extraDirectory, { recursive: true })
  const disposeExternal = h.sandbox.grantExternal(agent.session, extraDirectory)

  writeRoot(store.root, 'interests.md', { name: ROOT_NAME, description: DESC_V2, body: BODY_V2 })
  const rootsV2 = store.summary().roots
  h.endTurn(agent, 1)

  h.failNextSnapshotWrite()
  h.beginTurn(agent, 2)
  const failed = await h.assemble(agent)
  assert.equal(memoryContext(failed), undefined, 'a failed snapshot must omit memory injection for this turn')
  assert.equal(failed.contexts.find(context => context.name === 'native-directory').text, `Working directory: ${h.workspace}`)
  assert.equal(failed.sections[0].text, 'Native system prompt.')
  assert.deepEqual(h.sandbox.pluginRoots(agent.session), [], 'the plugin grant must be paused when the snapshot fails')
  assert.deepEqual(h.sandbox.activeRoots(agent.session), [extraDirectory], 'unrelated grants must remain effective')
  assert.equal(snapshotManifests(store).length, 1)
  assertNativeUntouched(agent, nativeTools)

  // Even after the underlying write failure clears, this turn stays paused.
  const secondAttempt = await h.assemble(agent)
  assert.equal(memoryContext(secondAttempt), undefined)
  assert.deepEqual(h.sandbox.pluginRoots(agent.session), [])
  assert.equal(snapshotManifests(store).length, 1)
  assert.equal(secondAttempt.sections[0].text, 'Native system prompt.')
  assertNativeUntouched(agent, nativeTools)

  h.endTurn(agent, 2)
  h.beginTurn(agent, 3)
  const recovered = await h.assemble(agent)
  assertMemoryContext(recovered, store, {
    roots: rootsV2,
    description: DESC_V2,
    absent: [DESC_V1, BODY_V1, BODY_V2, CHILD_V1, CHILD_V2],
  })
  assert.deepEqual(h.sandbox.pluginRoots(agent.session), [canonicalRoot(store)])
  assert.deepEqual(new Set(h.sandbox.activeRoots(agent.session)), new Set([extraDirectory, canonicalRoot(store)]))
  assert.equal(snapshotManifests(store).length, 2)
  assertNativeUntouched(agent, nativeTools)
  disposeExternal()
})

test('native memory writes and snapshot maintenance exclude each other in both directions', async t => {
  const h = createRuntimeHost(t)
  const store = new MemoryStore()
  seedMemory(store)
  await h.start()

  const agent = h.makeAgent({ id: 's-native-write', preset: 'standard', mode: 'workspace-write' })
  await h.emitCreated(agent.agent)
  h.beginTurn(agent, 1)
  await h.assemble(agent)
  const target = await h.ctx.fs.resolve(join(store.root, 'interests.md'))

  let enteredWrite
  let releaseWrite
  const writeEntered = new Promise(resolve => { enteredWrite = resolve })
  const writeHeld = new Promise(resolve => { releaseWrite = resolve })
  const writer = { token: Symbol('native-write'), host: undefined, agent: agent.agent }
  const tool = h.runTool(writer, async () => {
    await h.emitIntent('fs/write-intent', target, writer)
    enteredWrite()
    await writeHeld
    return { ok: true }
  })
  await writeEntered

  const blocked = await new SnapshotStore({ store }).capture()
  assert.equal(blocked.error, 'busy')
  releaseWrite()
  await tool
  const afterWrite = await new SnapshotStore({ store }).capture()
  assert.equal(afterWrite.ok, true)

  let releaseMaintenance
  const maintenance = new MemoryMutationGate({
    fileOps: { withFileLock: async (_path, operation) => operation() },
  })
  const held = maintenance.run(() => new Promise(resolve => { releaseMaintenance = resolve }))
  let wrote = false
  const blockedWriter = { token: Symbol('blocked-write'), host: undefined, agent: agent.agent }
  await assert.rejects(
    h.runTool(blockedWriter, async () => {
      await h.emitIntent('fs/edit-intent', target, blockedWriter)
      wrote = true
    }),
    error => error?.code === 'MEMORY_TOGETHER_BUSY',
  )
  assert.equal(wrote, false)
  const blockedShell = {
    token: Symbol('blocked-shell'),
    name: 'bash',
    arguments: { command: `printf x > ${join(store.root, 'interests.md')}` },
    host: undefined,
    agent: agent.agent,
  }
  let shellRan = false
  await assert.rejects(
    h.runTool(blockedShell, async () => { shellRan = true }),
    error => error?.code === 'MEMORY_TOGETHER_BUSY',
  )
  assert.equal(shellRan, false)
  releaseMaintenance({ ok: true })
  await held

  let allowed = false
  const nextWriter = { token: Symbol('allowed-write'), host: undefined, agent: agent.agent }
  await h.runTool(nextWriter, async () => {
    await h.emitIntent('fs/delete-intent', target, nextWriter)
    allowed = true
  })
  assert.equal(allowed, true)

  let releaseRemote
  let remoteEntered
  const remoteEnteredPromise = new Promise(resolve => { remoteEntered = resolve })
  const remoteHeld = new Promise(resolve => { releaseRemote = resolve })
  const remoteWriter = { token: Symbol('remote-write'), host: { id: 'remote' }, agent: agent.agent }
  const remoteTool = h.runTool(remoteWriter, async () => {
    await h.emitIntent('fs/write-intent', target, remoteWriter)
    remoteEntered()
    await remoteHeld
  })
  await remoteEnteredPromise
  assert.equal((await new SnapshotStore({ store }).capture()).ok, true)
  releaseRemote()
  await remoteTool

  const command = `printf x > ${join(store.root, 'interests.md')}`
  const backgroundExec = {
    token: Symbol('background-shell'),
    callId: 'call-background-shell',
    rootCallId: 'call-background-shell',
    name: 'bash',
    arguments: { command },
    host: undefined,
    agent: agent.agent,
  }
  await h.runTool(backgroundExec, async () => {
    h.emitJob('registered', {
      id: 'bash-job-1',
      kind: 'bash',
      label: command,
      owner: agent.agent.id,
      status: 'running',
      toolCall: { callId: 'call-background-shell', rootCallId: 'call-background-shell' },
    })
    return { jobId: 'bash-job-1' }
  })
  assert.equal((await new SnapshotStore({ store }).capture()).error, 'busy')
  h.emitJob('settled', {
    id: 'bash-job-1',
    kind: 'bash',
    label: command,
    owner: agent.agent.id,
    status: 'completed',
    toolCall: { callId: 'call-background-shell', rootCallId: 'call-background-shell' },
  })
  assert.equal((await new SnapshotStore({ store }).capture()).ok, true)

  let releaseUnrelated
  let unrelatedEntered
  const unrelatedReady = new Promise(resolve => { unrelatedEntered = resolve })
  const unrelatedHeld = new Promise(resolve => { releaseUnrelated = resolve })
  const unrelatedExec = {
    token: Symbol('unrelated-shell'),
    name: 'bash',
    arguments: { command: 'echo unrelated' },
    host: undefined,
    agent: agent.agent,
  }
  const unrelatedTool = h.runTool(unrelatedExec, async () => {
    unrelatedEntered()
    await unrelatedHeld
  })
  await unrelatedReady
  assert.equal((await new SnapshotStore({ store }).capture()).ok, true)
  releaseUnrelated()
  await unrelatedTool
  assert.equal(h.warnings.length, 0)
})

test('shell workdir inside memory is tracked across background jobs and concurrent turns share one snapshot', async t => {
  const h = createRuntimeHost(t)
  const store = new MemoryStore()
  seedMemory(store)
  await h.start()

  const first = h.makeAgent({ id: 's-workdir-1', preset: 'standard', mode: 'workspace-write' })
  const second = h.makeAgent({ id: 's-workdir-2', preset: 'standard', mode: 'workspace-write' })
  await h.emitCreated(first.agent)
  await h.emitCreated(second.agent)
  h.beginTurn(first, 1)
  h.beginTurn(second, 1)

  const heldSnapshot = h.holdNextSnapshotLock()
  const firstAssembly = h.assemble(first)
  await new Promise(resolve => setImmediate(resolve))
  const secondAssembly = h.assemble(second)
  heldSnapshot.release()
  assertMemoryContext(await firstAssembly, store)
  assertMemoryContext(await secondAssembly, store)
  assert.equal(snapshotManifests(store).length, 1)

  const shellExec = {
    token: Symbol('workdir-shell'),
    callId: 'call-workdir-shell',
    rootCallId: 'call-workdir-shell',
    name: 'bash',
    arguments: { command: 'printf x > interests.md', workdir: store.root },
    host: undefined,
    agent: first.agent,
  }
  await h.runTool(shellExec, async () => {
    h.emitJob('registered', {
      id: 'bash-job-workdir',
      kind: 'bash',
      label: 'printf x > interests.md',
      owner: first.agent.id,
      status: 'running',
      toolCall: { callId: 'call-workdir-shell', rootCallId: 'call-workdir-shell' },
    })
  })
  assert.equal((await new SnapshotStore({ store }).capture()).error, 'busy')
  h.emitJob('settled', {
    id: 'bash-job-workdir',
    kind: 'bash',
    label: 'printf x > interests.md',
    owner: first.agent.id,
    status: 'completed',
    toolCall: { callId: 'call-workdir-shell', rootCallId: 'call-workdir-shell' },
  })
  assert.equal((await new SnapshotStore({ store }).capture()).ok, true)
  assert.equal(h.warnings.length, 0)
})

// ---------------------------------------------------------------------------
// Writable-root scope and lifecycle
// ---------------------------------------------------------------------------

test('only the exact workspace-write live session receives the memory/ grant; read-only, other sessions and external grants stay unaffected', async t => {
  const h = createRuntimeHost(t)
  const store = new MemoryStore()
  const roots = seedMemory(store)
  await h.start()

  const ws1 = h.makeAgent({ id: 'ws-1', preset: 'standard', mode: 'workspace-write' })
  const ro = h.makeAgent({ id: 'ro-1', preset: 'standard', mode: 'read-only' })
  const ws2 = h.makeAgent({ id: 'ws-2', preset: 'ptc', mode: 'workspace-write' })
  for (const agent of [ws1, ro, ws2]) {
    await h.emitCreated(agent.agent)
    h.beginTurn(agent, 1)
  }

  for (const agent of [ws1, ro, ws2]) {
    const assembly = await h.assemble(agent)
    assertMemoryContext(assembly, store, { roots, description: DESC_V1, absent: [BODY_V1, CHILD_V1] })
  }

  assert.deepEqual(h.sandbox.pluginRoots(ws1.session), [canonicalRoot(store)])
  assert.deepEqual(h.sandbox.pluginRoots(ws2.session), [canonicalRoot(store)])
  assert.deepEqual(h.sandbox.pluginRoots(ro.session), [])
  assert.equal(h.sandbox.callsFor(ro.session).length, 0, 'read-only sessions must never receive a plugin writable root')

  assert.equal(store.root, memoryFilesDirectory())
  const memoryDirectory = canonicalRoot(store)
  const dataDirectory = realpathSync.native(store.dataDir)
  assert.equal(path.dirname(memoryDirectory), dataDirectory)
  for (const call of h.sandbox.calls) {
    assert.ok(call.session === ws1.session || call.session === ws2.session, 'registerWritableRoot must receive the exact live Session object')
    assert.equal(call.directory, memoryDirectory, 'only the memory/ directory may be granted')
    assert.ok(path.isAbsolute(call.directory))
    assert.notEqual(call.directory, dataDirectory, 'the data root must not be granted')
    assert.notEqual(call.directory, join(dataDirectory, 'snapshots'), 'snapshots must never be granted')
  }

  const resolvedWs = h.sandbox.resolve({ session: ws1.session })
  assert.equal(resolvedWs.mode, 'workspace-write')
  assert.deepEqual(resolvedWs.additionalWritableRoots, [memoryDirectory])
  const resolvedRo = h.sandbox.resolve({ session: ro.session })
  assert.equal(resolvedRo.mode, 'read-only')
  assert.equal('additionalWritableRoots' in resolvedRo, false)
  assert.deepEqual(h.sandbox.pluginRoots(ws2.session), [memoryDirectory])

  const externalDirectory = join(h.home, 'unrelated-extra-root')
  mkdirSync(externalDirectory, { recursive: true })
  const disposeExternal = h.sandbox.grantExternal(ws1.session, externalDirectory)
  assert.deepEqual(new Set(h.sandbox.activeRoots(ws1.session)), new Set([memoryDirectory, externalDirectory]))

  // Ending one Agent releases only that session's plugin grant.
  h.emitAgentDisposed(ws1)
  assert.deepEqual(h.sandbox.pluginRoots(ws1.session), [])
  assert.deepEqual(h.sandbox.activeRoots(ws1.session), [externalDirectory])
  assert.deepEqual(h.sandbox.pluginRoots(ws2.session), [memoryDirectory])
  assert.deepEqual(h.sandbox.pluginRoots(ro.session), [])

  // Ending another session directly releases its plugin grant too.
  h.emitSessionDisposed(ws2.session)
  assert.deepEqual(h.sandbox.pluginRoots(ws2.session), [])
  assert.deepEqual(h.sandbox.activeRoots(ws2.session), [])
  assert.deepEqual(h.sandbox.pluginRoots(ro.session), [])
  disposeExternal()
})

test('switching memory off releases plugin grants and stops injection; switching on restores on the next turn; plugin unload releases everything', async t => {
  const h = createRuntimeHost(t)
  const listenerBaseline = memoryEvents.listenerCount('change')
  const store = new MemoryStore()
  const rootsV1 = seedMemory(store)
  await h.start()
  assert.equal(memoryEvents.listenerCount('change'), listenerBaseline + 1)

  const ws = h.makeAgent({ id: 'ws-switch', preset: 'standard', mode: 'workspace-write' })
  const ro = h.makeAgent({ id: 'ro-switch', preset: 'minimal', mode: 'read-only' })
  for (const agent of [ws, ro]) {
    await h.emitCreated(agent.agent)
    h.beginTurn(agent, 1)
  }
  assertMemoryContext(await h.assemble(ws), store, { roots: rootsV1, description: DESC_V1, absent: [BODY_V1, CHILD_V1] })
  assertMemoryContext(await h.assemble(ro), store, { roots: rootsV1, description: DESC_V1, absent: [BODY_V1, CHILD_V1] })
  assert.deepEqual(h.sandbox.pluginRoots(ws.session), [canonicalRoot(store)])
  assert.deepEqual(h.sandbox.pluginRoots(ro.session), [])

  const externalDirectory = join(h.home, 'other-extension-grant')
  mkdirSync(externalDirectory, { recursive: true })
  const disposeExternal = h.sandbox.grantExternal(ws.session, externalDirectory)

  setMemoryEnabled(false)
  assert.equal(isMemoryEnabled(), false)
  assert.deepEqual(h.sandbox.pluginRoots(ws.session), [], 'turning memory off must release the plugin grant immediately')
  assert.deepEqual(h.sandbox.activeRoots(ws.session), [externalDirectory])
  assert.deepEqual(h.sandbox.pluginRoots(ro.session), [])

  const manifestsBeforeOffTurn = snapshotManifests(store).length
  const locksBeforeOffTurn = h.atomic.lockCalls.length
  const grantsBeforeOffTurn = h.sandbox.calls.length

  h.endTurn(ws, 1)
  h.beginTurn(ws, 2)
  const offAssembly = await h.assemble(ws)
  assert.equal(memoryContext(offAssembly), undefined, 'memory off must stop injection')
  assert.equal(snapshotManifests(store).length, manifestsBeforeOffTurn)
  assert.equal(h.atomic.lockCalls.length, locksBeforeOffTurn, 'memory off must not run the snapshot check')
  assert.equal(h.sandbox.calls.length, grantsBeforeOffTurn, 'memory off must not register writable roots')
  assert.deepEqual(h.sandbox.pluginRoots(ws.session), [])

  h.endTurn(ro, 1)
  h.beginTurn(ro, 2)
  const offReadOnly = await h.assemble(ro)
  assert.equal(memoryContext(offReadOnly), undefined)
  assert.deepEqual(h.sandbox.pluginRoots(ro.session), [])

  // Changes made while memory is off stay unseen by assembly and uncaptured.
  writeRoot(store.root, 'interests.md', { name: ROOT_NAME, description: DESC_V2, body: BODY_V2 })
  const rootsV2 = store.summary().roots
  h.endTurn(ws, 2)
  h.beginTurn(ws, 3)
  const stillOff = await h.assemble(ws)
  assert.equal(memoryContext(stillOff), undefined)
  assert.equal(snapshotManifests(store).length, manifestsBeforeOffTurn)

  setMemoryEnabled(true)
  assert.equal(isMemoryEnabled(), true)
  h.endTurn(ws, 3)
  h.beginTurn(ws, 4)
  const onAssembly = await h.assemble(ws)
  assertMemoryContext(onAssembly, store, {
    roots: rootsV2,
    description: DESC_V2,
    absent: [DESC_V1, BODY_V1, BODY_V2, CHILD_V1, CHILD_V2],
  })
  assert.deepEqual(h.sandbox.pluginRoots(ws.session), [canonicalRoot(store)])
  assert.deepEqual(new Set(h.sandbox.activeRoots(ws.session)), new Set([canonicalRoot(store), externalDirectory]))
  assert.equal(h.sandbox.activePluginCount(ws.session), 1)
  assert.ok(snapshotManifests(store).length > manifestsBeforeOffTurn)

  h.endTurn(ro, 2)
  h.beginTurn(ro, 3)
  const onReadOnly = await h.assemble(ro)
  assertMemoryContext(onReadOnly, store, { roots: rootsV2, description: DESC_V2, absent: [DESC_V1, BODY_V1, BODY_V2] })
  assert.deepEqual(h.sandbox.pluginRoots(ro.session), [])
  assert.equal(h.sandbox.activePluginCount(ws.session), 1)

  // Plugin unload releases every grant owned by the plugin, leaves unrelated
  // grants and native tools intact, and removes all Host listeners.
  h.disposeHost()
  assert.deepEqual(h.sandbox.pluginRoots(ws.session), [])
  assert.deepEqual(h.sandbox.pluginRoots(ro.session), [])
  assert.deepEqual(h.sandbox.activeRoots(ws.session), [externalDirectory])
  assert.equal(memoryEvents.listenerCount('change'), listenerBaseline)
  for (const event of ['system-prompt/assemble', 'session/event', 'agent/disposed', 'session/disposed']) {
    assert.equal((h.handlers.get(event) ?? []).length, 0, `${event} listener must be removed on unload`)
  }
  const afterUnload = await h.assemble(ws)
  assert.equal(memoryContext(afterUnload), undefined)
  disposeExternal()
})

for(const action of ['clear','restore']) test('pre-maintenance turn cannot overwrite '+action+' after completion',async t=>{
  const h=createRuntimeHost(t),store=new MemoryStore()
  seedMemory(store)
  await h.start()
  const agent=h.makeAgent({id:'late',preset:'standard',mode:'workspace-write'})
  await h.emitCreated(agent.agent)
  h.beginTurn(agent,1)
  await h.assemble(agent)
  const snapshots=new SnapshotStore({store})
  const id=(await snapshots.capture()).id
  assert.ok(id)
  const file=join(store.root,'late.md')
  writeFileSync(file,'recent')
  const target=await h.ctx.fs.resolve(file)
  const writer={token:Symbol(),agent:agent.agent}
  const write=()=>h.runTool(writer,async()=>{
    await h.emitIntent('fs/write-intent',target,writer)
    writeFileSync(file,'stale')
  })
  const result=action==='clear'?await snapshots.clearAll():await snapshots.restore(id)
  assert.ok(result.ok,result.message)
  await assert.rejects(write(),e=>e.code==='MEMORY_TOGETHER_BUSY')
  await assert.rejects(fs.stat(file),{code:'ENOENT'})
  h.endTurn(agent,1)
  h.beginTurn(agent,2)
  await h.assemble(agent)
  await write()
  assert.equal(readFileSync(file,'utf8'),'stale')
})

for(const fault of ['external-off','corrupt','read-only','release','clear']) test('live grant reconciles '+fault+' while turn is cached',async t=>{
  const h=createRuntimeHost(t),store=new MemoryStore()
  seedMemory(store)
  let attempts=0
  if(fault==='release'){
    const register=h.ctx.sandboxPolicy.registerWritableRoot.bind(h.ctx.sandboxPolicy)
    h.ctx.sandboxPolicy.registerWritableRoot=(...args)=>{
      const release=register(...args)
      return ()=>{ if(++attempts===1) throw Error('transient'); release() }
    }
  }
  await h.start()
  const agent=h.makeAgent({id:'live',preset:'standard',mode:'workspace-write'})
  await h.emitCreated(agent.agent)
  h.beginTurn(agent,1)
  assert.ok(memoryContext(await h.assemble(agent)))
  assert.equal(h.sandbox.pluginRoots(agent.session).length,1)
  if(fault==='read-only') h.ctx.sandboxPolicy.resolve=()=>({mode:'read-only'})
  else if(fault==='release') {
    setMemoryEnabled(false)
    assert.deepEqual(h.sandbox.pluginRoots(agent.session), [])
  }
  else if(fault==='clear') assert.ok((await new SnapshotStore({store}).clearAll()).ok)
  else writeFileSync(join(store.dataDir,'state.json'),fault==='corrupt'?'{':'{"enabled":false}')
  const after=await h.assemble(agent)
  assert.deepEqual(h.sandbox.pluginRoots(agent.session),[])
  assert.equal(!!memoryContext(after),fault==='read-only')
})

for (const persistent of [false, true]) test('failed release before failed capture, persistent='+persistent, async t => {
  const h = createRuntimeHost(t)
  const store = new MemoryStore()
  seedMemory(store)
  const register = h.ctx.sandboxPolicy.registerWritableRoot.bind(h.ctx.sandboxPolicy)
  let failures = persistent ? Infinity : 1
  h.ctx.sandboxPolicy.registerWritableRoot = (...args) => {
    const release = register(...args)
    return () => {
      if (failures-- > 0) throw Error('release failed')
      release()
    }
  }
  await h.start()
  const agent = h.makeAgent({id:'release-failure', preset:'standard', mode:'workspace-write'})
  await h.emitCreated(agent.agent)
  h.beginTurn(agent, 1)
  assert.ok(memoryContext(await h.assemble(agent)))
  assert.equal(h.sandbox.pluginRoots(agent.session).length, 1)
  h.endTurn(agent, 1)
  const file = join(store.root, 'changed.md')
  writeFileSync(file, 'changed')
  h.failNextSnapshotWrite()
  h.beginTurn(agent, 2)
  assert.equal(memoryContext(await h.assemble(agent)), undefined)
  if (!persistent) assert.deepEqual(h.sandbox.pluginRoots(agent.session), [])
  assert.equal(snapshotManifests(store).length, 1)
  if (persistent) {
    const writer = {token: Symbol(), agent: agent.agent}
    const target = await h.ctx.fs.resolve(file)
    await assert.rejects(h.runTool(writer, async () => {
      await h.emitIntent('fs/write-intent', target, writer)
    }), e => e.code === 'MEMORY_TOGETHER_BUSY')
    await assert.rejects(h.runTool({
      ...writer, token: Symbol(), name: 'bash', arguments: {command: 'echo x > changed.md', workdir: store.root},
    }, async () => {}), e => e.code === 'MEMORY_TOGETHER_BUSY')
  }
  failures = 0
  assert.equal(memoryContext(await h.assemble(agent)), undefined)
  assert.deepEqual(h.sandbox.pluginRoots(agent.session), [])
  h.endTurn(agent, 2)
  h.beginTurn(agent, 3)
  assert.ok(memoryContext(await h.assemble(agent)))
  assert.equal(h.sandbox.pluginRoots(agent.session).length, 1)
})

test('missing topics stay Missing in the injected index while healthy topics keep their summaries', async t => {
  const h = createRuntimeHost(t)
  const store = new MemoryStore()
  seedMemory(store)
  rmSync(join(store.root, 'values.md'))
  await h.start()
  const agent = h.makeAgent({ id: 'missing-topic', preset: 'standard', mode: 'workspace-write' })
  await h.emitCreated(agent.agent)
  h.beginTurn(agent, 1)
  const first = memoryContext(await h.assemble(agent))
  assert.ok(first)
  assert.match(first.text, /\[Values and beliefs\]\(values\.md\) \[Missing\]/)
  assert.ok(first.text.includes(DESC_V1))
  assert.equal(first.text.includes(BODY_V1), false)
  assert.equal(first.text.includes(CHILD_V1), false)
  assert.deepEqual(h.sandbox.pluginRoots(agent.session), [canonicalRoot(store)])
  writeRoot(store.root, 'values.md', { name: 'Values and beliefs', description: 'Values restored', body: 'PRIVATE_VALUES' })
  h.endTurn(agent, 1)
  h.beginTurn(agent, 2)
  const second = memoryContext(await h.assemble(agent))
  assert.ok(second)
  assert.match(second.text, /\[Values and beliefs\]\(values\.md\) — Values restored/)
  assert.doesNotMatch(second.text, /\[Missing\]/)
  assert.equal(second.text.includes('PRIVATE_VALUES'), false)
  assert.equal(snapshotManifests(store).length, 2)
  assert.equal(h.warnings.length, 0)
})

test('removing title and summary keeps the turn grant usable and the next turn injects a plain-text index', async t => {
  const h = createRuntimeHost(t)
  const store = new MemoryStore()
  const rootsV1 = seedMemory(store)
  await h.start()
  const agent = h.makeAgent({ id: 'plain-index', preset: 'standard', mode: 'workspace-write' })
  await h.emitCreated(agent.agent)
  h.beginTurn(agent, 1)
  const first = assertMemoryContext(await h.assemble(agent), store, {
    roots: rootsV1,
    description: DESC_V1,
    absent: [BODY_V1, CHILD_V1],
  })
  assert.deepEqual(h.sandbox.pluginRoots(agent.session), [canonicalRoot(store)])
  const plain = '目前每周三晚上练琴，周末排练。'
  writeFileSync(join(store.root, 'interests.md'), plain)
  const target = await h.ctx.fs.resolve(join(store.root, 'interests.md'))
  const writer = { token: Symbol('plain-edit'), host: undefined, agent: agent.agent }
  await h.runTool(writer, async () => {
    await h.emitIntent('fs/edit-intent', target, writer)
    assert.deepEqual(h.sandbox.pluginRoots(agent.session), [canonicalRoot(store)])
  })
  assert.equal(readFileSync(join(store.root, 'interests.md'), 'utf8'), plain)
  assert.equal(snapshotManifests(store).length, 1)
  assert.equal(memoryContext(await h.assemble(agent)).text, first)
  h.endTurn(agent, 1)
  h.beginTurn(agent, 2)
  const second = memoryContext(await h.assemble(agent))
  assert.ok(second)
  assert.match(second.text, /\[Interests and desires\]\(interests\.md\) \[Has notes, Linked notes\]/)
  assert.equal(second.text.includes(DESC_V1), false)
  assert.equal(second.text.includes('练琴'), false)
  assert.equal(second.text.includes(CHILD_V1), false)
  assert.deepEqual(h.sandbox.pluginRoots(agent.session), [canonicalRoot(store)])
  assert.equal(snapshotManifests(store).length, 2)
  assert.equal(h.atomic.lockCalls.length, 2)
  const writer2 = { token: Symbol('plain-edit-2'), host: undefined, agent: agent.agent }
  await h.runTool(writer2, async () => {
    await h.emitIntent('fs/write-intent', target, writer2)
  })
  assert.equal(readFileSync(join(store.root, 'interests.md'), 'utf8'), plain)
  assert.equal(h.warnings.length, 0)
})

test('turn preparation uses the captured index without rescanning the store', async t => {
  const h = createRuntimeHost(t)
  const store = new MemoryStore()
  const roots = seedMemory(store)
  await h.start()
  const agent = h.makeAgent({ id: 'no-rescan', preset: 'standard', mode: 'workspace-write' })
  await h.emitCreated(agent.agent)
  const originalSummary = MemoryStore.prototype.summary
  const originalReadIndex = MemoryStore.prototype.readIndex
  let rescans = 0
  MemoryStore.prototype.summary = function () { rescans++; throw new Error('summary rescan') }
  MemoryStore.prototype.readIndex = function () { rescans++; throw new Error('readIndex rescan') }
  try {
    const prepared = await trackFileAccess(store.root, async () => {
      h.beginTurn(agent, 1)
      return h.assemble(agent)
    })
    assertSingleRawCollection(prepared.access, {
      directories: ['', 'interests'],
      files: [...ROOTS.map(root => root.path), 'interests/piano.md'],
    })
    const text = assertMemoryContext(prepared.value, store, {
      roots,
      description: DESC_V1,
      absent: [BODY_V1, CHILD_V1],
    })
    assert.ok(text.includes(DESC_V1))
    assert.equal(rescans, 0)
    const cached = await trackFileAccess(store.root, () => h.assemble(agent))
    assert.deepEqual(cached.access, { readdir: [], readFile: [] })
    assert.equal(h.warnings.length, 0)
  } finally {
    MemoryStore.prototype.summary = originalSummary
    MemoryStore.prototype.readIndex = originalReadIndex
  }
})
