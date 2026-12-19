// Memory Together — Host runtime injection plugin (`dsh-memory-together/runtime`).
//
// The plugin never declares or modifies an Agent preset. Instead it listens
// for `agent/created`, `agent-preset/selected` and `agent/status`, and attaches
// long-term memory at runtime to Agents composed under one of DSH's official
// presets (`standard`, `chat`, `ptc`, `minimal`, `cordis` by default).
//
// For every allowed Agent, one `agent.ctx.effect` owns the required dynamic
// context (`memory-together`: fixed English guidance + the generated
// MEMORY.md index, never any file body) and the two memory tools. A partial
// registration failure rolls the whole group back and only logs a warning.
//
// `chat` is special: its official native tool root filters Agent-scoped
// tools, so on the first `agent/status` with `status === "running"` (and only
// for the allowed chat preset) the same single Agent-scope effect first
// installs a filtered NativeToolRegistry as that Agent's tool root. The root
// lives for the Agent scope's own lifetime; plugin unload/HMR never disposes
// it. Memory context/tools can still be released and re-injected independently.
//
// The memory master switch (`memoryEvents` `change`) is linked live: turning
// memory off releases every known Agent's context/tools immediately (chat
// roots stay), new Agents get nothing while off, and turning it back on
// restores known allowed Agents.

import { readFileSync } from 'node:fs'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { MemoryStore, memoryEvents, isMemoryEnabled } from './memory-store.mjs'
import { createMemoryTools, MEMORY_TOOL_NAMES } from './memory-tools.mjs'

/** Cordis plugin name (diagnostics only). */
export const name = 'memory-together-runtime'

/** Host services required before this plugin activates. */
export const inject = ['agentPresets', 'tools', 'systemPrompt', 'agents']

/** Official DSH presets that receive memory injection by default. */
export const DEFAULT_PRESET_IDS = Object.freeze(['standard', 'chat', 'ptc', 'minimal', 'cordis'])

/** The one official preset whose native root filters Agent-scoped tools. */
const CHAT_PRESET = 'chat'

/** Context registration name used on the Agent scope. */
export const CONTEXT_NAME = 'memory-together'

/** Tools visible through the filtered Agent tool root installed for chat. */
export const CHAT_TOOL_ALLOWLIST = Object.freeze(['web_search', 'web_fetch', ...MEMORY_TOOL_NAMES])

/** Returned as the whole context when the memory index cannot be produced. */
export const UNAVAILABLE_TEXT = 'Long-term memory is temporarily unavailable. Continue the conversation without using memory tools this turn.'

const GUIDANCE = readFileSync(new URL('./guidance.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n').trim()

/**
 * Wrap a NativeToolRegistry so `get`/`getAll` expose only the chat allowlist:
 * `web_search`, `web_fetch` and the two memory tools. `register`/`include`
 * delegate to the base registry, which is how `ctx.tools.setRoot` feeds the
 * scoped registrations and how Agent-scope tools registered afterwards become
 * visible through the same root.
 */
export function createChatToolRoot(base = new NativeToolRegistry('memory-together chat tool root')) {
  const allowed = new Set(CHAT_TOOL_ALLOWLIST)
  return {
    register: tool => base.register(tool),
    include: registry => base.include(registry),
    get: (toolName, scope) => allowed.has(toolName) ? base.get(toolName, scope) : undefined,
    getAll: scope => base.getAll(scope).filter(tool => allowed.has(tool.name)),
  }
}

// Chat roots already installed on an Agent scope. The marker survives this
// module being re-evaluated on plugin HMR, because the root itself stays on
// the Agent scope and must never be installed twice in one scope.
const CHAT_ROOTS_KEY = Symbol.for('memory-together.runtime.chat-roots')
const chatRoots = (globalThis[CHAT_ROOTS_KEY] ??= new WeakSet())

/**
 * Resolve the preset allowlist from plugin config. `config.presets`
 * optionally overrides the default five ids and must be an array of non-empty
 * strings; an empty array disables injection everywhere.
 */
export function resolvePresetIds(config = {}) {
  if (config === undefined || config === null) return [...DEFAULT_PRESET_IDS]
  if (typeof config !== 'object' || Array.isArray(config)) {
    throw new TypeError('memory-together/runtime: plugin config must be an object (optionally with a presets string array).')
  }
  if (config.presets === undefined) return [...DEFAULT_PRESET_IDS]
  if (!Array.isArray(config.presets)) {
    throw new TypeError('memory-together/runtime: config.presets must be an array of strings.')
  }
  const ids = []
  for (const value of config.presets) {
    if (typeof value !== 'string' || !value.trim()) {
      throw new TypeError('memory-together/runtime: every item in config.presets must be a non-empty string.')
    }
    const id = value.trim()
    if (!ids.includes(id)) ids.push(id)
  }
  return ids
}

/**
 * Read the preset an Agent is actually composed under. The live composition
 * (`composedPreset`) is authoritative and works even before the session log
 * records the choice; the recorded session selection is only a fallback.
 * Missing or unknown presets return null and are never injected.
 */
export function resolveAgentPreset(agentPresets, agent) {
  try {
    const composed = typeof agentPresets?.composedPreset === 'function'
      ? agentPresets.composedPreset(agent?.ctx) : undefined
    if (typeof composed === 'string' && composed) return composed
  } catch { /* fall through to the recorded selection */ }
  try {
    const recorded = typeof agentPresets?.presetForSession === 'function'
      ? agentPresets.presetForSession(agent?.session) : null
    if (typeof recorded === 'string' && recorded) return recorded
  } catch { /* no recorded selection */ }
  return null
}

// Diagnostics must never escape into Agent creation or teardown. Accept both
// a Cordis-style logger object (`ctx.logger.warn`) and a logger factory.
function warnWith(logger, message, error) {
  const detail = error instanceof Error && error.message ? error.message
    : error === undefined || error === null ? '' : String(error)
  const text = detail ? `${message}: ${detail}` : message
  try {
    let target = logger
    if (target && typeof target.warn !== 'function' && typeof target === 'function') target = target('memory-together')
    if (target && typeof target.warn === 'function') { target.warn(text); return }
  } catch { /* fall through to console */ }
  try { console.warn(text) } catch { /* ignore */ }
}

// Stable runtime key for an Agent: its session id when present, then its own
// id, otherwise the Agent object itself.
function agentKey(agent) {
  if (typeof agent?.session?.id === 'string' && agent.session.id) return agent.session.id
  if (typeof agent?.id === 'string' && agent.id) return agent.id
  return agent
}

// Weak reference so the known-Agent list used for switch restoration does not
// keep disposed Agents alive. Node 24 always has WeakRef; the fallback only
// keeps the module usable on an older runtime.
function weakRef(value) {
  return typeof WeakRef === 'function' ? new WeakRef(value) : { deref: () => value }
}

// Required context text: fixed English guidance followed by the freshly
// generated index (titles and descriptions only). A store failure degrades to
// a short unavailable notice instead of breaking the conversation.
function contextText(store) {
  try {
    const summary = store.ensure()
    let index = typeof store.readIndex === 'function' ? store.readIndex() : undefined
    if ((typeof index !== 'string' || !index.trim()) && summary && typeof summary.index === 'string') index = summary.index
    if (typeof index !== 'string' || !index.trim()) return UNAVAILABLE_TEXT
    return `${GUIDANCE}\n\n${index.trim()}`
  } catch {
    return UNAVAILABLE_TEXT
  }
}

/**
 * Register the required context and the two tools on one Agent scope, all
 * inside a single `agent.ctx.effect`. Returns an idempotent handle whose
 * `dispose()` releases the whole group. A failure halfway through rolls back
 * every registration already made and rethrows to the caller.
 */
function attachInjection(agent, store, hooks = {}) {
  const agentCtx = agent?.ctx
  if (!agentCtx || typeof agentCtx.effect !== 'function' || typeof agentCtx.tools?.register !== 'function' || typeof agentCtx.systemPrompt?.context !== 'function') {
    throw new TypeError('memory-together/runtime: injection needs agent.ctx.effect, agent.ctx.tools.register and agent.ctx.systemPrompt.context.')
  }
  const warn = typeof hooks.warn === 'function' ? hooks.warn : () => {}
  const cleanups = []
  let released = false
  let internalRelease = false
  let effectDisposer = null

  const cleanup = () => {
    if (released) return
    released = true
    for (const off of cleanups.splice(0).reverse()) {
      try { if (typeof off === 'function') off() } catch (error) { warn('memory-together/runtime: failed to release an Agent registration.', error) }
    }
    if (typeof hooks.onDispose === 'function') {
      try { hooks.onDispose(handle, internalRelease) } catch (error) { warn('memory-together/runtime: Agent injection cleanup callback failed.', error) }
    }
  }

  const handle = {
    agent,
    get disposed() { return released },
    dispose() {
      if (released) return
      internalRelease = true
      if (typeof effectDisposer === 'function') {
        try { effectDisposer() } catch (error) { warn('memory-together/runtime: failed to dispose the Agent injection effect.', error) }
      }
      // Safety net for an effect implementation whose disposer does not run
      // the returned cleanup synchronously; cleanup is idempotent.
      cleanup()
    },
  }

  const mount = () => {
    try {
      // chat installs its filtered tool root first, inside this same effect.
      // Its disposer is deliberately not pushed into `cleanups`: the root is
      // owned by the Agent scope and must survive plugin unload/HMR, preset
      // switches and switch-off/restore cycles.
      if (typeof hooks.beforeRegister === 'function') hooks.beforeRegister(agentCtx)
      cleanups.push(agentCtx.systemPrompt.context({
        name: CONTEXT_NAME,
        order: 500,
        required: true,
        interpolate: false,
        text: () => contextText(store),
      }))
      for (const definition of createMemoryTools(store)) cleanups.push(agentCtx.tools.register(definition))
    } catch (error) {
      internalRelease = true
      cleanup()
      throw error
    }
    return cleanup
  }

  try {
    effectDisposer = agentCtx.effect(mount)
  } catch (error) {
    internalRelease = true
    cleanup()
    throw error
  }
  return handle
}

/**
 * Cordis Host plugin entry. Subscribes to Agent lifecycle events and keeps
 * memory injections in sync with the live preset and the memory master switch.
 */
export function apply(ctx, config = {}) {
  // Validate config before touching memory or registering anything, so a bad
  // override fails activation instead of silently injecting nowhere.
  const allowed = new Set(resolvePresetIds(config))
  const logger = ctx?.logger
  const warn = (message, error) => warnWith(logger, message, error)

  const store = new MemoryStore()
  // Best-effort initialization: a broken data directory only warns and never
  // blocks the plugin or conversation. The context re-attempts ensure().
  try { store.ensure() } catch (error) { warn('memory-together/runtime: failed to initialize long-term memory; will retry later.', error) }

  let enabledNow = true
  try { enabledNow = isMemoryEnabled() !== false } catch (error) {
    warn('memory-together/runtime: failed to read the memory switch; treating memory as enabled.', error)
  }

  // key -> { agent, handle, preset } for live injections.
  const entries = new Map()
  // key -> { ref: WeakRef<agent> } for allowed or previously seen Agents, so
  // turning memory back on can restore them. Dead references are pruned.
  const known = new Map()
  let disposed = false

  const pruneKnown = () => {
    for (const [key, info] of known) if (!info.ref.deref()) known.delete(key)
  }

  const trackAgent = agent => {
    const key = agentKey(agent)
    const current = known.get(key)
    if (!current || current.ref.deref() !== agent) known.set(key, { ref: weakRef(agent) })
    return key
  }

  const releaseEntry = entry => {
    try { entry?.handle?.dispose?.() } catch (error) { warn('memory-together/runtime: failed to release an Agent injection.', error) }
  }

  const dropEntry = (key, entry) => {
    releaseEntry(entry)
    if (entries.get(key) === entry) entries.delete(key)
  }

  const attachAgent = (agent, key, preset, options = {}) => {
    if (disposed || !enabledNow) return
    const handle = attachInjection(agent, store, {
      warn,
      beforeRegister: options.beforeRegister,
      onDispose: (releasedHandle, internal) => {
        const current = entries.get(key)
        if (current && current.handle === releasedHandle) entries.delete(key)
        // A scope disposal (as opposed to our own release for a switch or
        // preset change) means the Agent is gone: stop tracking it. A failed
        // mount is also internal and keeps the WeakRef for a later retry.
        if (!internal) {
          const info = known.get(key)
          if (info && info.ref.deref() === agent) known.delete(key)
        }
      },
    })
    if (handle && !handle.disposed) entries.set(key, { agent, handle, preset })
  }

  // Install the filtered chat root and the memory context/tools inside one
  // Agent-scope effect. The setRoot disposer is deliberately neither stored
  // nor returned: it belongs to the Agent scope for the Agent's whole
  // lifetime, so plugin unload/HMR or a preset switch keeps chat's official
  // web tools while our context/tools can be released and rebuilt
  // independently. The WeakSet marker prevents a second setRoot after HMR,
  // restore or a failed partial registration.
  const ensureChatInjection = (agent, key) => {
    const existing = entries.get(key)
    if (existing && existing.agent === agent && existing.preset === CHAT_PRESET && !existing.handle.disposed) return
    if (existing) dropEntry(key, existing)
    const agentCtx = agent?.ctx
    if (!agentCtx || typeof agentCtx.tools?.setRoot !== 'function' || typeof agentCtx.effect !== 'function') {
      throw new TypeError('memory-together/runtime: chat injection needs agent.ctx.tools.setRoot and agent.ctx.effect.')
    }
    attachAgent(agent, key, CHAT_PRESET, {
      beforeRegister: ctx => {
        if (!chatRoots.has(ctx)) {
          ctx.tools.setRoot(createChatToolRoot(new NativeToolRegistry('memory-together chat tool root')))
          chatRoots.add(ctx)
        }
      },
    })
  }

  // Reconcile one live Agent with its actual preset and the switch.
  // mode: 'event' (created/selected), 'running' (agent/status running) or
  // 'restore' (memory switched back on).
  const syncAgent = (agent, mode = 'event') => {
    if (disposed || !agent || typeof agent !== 'object') return
    const key = trackAgent(agent)
    let existing = entries.get(key)

    // A new Agent object for the same session/di replaces the old injection.
    if (existing && existing.agent !== agent) {
      dropEntry(key, existing)
      existing = undefined
    }

    const preset = resolveAgentPreset(ctx?.agentPresets, agent)
    const allowedNow = enabledNow && typeof preset === 'string' && allowed.has(preset)

    if (!allowedNow) {
      if (existing) dropEntry(key, existing)
      return
    }

    if (preset === CHAT_PRESET) {
      // chat is deferred: its official native root filters Agent-scoped tools,
      // so the filtered root and the memory extension are installed together
      // from the synchronous running hook. On a blank switch to chat, release
      // the old injection here; an existing chat injection is kept on
      // repeated events.
      if (existing && existing.preset === CHAT_PRESET && !existing.handle.disposed) return
      if (existing) dropEntry(key, existing)
      if (mode === 'running') ensureChatInjection(agent, key)
      // Restoring on an already installed chat root: the root outlives the
      // switch, so only the memory context/tools need to be re-attached.
      else if (mode === 'restore' && chatRoots.has(agent.ctx)) attachAgent(agent, key, CHAT_PRESET)
      return
    }

    // Allowed non-chat preset: attach at created/selected, and rebuild fresh
    // registrations when the same live Agent moves to another allowed preset.
    if (existing) {
      if (existing.preset === preset && !existing.handle.disposed) return
      dropEntry(key, existing)
    }
    attachAgent(agent, key, preset)
  }

  const releaseAll = () => {
    for (const [key, entry] of Array.from(entries.entries())) dropEntry(key, entry)
    entries.clear()
  }

  // Reconcile every known live Agent after the memory switch changed.
  const onMemoryChange = payload => {
    try {
      const value = typeof payload === 'boolean' ? payload
        : typeof payload?.enabled === 'boolean' ? payload.enabled
          : undefined
      let next
      if (value !== undefined) next = value
      else {
        try { next = isMemoryEnabled() !== false } catch { next = enabledNow }
      }
      enabledNow = next
      if (!next) {
        releaseAll()
        pruneKnown()
        return
      }
      pruneKnown()
      for (const info of Array.from(known.values())) {
        const agent = info.ref.deref()
        if (!agent) continue
        try { syncAgent(agent, 'restore') } catch (error) {
          warn('memory-together/runtime: failed to restore memory injection for an Agent; ordinary conversation continues.', error)
        }
      }
    } catch (error) {
      warn('memory-together/runtime: failed to apply the memory switch change; ordinary conversation continues.', error)
    }
  }

  const onCreated = payload => {
    try {
      if (payload?.signal?.aborted) return
      syncAgent(payload?.agent, 'event')
    } catch (error) {
      // Never let an injection failure reject agent/created: the official
      // preset must keep working without memory tools/context this round.
      warn('memory-together/runtime: could not inject long-term memory into the Agent; ordinary conversation continues.', error)
    }
  }

  // Emitted after the live Agent was recomposed and the durable selection
  // was appended. Look the live Agent up by session id and reconcile against
  // its actual composed preset.
  const onPresetSelected = sessionId => {
    try {
      const agent = ctx?.agents?.get?.(sessionId)
      if (agent) syncAgent(agent, 'event')
    } catch (error) {
      warn('memory-together/runtime: failed to reconcile memory injection after a preset change; ordinary conversation continues.', error)
    }
  }

  // First turn of a chat Agent: DSH enters `running` synchronously right
  // before the request is assembled. This is the only place the chat root is
  // installed; non-chat presets are handled at created/selected.
  const onAgentStatus = payload => {
    try {
      if (payload?.status !== 'running') return
      if (!enabledNow || !allowed.has(CHAT_PRESET)) return
      const agent = payload?.agent
      if (!agent || typeof agent !== 'object') return
      if (resolveAgentPreset(ctx?.agentPresets, agent) !== CHAT_PRESET) return
      syncAgent(agent, 'running')
    } catch (error) {
      warn('memory-together/runtime: chat memory injection failed; ordinary conversation continues.', error)
    }
  }

  let offCreated = null
  let offSelected = null
  let offStatus = null
  let cleaned = false

  const unsubscribeMemoryChange = () => {
    try {
      if (typeof memoryEvents.off === 'function') memoryEvents.off('change', onMemoryChange)
      else if (typeof memoryEvents.removeListener === 'function') memoryEvents.removeListener('change', onMemoryChange)
    } catch (error) { warn('memory-together/runtime: failed to unsubscribe from memory switch changes.', error) }
  }

  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    disposed = true
    for (const [label, off] of [['agent/created', offCreated], ['agent-preset/selected', offSelected], ['agent/status', offStatus]]) {
      try { if (typeof off === 'function') off() } catch (error) { warn(`memory-together/runtime: failed to remove the ${label} listener.`, error) }
    }
    offCreated = null
    offSelected = null
    offStatus = null
    unsubscribeMemoryChange()
    releaseAll()
    entries.clear()
    known.clear()
  }

  offCreated = ctx.on('agent/created', onCreated)
  offSelected = ctx.on('agent-preset/selected', onPresetSelected)
  offStatus = ctx.on('agent/status', onAgentStatus)
  try {
    memoryEvents.on('change', onMemoryChange)
  } catch (error) {
    warn('memory-together/runtime: failed to subscribe to memory switch changes.', error)
  }
  // Plugin unload/HMR cleanup lives in the plugin's own effect.
  ctx.effect(() => cleanup)
}
