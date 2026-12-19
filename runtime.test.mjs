// L1 tests for the Memory Together Host runtime injection (`runtime.mjs`).
//
// The DSH host packages are not installed in this folder, so a small fake of
// the Host ctx and per-Agent contexts mirrors the verified rc.4 contracts:
//   - ctx.agentPresets.composedPreset(agent.ctx) reads the live composition;
//     presetForSession(agent.session) reads the recorded selection fallback;
//   - agent/created is serial+awaited with payload { agent, source, signal };
//   - agent.ctx.effect(fn) runs fn now and owns its returned cleanup;
//   - agent.ctx.tools.register/setRoot and systemPrompt.context return disposers.
// `@deepseek-ai/dsh-tools/pipeline` is replaced with a faithful in-memory
// NativeToolRegistry stub. Everything else — MemoryStore, the real data
// directory ($DSH_HOME/memory-together), the switch state and memoryEvents —
// is the real core store in an isolated temporary DSH_HOME.

import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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

const runtime = await import('./runtime.mjs')
const { MEMORY_TOOL_NAMES } = await import('./memory-tools.mjs')
const { MemoryStore, memoryEvents, isMemoryEnabled, setMemoryEnabled } = await import('./memory-store.mjs')
const { NativeToolRegistry } = await import('@deepseek-ai/dsh-tools/pipeline')

const OFFICIAL = ['standard', 'chat', 'ptc', 'minimal', 'cordis']
const TOOL_NAMES = ['memory_recall', 'memory_write']
const CONTEXT_NAME = 'memory-together'
const GUIDANCE = readFileSync(new URL('./guidance.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n').trim()
const BODY_SENTINEL = 'BODY_SENTINEL_PLAYS_THE_PIANO_AFTER_WORK'

function createRuntimeHost(t, { config, start = true } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'memory-together-runtime-')))
  const workspace = join(home, 'workspace')
  mkdirSync(workspace, { recursive: true })
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home

  const handlers = new Map()
  const effects = []
  const warnings = []
  const presetByCtx = new WeakMap()
  const presetBySession = new WeakMap()
  const liveAgents = new Map()
  let failComposed = false
  let failRecorded = false
  let hostDisposed = false
  let restored = false

  const removeHandler = (event, fn) => {
    const list = handlers.get(event)
    if (!list) return
    const index = list.indexOf(fn)
    if (index >= 0) list.splice(index, 1)
    if (list.length === 0) handlers.delete(event)
  }

  const ctx = {
    logger: {
      warn(...args) { warnings.push(args.map(value => value instanceof Error ? value.message : String(value)).join(' ')) },
      info() {}, debug() {},
    },
    // Host services named by inject. Only agentPresets and agents are read by the runtime.
    tools: {}, systemPrompt: {},
    agents: { get(id) { return liveAgents.get(id) } },
    agentPresets: {
      composedPreset(agentCtx) {
        if (failComposed) throw new Error('composed boom')
        return presetByCtx.get(agentCtx)
      },
      presetForSession(session) {
        if (failRecorded) throw new Error('recorded boom')
        return presetBySession.get(session) ?? null
      },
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
        cleanup?.()
      }
      effects.push(stop)
      return stop
    },
  }

  const disposeHost = () => {
    if (hostDisposed) return
    hostDisposed = true
    for (const stop of effects.splice(0).reverse()) stop()
    handlers.clear()
  }

  const restore = () => {
    disposeHost()
    if (restored) return
    restored = true
    try {
      if (previous === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previous
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }
  t.after(restore)

  const h = {
    home, workspace, ctx, warnings, handlers, effects, presetByCtx, presetBySession, liveAgents,
    disposeHost, restore,
    setFailComposed(value) { failComposed = value === true },
    setFailRecorded(value) { failRecorded = value === true },
    start(cfg) { runtime.apply(ctx, cfg ?? config) },
    // Simulates the preset registry's blank-session switch: DSH recomposes
    // the same live Agent in place and then emits agent-preset/selected.
    select(agent, nextPreset, { emit = true } = {}) {
      presetByCtx.set(agent.ctx, nextPreset)
      presetBySession.set(agent.session, nextPreset)
      if (emit) for (const fn of [...(handlers.get('agent-preset/selected') ?? [])]) fn(agent.session.id, nextPreset)
    },
    // Plugin unload followed by a fresh plugin application on the same Host
    // services and live Agents (what HMR does for the plugin scope).
    restart(cfg) {
      hostDisposed = false
      runtime.apply(ctx, cfg ?? config)
    },
    enabled(enabled) { setMemoryEnabled(enabled === true) },
    makeAgent({ id = 's1', preset, recorded, failAtToolRegister = 0, failAtContext = false, failAtSetRoot = false } = {}) {
      const session = { id, header: { cwd: workspace } }
      const tools = new Map()
      const contexts = new Map()
      const variables = []
      const scopeStops = []
      let registerCalls = 0
      let contextCalls = 0
      let scopeDisposed = false
      // What the Host/preset layers would offer to this Agent. The chat root
      // wrapper must filter these down to web_search/web_fetch + memory tools.
      const hostTools = new Map(['web_search', 'web_fetch', 'cua_run_code', 'bash', 'read_file'].map(toolName => [toolName, { name: toolName, host: true }]))
      let root = null
      let rootDisposeCalls = 0
      let rootDispose = null
      let setRootCalls = 0
      // Minimal faithful ToolsService scope: register() fills the Agent layer;
      // setRoot() gives the root a live source of host + Agent registrations;
      // get/getAll route through the selected root once one is installed.
      const toolService = {
        register(tool) {
          registerCalls += 1
          if (failAtToolRegister && registerCalls === failAtToolRegister) throw new Error('register boom')
          if (tools.has(tool.name)) throw new Error('duplicate tool ' + tool.name)
          tools.set(tool.name, tool)
          let live = true
          return () => { if (!live) return; live = false; if (tools.get(tool.name) === tool) tools.delete(tool.name) }
        },
        setRoot(registry) {
          setRootCalls += 1
          if (failAtSetRoot) throw new Error('setRoot boom')
          if (root) throw new Error('Only one root tool registry may be installed in each scope')
          registry.include({
            get: (toolName, scope) => hostTools.get(toolName) ?? tools.get(toolName),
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
        get(toolName, scope) {
          if (root) return root.get(toolName, scope)
          return tools.get(toolName) ?? hostTools.get(toolName)
        },
        getAll(scope) {
          if (root) return root.getAll(scope)
          return [...hostTools.values(), ...tools.values()]
        },
      }
      const agentCtx = {
        tools: toolService,
        systemPrompt: {
          variable(variableName) { variables.push(variableName) },
          context(value) {
            contextCalls += 1
            if (failAtContext) throw new Error('context boom')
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
            cleanup?.()
          }
          scopeStops.push(stop)
          return stop
        },
      }
      const agent = { id, session, ctx: agentCtx }
      if (preset !== undefined) presetByCtx.set(agentCtx, preset)
      if (recorded !== undefined) presetBySession.set(session, recorded)
      liveAgents.set(id, agent)
      return {
        agent, session, ctx: agentCtx, tools, toolService, hostTools, contexts, variables, scopeStops,
        names: () => [...tools.keys()].sort(),
        toolNames: () => toolService.getAll().map(tool => tool.name).sort(),
        text: () => contexts.get(CONTEXT_NAME)?.text({ agent }),
        context: () => contexts.get(CONTEXT_NAME),
        registerCalls: () => registerCalls,
        contextCalls: () => contextCalls,
        setRootCalls: () => setRootCalls,
        rootInstalled: () => root !== null,
        rootDisposeCalls: () => rootDisposeCalls,
        scopeDisposed: () => scopeDisposed,
        // Simulates Agent disposal: Cordis disposes the Agent scope's effects.
        disposeScope() {
          if (scopeDisposed) return
          scopeDisposed = true
          if (liveAgents.get(id) === agent) liveAgents.delete(id)
          for (const stop of scopeStops.splice(0).reverse()) stop()
          // Cordis also disposes the setRoot effect owned by the Agent scope.
          if (rootDispose) rootDispose()
        },
      }
    },
    async emitCreated(agent, extra = {}) {
      for (const fn of [...(handlers.get('agent/created') ?? [])]) {
        await fn({ agent, source: 'startup', signal: new AbortController().signal, ...extra })
      }
    },
    emitStatus(agent, status = 'running') {
      for (const fn of [...(handlers.get('agent/status') ?? [])]) fn({ agent, status })
    },
  }
  if (start) h.start()
  return h
}

// ---------------------------------------------------------------------------
// Package surface and pure helpers
// ---------------------------------------------------------------------------

test('runtime surface: new names only, frozen allowlists, no legacy or SQLite identifiers', () => {
  assert.equal(runtime.name, 'memory-together-runtime')
  assert.deepEqual(runtime.inject, ['agentPresets', 'tools', 'systemPrompt', 'agents'])
  assert.deepEqual([...runtime.DEFAULT_PRESET_IDS], OFFICIAL)
  assert.equal(Object.isFrozen(runtime.DEFAULT_PRESET_IDS), true)
  assert.deepEqual([...runtime.CHAT_TOOL_ALLOWLIST], ['web_search', 'web_fetch', 'memory_recall', 'memory_write'])
  assert.equal(Object.isFrozen(runtime.CHAT_TOOL_ALLOWLIST), true)
  assert.equal(runtime.CONTEXT_NAME, 'memory-together')
  for (const key of ['apply', 'resolvePresetIds', 'resolveAgentPreset', 'createChatToolRoot']) {
    assert.equal(typeof runtime[key], 'function', key)
  }
  assert.deepEqual([...MEMORY_TOOL_NAMES], TOOL_NAMES)

  for (const file of ['./runtime.mjs', './memory-tools.mjs']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8')
    assert.doesNotMatch(source, /explore[_ -]?together/i, file)
    assert.doesNotMatch(source, /explore_together_|dsh-explore|ka-explore/i, file)
    assert.doesNotMatch(source, /better-sqlite3|node:sqlite|\.sqlite|from ['"]\.\/store\.mjs|profiles\.mjs|evidence\.mjs/i, file)
  }
})

test('resolvePresetIds defaults, overrides, deduplicates and rejects invalid config', () => {
  assert.deepEqual(runtime.resolvePresetIds(), OFFICIAL)
  assert.deepEqual(runtime.resolvePresetIds(undefined), OFFICIAL)
  assert.deepEqual(runtime.resolvePresetIds(null), OFFICIAL)
  assert.deepEqual(runtime.resolvePresetIds({}), OFFICIAL)
  const defaults = runtime.resolvePresetIds()
  assert.notEqual(defaults, runtime.DEFAULT_PRESET_IDS)
  defaults.push('mutated')
  assert.deepEqual([...runtime.DEFAULT_PRESET_IDS], OFFICIAL)

  assert.deepEqual(runtime.resolvePresetIds({ presets: ['custom', 'chat'] }), ['custom', 'chat'])
  assert.deepEqual(runtime.resolvePresetIds({ presets: [' custom ', 'chat', 'custom'] }), ['custom', 'chat'])
  assert.deepEqual(runtime.resolvePresetIds({ presets: [] }), [])

  for (const bad of [{ presets: 'standard' }, { presets: [1] }, { presets: [''] }, { presets: ['  '] }, { presets: [null] }, { presets: {} }, [], 'standard', 3]) {
    assert.throws(() => runtime.resolvePresetIds(bad), TypeError, JSON.stringify(bad))
  }
})

test('resolveAgentPreset prefers the live composed preset and falls back to the recorded selection', () => {
  const byCtx = new WeakMap()
  const bySession = new WeakMap()
  const agentPresets = {
    composedPreset: agentCtx => byCtx.get(agentCtx),
    presetForSession: session => bySession.get(session) ?? null,
  }
  const agentCtx = {}
  const session = {}
  const agent = { ctx: agentCtx, session }
  assert.equal(runtime.resolveAgentPreset(agentPresets, agent), null)

  bySession.set(session, 'minimal')
  assert.equal(runtime.resolveAgentPreset(agentPresets, agent), 'minimal')
  byCtx.set(agentCtx, 'standard')
  assert.equal(runtime.resolveAgentPreset(agentPresets, agent), 'standard')
  byCtx.set(agentCtx, 'custom')
  assert.equal(runtime.resolveAgentPreset(agentPresets, agent), 'custom')
  byCtx.set(agentCtx, '')
  assert.equal(runtime.resolveAgentPreset(agentPresets, agent), 'minimal')

  // A throwing live reader falls back to the recorded selection; both
  // throwing returns null and never escapes.
  assert.equal(runtime.resolveAgentPreset({
    composedPreset() { throw new Error('composed boom') },
    presetForSession() { return 'ptc' },
  }, agent), 'ptc')
  assert.equal(runtime.resolveAgentPreset({
    composedPreset() { throw new Error('composed boom') },
    presetForSession() { throw new Error('recorded boom') },
  }, agent), null)
  assert.equal(runtime.resolveAgentPreset(undefined, agent), null)
  assert.equal(runtime.resolveAgentPreset({}, {}), null)
})

test('createChatToolRoot filters both registered and included tools to the web + memory allowlist', () => {
  const base = new NativeToolRegistry('unit chat root')
  const root = runtime.createChatToolRoot(base)
  const tool = toolName => ({ name: toolName })
  const offFetch = root.register(tool('web_fetch'))
  const offCode = root.register(tool('cua_run_code'))
  const included = [tool('web_search'), tool('bash'), tool('memory_recall')]
  const offInclude = root.include({
    get: toolName => included.find(item => item.name === toolName),
    getAll: () => included,
  })
  // A later Agent-scope registration becomes visible through the same root,
  // just like the memory tools attached after setRoot for chat.
  const offWrite = root.register(tool('memory_write'))
  assert.deepEqual(root.getAll().map(item => item.name).sort(), ['memory_recall', 'memory_write', 'web_fetch', 'web_search'])
  assert.equal(root.get('web_search').name, 'web_search')
  assert.equal(root.get('web_fetch').name, 'web_fetch')
  assert.equal(root.get('memory_recall').name, 'memory_recall')
  assert.equal(root.get('memory_write').name, 'memory_write')
  assert.equal(root.get('cua_run_code'), undefined)
  assert.equal(root.get('bash'), undefined)
  assert.equal(root.get('read_file'), undefined)

  // register/include disposers are the base registry's own disposers.
  offFetch()
  offInclude()
  offWrite()
  assert.deepEqual(root.getAll(), [])
  offCode()

  // The default base is a real NativeToolRegistry from the pipeline module.
  const own = runtime.createChatToolRoot()
  own.register(tool('web_search'))
  own.register(tool('bash'))
  own.register(tool('memory_recall'))
  assert.deepEqual(own.getAll().map(item => item.name).sort(), ['memory_recall', 'web_search'])
})

// ---------------------------------------------------------------------------
// Default injection across the five official presets
// ---------------------------------------------------------------------------

test('default allowlist injects only the five official presets with one context + two tools, index without bodies', async t => {
  const h = createRuntimeHost(t, { start: false })
  // Seed real memory: a unique root body and description. The context must
  // carry the description (in MEMORY.md) but never the body.
  const seed = new MemoryStore()
  seed.ensure()
  const written = seed.write({
    operations: [{
      action: 'replace',
      path: 'interests.md',
      content: BODY_SENTINEL,
      name: 'Interests and desires',
      description: 'DESC_SENTINEL_PIANO',
    }],
  })
  assert.equal(written.ok, true, JSON.stringify(written))
  assert.equal(isMemoryEnabled(), true)

  h.start()
  assert.deepEqual([...(h.handlers.get('agent/created') ?? [])].length, 1)
  assert.deepEqual([...(h.handlers.get('agent-preset/selected') ?? [])].length, 1)
  assert.deepEqual([...(h.handlers.get('agent/status') ?? [])].length, 1)

  const agents = new Map()
  const firstToolObjects = new Map()
  for (const preset of OFFICIAL) {
    const a = h.makeAgent({ id: 's-' + preset, preset })
    agents.set(preset, a)
    await h.emitCreated(a.agent)
    if (preset === 'chat') {
      // chat is deferred to agent/status:running: nothing is attached and no
      // root is installed from agent/created.
      assert.equal(a.tools.size, 0, 'chat tools before running')
      assert.equal(a.contexts.size, 0, 'chat context before running')
      assert.equal(a.setRootCalls(), 0)
      assert.equal(a.rootInstalled(), false)
      h.emitStatus(a.agent, 'running')
    }
    assert.deepEqual(a.names(), TOOL_NAMES, preset)
    assert.equal(a.tools.size, 2, preset)
    assert.equal(a.contexts.size, 1, preset)
    assert.equal(a.registerCalls(), 2, preset)
    assert.equal(a.contextCalls(), 1, preset)
    assert.equal(a.variables.length, 0, preset)
    const context = a.context()
    assert.equal(context.name, CONTEXT_NAME, preset)
    assert.equal(context.order, 500, preset)
    assert.equal(context.required, true, preset)
    assert.equal(context.interpolate, false, preset)
    assert.equal(typeof context.text, 'function', preset)

    const text = a.text()
    const index = new MemoryStore().readIndex()
    assert.equal(text, `${GUIDANCE}\n\n${index.trim()}`, preset)
    assert.ok(text.startsWith(GUIDANCE), preset)
    assert.match(text, /\*\*Nine topics\*\*/)
    assert.match(text, /\*\*memory_recall: reading and searching\*\*/)
    assert.match(text, /\*\*memory_write: autonomous maintenance\*\*/)
    assert.match(text, /When to search/)
    assert.ok(text.includes('interests.md'), preset)
    assert.ok(text.includes('Interests and desires'), preset)
    assert.ok(text.includes('DESC_SENTINEL_PIANO'), preset)
    assert.equal(text.includes(BODY_SENTINEL), false, `${preset} context must not contain root bodies`)

    firstToolObjects.set(preset, a.tools.get('memory_recall'))
    for (const tool of a.tools.values()) {
      assert.equal(tool.host, 'independent')
      assert.deepEqual(tool.output.schema, { type: 'string' })
      assert.equal(tool.output.render({}, 'text')[0].type, 'text')
    }
  }

  // Every Agent received freshly built definitions (no shared tool objects).
  const recallTools = [...agents.values()].map(a => a.tools.get('memory_recall'))
  assert.equal(new Set(recallTools).size, OFFICIAL.length)
  const contexts = [...agents.values()].map(a => a.context())
  assert.equal(new Set(contexts).size, OFFICIAL.length)

  // Every Agent owns exactly one Agent-scope effect (for chat, the same
  // effect also installs the filtered root before the context/tools).
  for (const preset of OFFICIAL) {
    assert.equal(agents.get(preset).scopeStops.length, 1, preset)
  }

  // chat's Agent-scoped filtered root exposes its two official tools + memory.
  const chat = agents.get('chat')
  assert.equal(chat.setRootCalls(), 1)
  assert.equal(chat.rootInstalled(), true)
  assert.deepEqual(chat.toolNames(), ['memory_recall', 'memory_write', 'web_fetch', 'web_search'])
  assert.ok(chat.toolService.get('web_search'))
  assert.ok(chat.toolService.get('web_fetch'))
  assert.ok(chat.toolService.get('memory_recall'))
  assert.ok(chat.toolService.get('memory_write'))
  for (const hidden of ['cua_run_code', 'bash', 'read_file']) assert.equal(chat.toolService.get(hidden), undefined, hidden)

  // Custom, internal, legacy-looking and empty preset ids are never injected.
  for (const preset of ['custom', 'cua-mcp', 'legacy-together', '']) {
    const a = h.makeAgent({ id: 's-denied-' + (preset || 'empty'), preset })
    await h.emitCreated(a.agent)
    assert.equal(a.tools.size, 0, `preset ${JSON.stringify(preset)}`)
    assert.equal(a.contexts.size, 0, `preset ${JSON.stringify(preset)}`)
    assert.equal(a.registerCalls(), 0, `preset ${JSON.stringify(preset)}`)
    assert.equal(a.setRootCalls(), 0, `preset ${JSON.stringify(preset)}`)
  }
  const unknown = h.makeAgent({ id: 's-unknown' })
  await h.emitCreated(unknown.agent)
  assert.equal(unknown.tools.size, 0)
  assert.equal(unknown.contexts.size, 0)
  assert.equal(h.warnings.length, 0)

  // The context is dynamic: a later write changes the next rendered context
  // without re-attaching any tool/context.
  const update = new MemoryStore().write({
    operations: [{ action: 'setMeta', path: 'interests.md', description: 'DESC_SENTINEL_UPDATED' }],
  })
  assert.equal(update.ok, true, JSON.stringify(update))
  const refreshed = agents.get('standard').text()
  assert.ok(refreshed.startsWith(GUIDANCE + '\n\n'))
  assert.ok(refreshed.includes('DESC_SENTINEL_UPDATED'))
  assert.equal(refreshed.includes('DESC_SENTINEL_PIANO'), false)
  assert.equal(refreshed.includes(BODY_SENTINEL), false)
  assert.equal(agents.get('standard').contextCalls(), 1)
  assert.equal(agents.get('standard').registerCalls(), 2)
})

test('preset resolution through the live Host: recorded fallback, composed preference, throwing reader fallback', async t => {
  const h = createRuntimeHost(t)
  const recordedOnly = h.makeAgent({ id: 's-recorded', recorded: 'minimal' })
  await h.emitCreated(recordedOnly.agent)
  assert.deepEqual(recordedOnly.names(), TOOL_NAMES)
  assert.equal(recordedOnly.contexts.size, 1)

  const composedWins = h.makeAgent({ id: 's-wins', preset: 'standard', recorded: 'custom' })
  await h.emitCreated(composedWins.agent)
  assert.equal(composedWins.contexts.size, 1)

  const composedCustom = h.makeAgent({ id: 's-custom-wins', preset: 'custom', recorded: 'standard' })
  await h.emitCreated(composedCustom.agent)
  assert.equal(composedCustom.contexts.size, 0)
  assert.equal(composedCustom.tools.size, 0)

  // A throwing live reader falls back to the recorded selection and never
  // rejects agent/created.
  h.setFailComposed(true)
  const fallback = h.makeAgent({ id: 's-throws', preset: 'standard', recorded: 'minimal' })
  await assert.doesNotReject(() => h.emitCreated(fallback.agent))
  assert.equal(fallback.contexts.size, 1)
  assert.deepEqual(fallback.names(), TOOL_NAMES)
  h.setFailComposed(false)

  // Both readers throwing: creation still resolves, nothing is injected.
  h.setFailComposed(true)
  h.setFailRecorded(true)
  const blind = h.makeAgent({ id: 's-blind', preset: 'standard' })
  await assert.doesNotReject(() => h.emitCreated(blind.agent))
  assert.equal(blind.contexts.size, 0)
  assert.equal(blind.tools.size, 0)
  h.setFailRecorded(false)
  h.setFailComposed(false)
  assert.equal(h.warnings.length, 0)
})

test('config.presets overrides the allowlist; an empty override disables injection everywhere', async t => {
  const customHost = createRuntimeHost(t, { config: { presets: ['custom', 'chat'] } })
  const custom = customHost.makeAgent({ id: 's-custom', preset: 'custom' })
  await customHost.emitCreated(custom.agent)
  assert.deepEqual(custom.names(), TOOL_NAMES)
  assert.equal(custom.contexts.size, 1)
  const chat = customHost.makeAgent({ id: 's-chat', preset: 'chat' })
  await customHost.emitCreated(chat.agent)
  assert.equal(chat.contexts.size, 0) // chat defers to agent/status:running
  customHost.emitStatus(chat.agent, 'running')
  assert.equal(chat.contexts.size, 1)
  assert.deepEqual(chat.names(), TOOL_NAMES)
  assert.equal(chat.rootInstalled(), true)
  const standard = customHost.makeAgent({ id: 's-standard', preset: 'standard' })
  await customHost.emitCreated(standard.agent)
  assert.equal(standard.contexts.size, 0)
  assert.equal(standard.tools.size, 0)
  assert.equal(standard.setRootCalls(), 0)
  assert.equal(customHost.warnings.length, 0)
  customHost.disposeHost()
  customHost.restore()

  // Empty allowlist: neither created, running nor selection injects anything.
  const none = createRuntimeHost(t, { config: { presets: [] } })
  const skipped = none.makeAgent({ id: 's-any', preset: 'standard' })
  await none.emitCreated(skipped.agent)
  assert.equal(skipped.contexts.size, 0)
  assert.equal(skipped.tools.size, 0)
  none.select(skipped.agent, 'ptc')
  assert.equal(skipped.tools.size, 0)
  assert.equal(skipped.contexts.size, 0)
  const skippedChat = none.makeAgent({ id: 's-any-chat', preset: 'chat' })
  await none.emitCreated(skippedChat.agent)
  none.emitStatus(skippedChat.agent, 'running')
  assert.equal(skippedChat.tools.size, 0)
  assert.equal(skippedChat.contexts.size, 0)
  assert.equal(skippedChat.setRootCalls(), 0)
  assert.equal(skippedChat.rootInstalled(), false)
  none.disposeHost()
  none.restore()

  // Invalid overrides fail activation before registering any listener.
  const bare = createRuntimeHost(t, { start: false })
  for (const bad of [{ presets: 'standard' }, { presets: [1] }, { presets: [''] }, { presets: ['  '] }, { presets: [null] }, { presets: {} }, [], 'standard', 3]) {
    assert.throws(() => bare.start(bad), TypeError, JSON.stringify(bad))
  }
  assert.equal((bare.handlers.get('agent/created') ?? []).length, 0)
  assert.equal((bare.handlers.get('agent/status') ?? []).length, 0)
  // The same host still accepts a valid default configuration afterwards.
  bare.start(undefined)
  const cordis = bare.makeAgent({ id: 's-default', preset: 'cordis' })
  await bare.emitCreated(cordis.agent)
  assert.equal(cordis.contexts.size, 1)
  assert.deepEqual(cordis.names(), TOOL_NAMES)
})

// ---------------------------------------------------------------------------
// Idempotence, replacement and preset switching
// ---------------------------------------------------------------------------

test('repeated agent/created is idempotent; a new Agent object for the same session replaces the old injection', async t => {
  const h = createRuntimeHost(t)
  const a = h.makeAgent({ id: 's1', preset: 'standard' })
  await h.emitCreated(a.agent)
  await h.emitCreated(a.agent, { source: 'resume' })
  await Promise.all([h.emitCreated(a.agent), h.emitCreated(a.agent)])
  assert.equal(a.registerCalls(), 2)
  assert.equal(a.contexts.size, 1)
  assert.equal(a.tools.size, 2)
  assert.equal(a.scopeStops.length, 1)
  const firstContext = a.context()
  const firstRecall = a.tools.get('memory_recall')
  const firstWrite = a.tools.get('memory_write')

  // Duplicate created after selection of the same preset is still a no-op.
  h.select(a.agent, 'standard')
  await h.emitCreated(a.agent)
  assert.equal(a.registerCalls(), 2)
  assert.equal(a.context(), firstContext)
  assert.equal(a.tools.get('memory_recall'), firstRecall)
  assert.equal(a.scopeStops.length, 1)

  const replacement = h.makeAgent({ id: 's1', preset: 'standard' })
  await h.emitCreated(replacement.agent)
  assert.equal(replacement.contexts.size, 1)
  assert.equal(replacement.tools.size, 2)
  assert.equal(replacement.registerCalls(), 2)
  assert.equal(replacement.scopeStops.length, 1)
  assert.notEqual(replacement.context(), firstContext)
  assert.notEqual(replacement.tools.get('memory_recall'), firstRecall)
  assert.notEqual(replacement.tools.get('memory_write'), firstWrite)
  // The old Agent object lost its injection when replaced.
  assert.equal(a.contexts.size, 0)
  assert.equal(a.tools.size, 0)

  await h.emitCreated(replacement.agent)
  assert.equal(replacement.registerCalls(), 2)
  assert.equal(replacement.contexts.size, 1)
  assert.equal(replacement.tools.size, 2)
  assert.equal(h.warnings.length, 0)
})

test('agent-preset/selected reconciles a live rebinding: unchanged no-op, allowed rebuild, custom releases', async t => {
  const h = createRuntimeHost(t)
  assert.equal((h.handlers.get('agent-preset/selected') ?? []).length, 1)
  const a = h.makeAgent({ id: 's-live', preset: 'standard' })
  await h.emitCreated(a.agent)
  assert.equal(a.registerCalls(), 2)
  assert.equal(a.contexts.size, 1)
  const firstContext = a.context()
  const firstTools = new Map(a.tools)

  // Selecting the same preset (e.g. recording the default on the first turn)
  // is a no-op: nothing is disposed or registered again.
  h.select(a.agent, 'standard')
  assert.equal(a.registerCalls(), 2)
  assert.equal(a.contexts.size, 1)
  assert.equal(a.context(), firstContext)
  assert.equal(a.scopeStops.length, 1)

  // standard -> minimal (both allowed, non-chat): release the old context/tools
  // and register fresh objects for the rebound live Agent.
  h.select(a.agent, 'minimal')
  assert.equal(a.registerCalls(), 4)
  assert.deepEqual(a.names(), TOOL_NAMES)
  assert.equal(a.contexts.size, 1)
  assert.notEqual(a.context(), firstContext)
  assert.notEqual(a.tools.get('memory_recall'), firstTools.get('memory_recall'))
  assert.notEqual(a.tools.get('memory_write'), firstTools.get('memory_write'))
  assert.equal(a.scopeStops.length, 2)
  assert.equal(a.context().required, true)
  assert.equal(a.text(), `${GUIDANCE}\n\n${new MemoryStore().readIndex().trim()}`)
  assert.equal(a.setRootCalls(), 0, 'non-chat presets never install a root')

  // minimal -> custom: the injection is released, so the custom preset cannot
  // see memory tools or the required context on the same live Agent.
  h.select(a.agent, 'custom')
  assert.equal(a.tools.size, 0)
  assert.equal(a.contexts.size, 0)

  // custom -> ptc: injected once again with fresh registrations.
  h.select(a.agent, 'ptc')
  assert.deepEqual(a.names(), TOOL_NAMES)
  assert.equal(a.contexts.size, 1)
  assert.equal(a.registerCalls(), 6)
  assert.equal(a.context().required, true)
  assert.equal(a.scopeStops.length, 3)

  // Selection events for sessions without a live Agent are ignored safely.
  for (const fn of [...(h.handlers.get('agent-preset/selected') ?? [])]) {
    assert.doesNotThrow(() => fn('s-no-live-agent', 'standard'))
  }

  // A late duplicate created for the already-injected live Agent is still a
  // no-op, and no warning was emitted during any reconciliation.
  await h.emitCreated(a.agent)
  assert.equal(a.registerCalls(), 6)
  assert.equal(a.contexts.size, 1)
  assert.equal(h.warnings.length, 0)
})

// ---------------------------------------------------------------------------
// chat: deferred filtered root
// ---------------------------------------------------------------------------

test('chat defers to agent/status:running: no attach/setRoot before, filtered root + two tools after', async t => {
  const h = createRuntimeHost(t)
  assert.equal((h.handlers.get('agent/status') ?? []).length, 1)
  const a = h.makeAgent({ id: 's-chat', preset: 'chat' })
  await h.emitCreated(a.agent)
  assert.equal(a.tools.size, 0)
  assert.equal(a.contexts.size, 0)
  assert.equal(a.setRootCalls(), 0)
  assert.equal(a.rootInstalled(), false)

  // Non-running statuses do nothing.
  h.emitStatus(a.agent, 'idle')
  h.emitStatus(a.agent, 'ready')
  assert.equal(a.setRootCalls(), 0)
  assert.equal(a.tools.size, 0)
  assert.equal(a.contexts.size, 0)

  // First turn: the registry enters running synchronously; the listener
  // installs the filtered root first and then the context + two tools.
  h.emitStatus(a.agent, 'running')
  assert.equal(a.setRootCalls(), 1)
  assert.equal(a.rootInstalled(), true)
  assert.equal(a.scopeStops.length, 1)
  assert.equal(a.registerCalls(), 2)
  assert.equal(a.tools.size, 2)
  assert.equal(a.contexts.size, 1)
  const context = a.context()
  assert.equal(context.name, CONTEXT_NAME)
  assert.equal(context.order, 500)
  assert.equal(context.required, true)
  assert.equal(context.interpolate, false)
  assert.equal(a.text(), `${GUIDANCE}\n\n${new MemoryStore().readIndex().trim()}`)

  // The filtered native root admits chat's two official tools + our two and
  // filters out everything else (cua_run_code, bash, read_file, ...).
  assert.deepEqual(a.toolNames(), ['memory_recall', 'memory_write', 'web_fetch', 'web_search'])
  assert.ok(a.toolService.get('web_search'))
  assert.ok(a.toolService.get('web_fetch'))
  assert.ok(a.toolService.get('memory_recall'))
  assert.ok(a.toolService.get('memory_write'))
  for (const hidden of ['cua_run_code', 'bash', 'read_file']) assert.equal(a.toolService.get(hidden), undefined, hidden)

  // Further running statuses / a repeated selection of the same chat preset
  // do not reinstall the root or duplicate tools/context.
  h.emitStatus(a.agent, 'running')
  h.select(a.agent, 'chat')
  h.emitStatus(a.agent, 'running')
  assert.equal(a.setRootCalls(), 1)
  assert.equal(a.registerCalls(), 2)
  assert.equal(a.contexts.size, 1)
  assert.equal(a.tools.size, 2)
  assert.equal(a.rootDisposeCalls(), 0)
  assert.equal(a.scopeStops.length, 1)
  assert.equal(h.warnings.length, 0)
})

test('blank-session switches: chat never installs early; standard->chat releases then installs at running; chat->ptc attaches directly', async t => {
  const h = createRuntimeHost(t)

  // chat (blank) -> custom: neither created nor selected installs root or tools.
  const c1 = h.makeAgent({ id: 's-chat-custom', preset: 'chat' })
  await h.emitCreated(c1.agent)
  h.select(c1.agent, 'custom')
  assert.equal(c1.setRootCalls(), 0)
  assert.equal(c1.rootInstalled(), false)
  assert.equal(c1.tools.size, 0)
  assert.equal(c1.contexts.size, 0)
  h.emitStatus(c1.agent, 'running') // custom preset: the status handler ignores it
  assert.equal(c1.setRootCalls(), 0)
  assert.equal(c1.tools.size, 0)
  assert.equal(c1.contexts.size, 0)

  // chat (blank) -> ptc: an allowed non-chat preset attaches immediately on
  // the selection event, without any chat root.
  const c2 = h.makeAgent({ id: 's-chat-ptc', preset: 'chat' })
  await h.emitCreated(c2.agent)
  h.select(c2.agent, 'ptc')
  assert.equal(c2.setRootCalls(), 0)
  assert.equal(c2.rootInstalled(), false)
  assert.deepEqual(c2.names(), TOOL_NAMES)
  assert.equal(c2.contexts.size, 1)
  assert.equal(c2.scopeStops.length, 1)
  h.emitStatus(c2.agent, 'running')
  assert.equal(c2.setRootCalls(), 0)
  assert.deepEqual(c2.names(), TOOL_NAMES)
  assert.equal(c2.contexts.size, 1)

  // standard (attached at created) -> chat (blank): the old injection is
  // released on selection; nothing is attached or installed until running.
  const c3 = h.makeAgent({ id: 's-standard-chat', preset: 'standard' })
  await h.emitCreated(c3.agent)
  assert.deepEqual(c3.names(), TOOL_NAMES)
  assert.equal(c3.contexts.size, 1)
  assert.equal(c3.registerCalls(), 2)
  h.select(c3.agent, 'chat')
  assert.equal(c3.tools.size, 0)
  assert.equal(c3.contexts.size, 0)
  assert.equal(c3.setRootCalls(), 0)
  assert.equal(c3.rootInstalled(), false)
  assert.equal(c3.scopeStops.length, 1) // the released standard effect only

  h.emitStatus(c3.agent, 'running')
  assert.equal(c3.setRootCalls(), 1)
  assert.equal(c3.rootInstalled(), true)
  assert.equal(c3.scopeStops.length, 2) // released standard effect + one chat effect
  assert.equal(c3.registerCalls(), 4)
  assert.deepEqual(c3.names(), TOOL_NAMES)
  assert.equal(c3.contexts.size, 1)
  assert.equal(c3.context().required, true)
  assert.deepEqual(c3.toolNames(), ['memory_recall', 'memory_write', 'web_fetch', 'web_search'])

  // chat (running) -> standard: the chat root stays on the Agent scope, the
  // memory context/tools are rebuilt for the new preset.
  h.select(c3.agent, 'standard')
  assert.equal(c3.rootInstalled(), true)
  assert.equal(c3.rootDisposeCalls(), 0)
  assert.deepEqual(c3.names(), TOOL_NAMES)
  assert.equal(c3.contexts.size, 1)
  assert.equal(c3.registerCalls(), 6)
  assert.equal(c3.setRootCalls(), 1)
  // The root still filters the tools even though the live preset is now standard.
  assert.deepEqual(c3.toolNames(), ['memory_recall', 'memory_write', 'web_fetch', 'web_search'])
  assert.equal(h.warnings.length, 0)
})

test('chat filtered root survives plugin unload/HMR and is recycled only with the Agent scope; HMR does not setRoot twice', async t => {
  const h = createRuntimeHost(t, { start: false })
  const baseline = memoryEvents.listenerCount('change')
  h.start()
  assert.equal(memoryEvents.listenerCount('change'), baseline + 1)

  const chat = h.makeAgent({ id: 's-chat-root', preset: 'chat' })
  const standard = h.makeAgent({ id: 's-standard-unload', preset: 'standard' })
  const custom = h.makeAgent({ id: 's-custom-unload', preset: 'custom' })
  await h.emitCreated(chat.agent)
  await h.emitCreated(standard.agent)
  await h.emitCreated(custom.agent)
  h.emitStatus(chat.agent, 'running')
  assert.equal(chat.rootInstalled(), true)
  assert.equal(chat.rootDisposeCalls(), 0)
  assert.deepEqual(chat.names(), TOOL_NAMES)
  assert.deepEqual(standard.names(), TOOL_NAMES)
  assert.equal(custom.tools.size, 0)

  // Plugin unload: memory tools/context are released and listeners removed,
  // but the chat root and chat's official tools stay available on the Agent.
  h.disposeHost()
  assert.equal(chat.tools.size, 0)
  assert.equal(chat.contexts.size, 0)
  assert.equal(standard.tools.size, 0)
  assert.equal(standard.contexts.size, 0)
  assert.equal(chat.rootInstalled(), true)
  assert.equal(chat.rootDisposeCalls(), 0)
  assert.deepEqual(chat.toolNames(), ['web_fetch', 'web_search'])
  assert.ok(chat.toolService.get('web_fetch'))
  assert.ok(chat.toolService.get('web_search'))
  assert.equal(chat.toolService.get('cua_run_code'), undefined)
  assert.equal((h.handlers.get('agent/created') ?? []).length, 0)
  assert.equal((h.handlers.get('agent-preset/selected') ?? []).length, 0)
  assert.equal((h.handlers.get('agent/status') ?? []).length, 0)
  assert.equal(memoryEvents.listenerCount('change'), baseline)
  assert.equal(h.effects.length, 0)
  h.disposeHost() // idempotent
  assert.equal(chat.rootDisposeCalls(), 0)

  // HMR: a fresh plugin application on the same live Agent scopes. The chat
  // root is still installed (WeakSet marker), so running re-attaches only the
  // memory context/tools and never calls setRoot a second time.
  h.restart()
  assert.equal(memoryEvents.listenerCount('change'), baseline + 1)
  assert.equal((h.handlers.get('agent/created') ?? []).length, 1)
  h.emitStatus(chat.agent, 'running')
  assert.equal(chat.setRootCalls(), 1)
  assert.equal(chat.rootDisposeCalls(), 0)
  assert.equal(chat.rootInstalled(), true)
  assert.equal(chat.scopeStops.length, 2) // released pre-unload effect + the HMR effect
  assert.equal(chat.registerCalls(), 4)
  assert.deepEqual(chat.names(), TOOL_NAMES)
  assert.equal(chat.contexts.size, 1)
  assert.equal(chat.text(), `${GUIDANCE}\n\n${new MemoryStore().readIndex().trim()}`)
  assert.deepEqual(chat.toolNames(), ['memory_recall', 'memory_write', 'web_fetch', 'web_search'])

  // Replayed lifecycle events re-attach the standard Agent with fresh objects.
  await h.emitCreated(standard.agent)
  assert.equal(standard.registerCalls(), 4)
  assert.deepEqual(standard.names(), TOOL_NAMES)
  assert.equal(standard.contexts.size, 1)
  assert.equal(chat.rootDisposeCalls(), 0)
  assert.equal(h.warnings.length, 0)

  // A second unload releases memory again without touching the chat root.
  h.disposeHost()
  assert.equal(chat.tools.size, 0)
  assert.equal(chat.contexts.size, 0)
  assert.equal(chat.rootInstalled(), true)
  assert.equal(chat.rootDisposeCalls(), 0)
  assert.equal(memoryEvents.listenerCount('change'), baseline)

  // The Agent scope's own teardown finally disposes the root, once.
  chat.disposeScope()
  assert.equal(chat.rootDisposeCalls(), 1)
  assert.equal(chat.rootInstalled(), false)
  // Late Agent teardown after plugin unload is still safe.
  assert.doesNotThrow(() => standard.disposeScope())
  assert.equal(h.warnings.length, 0)
})

// ---------------------------------------------------------------------------
// Failures roll back and never block conversation
// ---------------------------------------------------------------------------

test('registration failures are caught, warned, rolled back and never reject agent/created or status', async t => {
  const h = createRuntimeHost(t)

  // Context registered, first tool registered, second tool throws → both the
  // context and the first tool are rolled back.
  const bad = h.makeAgent({ id: 's-bad', preset: 'standard', failAtToolRegister: 2 })
  await assert.doesNotReject(() => h.emitCreated(bad.agent))
  assert.equal(bad.registerCalls(), 2)
  assert.equal(bad.tools.size, 0)
  assert.equal(bad.contexts.size, 0)
  assert.equal(bad.scopeStops.length, 0)
  assert.match(h.warnings.join('\n'), /register boom/)
  assert.match(h.warnings.join('\n'), /long-term memory/)

  // A failing context registration registers no tool at all.
  const badContext = h.makeAgent({ id: 's-bad-context', preset: 'standard', failAtContext: true })
  await assert.doesNotReject(() => h.emitCreated(badContext.agent))
  assert.equal(badContext.contextCalls(), 1)
  assert.equal(badContext.registerCalls(), 0)
  assert.equal(badContext.contexts.size, 0)
  assert.equal(badContext.tools.size, 0)
  assert.match(h.warnings.join('\n'), /context boom/)

  // Later Agents still get injected normally.
  const good = h.makeAgent({ id: 's-good', preset: 'standard' })
  await h.emitCreated(good.agent)
  assert.equal(good.contexts.size, 1)
  assert.equal(good.tools.size, 2)

  // chat setRoot failure: status is synchronous and must not throw; no tools
  // or context are left behind, and a later chat Agent still works.
  const badChat = h.makeAgent({ id: 's-bad-chat', preset: 'chat', failAtSetRoot: true })
  await assert.doesNotReject(() => h.emitCreated(badChat.agent))
  assert.doesNotThrow(() => h.emitStatus(badChat.agent, 'running'))
  assert.equal(badChat.setRootCalls(), 1)
  assert.equal(badChat.rootInstalled(), false)
  assert.equal(badChat.tools.size, 0)
  assert.equal(badChat.contexts.size, 0)
  assert.match(h.warnings.join('\n'), /setRoot boom/)

  const goodChat = h.makeAgent({ id: 's-good-chat', preset: 'chat' })
  await h.emitCreated(goodChat.agent)
  h.emitStatus(goodChat.agent, 'running')
  assert.equal(goodChat.rootInstalled(), true)
  assert.equal(goodChat.rootDisposeCalls(), 0)
  assert.deepEqual(goodChat.names(), TOOL_NAMES)
  assert.equal(goodChat.contexts.size, 1)
  assert.deepEqual(goodChat.toolNames(), ['memory_recall', 'memory_write', 'web_fetch', 'web_search'])
})

// ---------------------------------------------------------------------------
// Memory switch linkage
// ---------------------------------------------------------------------------

test('turning memory off releases tools/context immediately and blocks new injections; turning it on restores known Agents', async t => {
  const h = createRuntimeHost(t, { start: false })
  const baseline = memoryEvents.listenerCount('change')
  h.start()
  assert.equal(memoryEvents.listenerCount('change'), baseline + 1)

  const a = h.makeAgent({ id: 's-std', preset: 'standard' })
  const b = h.makeAgent({ id: 's-min', preset: 'minimal' })
  const c = h.makeAgent({ id: 's-chat-root', preset: 'chat' })
  const d = h.makeAgent({ id: 's-custom', preset: 'custom' })
  const e = h.makeAgent({ id: 's-chat-norun', preset: 'chat' })
  for (const agent of [a, b, c, d, e]) await h.emitCreated(agent.agent)
  h.emitStatus(c.agent, 'running')

  assert.deepEqual(a.names(), TOOL_NAMES)
  assert.deepEqual(b.names(), TOOL_NAMES)
  assert.deepEqual(c.names(), TOOL_NAMES)
  assert.equal(c.rootInstalled(), true)
  assert.equal(c.setRootCalls(), 1)
  assert.equal(d.tools.size, 0)
  assert.equal(e.tools.size, 0)
  assert.equal(e.contexts.size, 0)
  assert.equal(e.setRootCalls(), 0)

  // A live Agent that is disposed before the switch change must be forgotten:
  // it must not come back when memory is turned on again.
  const disposed = h.makeAgent({ id: 's-disposed', preset: 'standard' })
  await h.emitCreated(disposed.agent)
  assert.deepEqual(disposed.names(), TOOL_NAMES)
  assert.equal(disposed.registerCalls(), 2)
  disposed.disposeScope()
  assert.equal(disposed.tools.size, 0)
  assert.equal(disposed.contexts.size, 0)

  // Turn memory off through the real core switch (writes state.json and emits
  // memoryEvents 'change'). Everything injected is released synchronously.
  h.enabled(false)
  assert.equal(isMemoryEnabled(), false)
  for (const agent of [a, b, c]) {
    assert.equal(agent.tools.size, 0)
    assert.equal(agent.contexts.size, 0)
  }
  // The chat root stays installed for the Agent's lifetime, exposing only its
  // official web tools while memory is off.
  assert.equal(c.rootInstalled(), true)
  assert.equal(c.rootDisposeCalls(), 0)
  assert.deepEqual(c.toolNames(), ['web_fetch', 'web_search'])
  assert.equal(c.toolService.get('memory_recall'), undefined)
  assert.equal(d.tools.size, 0)

  // New Agents get nothing while memory is off; chat does not even get a root.
  const f = h.makeAgent({ id: 's-new-std', preset: 'standard' })
  await h.emitCreated(f.agent)
  assert.equal(f.tools.size, 0)
  assert.equal(f.contexts.size, 0)
  assert.equal(f.registerCalls(), 0)
  const g = h.makeAgent({ id: 's-new-chat', preset: 'chat' })
  await h.emitCreated(g.agent)
  h.emitStatus(g.agent, 'running')
  assert.equal(g.tools.size, 0)
  assert.equal(g.contexts.size, 0)
  assert.equal(g.setRootCalls(), 0)
  assert.equal(g.rootInstalled(), false)
  assert.equal(g.registerCalls(), 0)

  // Turn memory back on: known allowed Agents are restored with fresh
  // registrations; chat restores on its already installed root without a
  // second setRoot; a chat Agent without a root waits for its next running.
  h.enabled(true)
  assert.equal(isMemoryEnabled(), true)
  for (const agent of [a, b, c]) {
    assert.deepEqual(agent.names(), TOOL_NAMES)
    assert.equal(agent.contexts.size, 1)
  }
  assert.equal(a.registerCalls(), 4)
  assert.equal(b.registerCalls(), 4)
  assert.equal(a.context().required, true)
  assert.equal(a.context().interpolate, false)
  assert.equal(c.registerCalls(), 4)
  assert.equal(c.setRootCalls(), 1)
  assert.equal(c.rootInstalled(), true)
  assert.equal(c.rootDisposeCalls(), 0)
  assert.deepEqual(c.toolNames(), ['memory_recall', 'memory_write', 'web_fetch', 'web_search'])

  // F was created while off but is a known allowed Agent: restored now.
  assert.deepEqual(f.names(), TOOL_NAMES)
  assert.equal(f.contexts.size, 1)
  assert.equal(f.registerCalls(), 2)

  // E (chat, never ran) still has no root and is not attached; D is custom.
  assert.equal(e.tools.size, 0)
  assert.equal(e.contexts.size, 0)
  assert.equal(e.setRootCalls(), 0)
  assert.equal(d.tools.size, 0)
  assert.equal(d.contexts.size, 0)

  // G (chat, created and "running" while off) installs its root on the next
  // running event, and gets memory tools/context together with the root.
  assert.equal(g.tools.size, 0)
  h.emitStatus(g.agent, 'running')
  assert.equal(g.setRootCalls(), 1)
  assert.equal(g.rootInstalled(), true)
  assert.equal(g.registerCalls(), 2)
  assert.deepEqual(g.names(), TOOL_NAMES)
  assert.equal(g.contexts.size, 1)
  assert.deepEqual(g.toolNames(), ['memory_recall', 'memory_write', 'web_fetch', 'web_search'])
  h.emitStatus(g.agent, 'running')
  assert.equal(g.setRootCalls(), 1)
  assert.equal(g.registerCalls(), 2)

  // E it turns out never had a root installed while off; running now works.
  h.emitStatus(e.agent, 'running')
  assert.equal(e.setRootCalls(), 1)
  assert.deepEqual(e.names(), TOOL_NAMES)
  assert.equal(e.contexts.size, 1)

  // The disposed Agent was forgotten and is not re-injected.
  assert.equal(disposed.tools.size, 0)
  assert.equal(disposed.contexts.size, 0)
  assert.equal(disposed.registerCalls(), 2)

  // Toggling to the same value is a no-op (no duplicate registrations).
  h.enabled(true)
  assert.equal(a.registerCalls(), 4)
  assert.equal(c.registerCalls(), 4)
  assert.equal(g.registerCalls(), 2)
  assert.equal(h.warnings.length, 0)

  // A second off/on cycle still works and releases/restores the same set.
  h.enabled(false)
  for (const agent of [a, b, c, f, g, e]) {
    assert.equal(agent.tools.size, 0)
    assert.equal(agent.contexts.size, 0)
  }
  assert.equal(c.rootInstalled(), true)
  h.enabled(true)
  assert.equal(a.registerCalls(), 6)
  assert.equal(c.registerCalls(), 6)
  assert.equal(c.setRootCalls(), 1)
  for (const agent of [a, b, c, f, g, e]) {
    assert.deepEqual(agent.names(), TOOL_NAMES)
    assert.equal(agent.contexts.size, 1)
  }
  assert.equal(h.warnings.length, 0)
})

// ---------------------------------------------------------------------------
// Broken store: warn at activation, short fallback context at render time
// ---------------------------------------------------------------------------

test('store.ensure failure at activation only warns; context falls back to a short notice and recovers', async t => {
  const originalEnsure = MemoryStore.prototype.ensure
  const originalReadIndex = MemoryStore.prototype.readIndex
  let ensureFails = true
  let indexFails = false
  assert.equal(typeof originalEnsure, 'function')
  assert.equal(typeof originalReadIndex, 'function')
  MemoryStore.prototype.ensure = function patchedEnsure(...args) {
    if (ensureFails) throw new Error('ensure boom')
    return originalEnsure.apply(this, args)
  }
  MemoryStore.prototype.readIndex = function patchedReadIndex(...args) {
    if (indexFails) throw new Error('index boom')
    return originalReadIndex.apply(this, args)
  }
  try {
    const h = createRuntimeHost(t, { start: false })
    assert.doesNotThrow(() => h.start())
    assert.equal(h.warnings.length, 1)
    assert.match(h.warnings.join('\n'), /ensure boom/)

    const a = h.makeAgent({ id: 's-fallback', preset: 'standard' })
    await assert.doesNotReject(() => h.emitCreated(a.agent))
    assert.deepEqual(a.names(), TOOL_NAMES)
    assert.equal(a.contexts.size, 1)
    const unavailable = a.text()
    assert.equal(unavailable, runtime.UNAVAILABLE_TEXT)
    assert.doesNotMatch(unavailable, /Nine topics|memory_write: autonomous maintenance/)
    assert.ok(unavailable.length < 300)

    // ensure recovers, but readIndex still throws → still only the short notice.
    ensureFails = false
    indexFails = true
    assert.equal(a.text(), runtime.UNAVAILABLE_TEXT)
    assert.doesNotThrow(() => a.text())

    // Both work again → full guidance + real index, with no re-attachment.
    indexFails = false
    const index = new MemoryStore().readIndex()
    assert.equal(a.text(), `${GUIDANCE}\n\n${index.trim()}`)
    assert.equal(a.contexts.size, 1)
    assert.equal(a.registerCalls(), 2)
    assert.equal(h.warnings.length, 1)
  } finally {
    MemoryStore.prototype.ensure = originalEnsure
    MemoryStore.prototype.readIndex = originalReadIndex
  }
})
