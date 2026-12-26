// Memory Together — Host runtime for native file-tool memory.

import { readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import {
  MemoryStore,
  isMemoryEnabled,
  memoryEvents,
  memoryFilesDirectory,
} from './memory-store.mjs'
import { MemoryMutationGate, SnapshotStore } from './snapshots.mjs'

export const name = 'memory-together-runtime'
export const inject = ['agentPresets', 'systemPrompt', 'agents', 'sandboxPolicy', 'fs', 'tools']
export const DEFAULT_PRESET_IDS = Object.freeze(['standard', 'chat', 'ptc', 'minimal', 'cordis'])
export const CONTEXT_NAME = 'memory-together'

const GUIDANCE = readFileSync(new URL('./guidance.md', import.meta.url), 'utf8')
  .replaceAll('\r\n', '\n')
  .trim()

const BUSY_MESSAGE = 'Memory maintenance is in progress. Retry this write after it finishes.'
const SHELL_TOOL_NAMES = new Set(['bash', 'pwsh'])
const physicalPath = value => {
  const absolute = resolve(value)
  try { return realpathSync.native(absolute) } catch { return absolute }
}
const containsPath = (parent, child) => {
  const rel = relative(parent, child)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}
const shellMayTouchMemory = (toolName, args, memoryDirectory, sessionCwd) => {
  if (!SHELL_TOOL_NAMES.has(toolName) || typeof args?.command !== 'string') return false
  if (args.command.toLowerCase().includes('memory-together')) return true
  if (typeof args.workdir !== 'string' || !args.workdir) return false
  const cwd = typeof sessionCwd === 'string' && sessionCwd ? sessionCwd : process.cwd()
  return containsPath(physicalPath(memoryDirectory), physicalPath(resolve(cwd, args.workdir)))
}

export function resolvePresetIds(config = {}) {
  if (config === undefined || config === null) return [...DEFAULT_PRESET_IDS]
  if (typeof config !== 'object' || Array.isArray(config)) {
    throw new TypeError('memory-together/runtime: plugin config must be an object.')
  }
  if (config.presets === undefined) return [...DEFAULT_PRESET_IDS]
  if (!Array.isArray(config.presets)) {
    throw new TypeError('memory-together/runtime: config.presets must be an array of strings.')
  }
  const ids = []
  for (const value of config.presets) {
    if (typeof value !== 'string' || !value.trim()) {
      throw new TypeError('memory-together/runtime: every preset id must be a non-empty string.')
    }
    const id = value.trim()
    if (!ids.includes(id)) ids.push(id)
  }
  return ids
}

export function resolveAgentPreset(agentPresets, agent) {
  try {
    const composed = typeof agentPresets?.composedPreset === 'function'
      ? agentPresets.composedPreset(agent?.ctx)
      : undefined
    if (typeof composed === 'string' && composed) return composed
  } catch { /* use the recorded selection */ }
  try {
    const recorded = typeof agentPresets?.presetForSession === 'function'
      ? agentPresets.presetForSession(agent?.session)
      : null
    if (typeof recorded === 'string' && recorded) return recorded
  } catch { /* no recorded selection */ }
  return null
}

function warnWith(logger, message, error) {
  const detail = error instanceof Error && error.message
    ? error.message
    : error === undefined || error === null ? '' : String(error)
  const text = detail ? `${message}: ${detail}` : message
  try {
    let target = logger
    if (target && typeof target.warn !== 'function' && typeof target === 'function') {
      target = target('memory-together')
    }
    if (target && typeof target.warn === 'function') {
      target.warn(text)
      return
    }
  } catch { /* fall through */ }
  try { console.warn(text) } catch { /* ignore */ }
}

function busyError() {
  const error = new Error(BUSY_MESSAGE)
  error.code = 'MEMORY_TOGETHER_BUSY'
  return error
}

export async function apply(ctx, config = {}) {
  const allowed = new Set(resolvePresetIds(config))
  const warn = (message, error) => warnWith(ctx?.logger, message, error)
  const store = new MemoryStore()
  const gate = config.mutationGate && typeof config.mutationGate.run === 'function'
    ? config.mutationGate
    : new MemoryMutationGate()
  const snapshots = config.snapshotStore && typeof config.snapshotStore.capture === 'function'
    ? config.snapshotStore
    : new SnapshotStore({ env: process.env, store, gate })

  let memoryDirectory = memoryFilesDirectory()
  let memoryTarget
  const resolveMemoryTarget = async () => {
    memoryDirectory = realpathSync.native(memoryDirectory)
    if (memoryTarget || typeof ctx?.fs?.resolve !== 'function') return
    memoryTarget = await ctx.fs.resolve(memoryDirectory)
  }

  let enabled = false
  try { enabled = isMemoryEnabled() !== false } catch (error) {
    warn('memory-together/runtime: failed to read the memory switch; treating memory as disabled.', error)
  }

  // Per-session state. A preparation promise/text belongs to one turn only.
  const states = new Map()
  // Keep the original disposer until the host confirms revocation.
  const grants = new Map()
  const trackedShellJobs = new Set()
  const activeShellCalls = new Set()
  let disposed = false
  let generation = 0
  const hasPresetRegistry = typeof ctx?.agentPresets?.composedPreset === 'function'
    || typeof ctx?.agentPresets?.presetForSession === 'function'

  const agentAllowed = agent => {
    if (!agent?.session || !enabled) return false
    if (!hasPresetRegistry) return true
    const preset = resolveAgentPreset(ctx?.agentPresets, agent)
    return typeof preset === 'string' && allowed.has(preset)
  }

  const releaseGrant = session => {
    const grant = grants.get(session)
    if (!grant) return
    grant.revoking = true
    // A switch-off or disposal may be the last event for this session.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        grant.dispose()
        grants.delete(session)
        return
      } catch (error) {
        warn('memory-together/runtime: failed to release a memory directory grant.', error)
      }
    }
  }

  const releaseAllGrants = () => {
    for (const session of [...grants.keys()]) releaseGrant(session)
  }

  const closeTurn = state => {
    if (!state) return
    state.open = false
    state.text = ''
    if (state.entry) state.entry.text = ''
  }

  const forget = session => {
    if (!session) return
    closeTurn(states.get(session))
    states.delete(session)
    releaseGrant(session)
  }

  // Settings can be changed by another DSH process. Recheck before
  // reusing a cached context, even when no local event was delivered.
  const reconcile = agent => {
    if (disposed) return false
    const persisted = isMemoryEnabled()
    if (persisted !== enabled) onMemoryChange(persisted)
    if (!enabled) {
      releaseAllGrants()
      return false
    }
    const state = states.get(agent?.session)
    if (state && state.revision !== gate.revision) {
      closeTurn(state)
      releaseGrant(agent.session)
      return false
    }
    return true
  }

  const textForAgent = agent => {
    if (!reconcile(agent)) return ''
    if (disposed || !agent || !agentAllowed(agent)) return ''
    const state = states.get(agent.session)
    return state?.open ? state.text : ''
  }

  const stateFor = session => {
    let state = states.get(session)
    if (!state) {
      state = { open: true, text: '', promise: null, revision: gate.revision }
      states.set(session, state)
    }
    return state
  }

  const syncGrant = agent => {
    const session = agent.session
    let mode
    try { mode = ctx.sandboxPolicy.resolve({ session }).mode } catch (error) {
      warn('memory-together/runtime: failed to resolve the session sandbox mode.', error)
      releaseGrant(session)
      return
    }
    if (mode !== 'workspace-write') {
      releaseGrant(session)
      return
    }
    if (grants.get(session)?.revoking) releaseGrant(session)
    if (grants.has(session)) return
    try {
      const dispose = ctx.sandboxPolicy.registerWritableRoot(session, memoryDirectory)
      if (typeof dispose !== 'function') throw new TypeError('registerWritableRoot did not return a disposer')
      grants.set(session, { dispose, revoking: false })
    } catch (error) {
      warn('memory-together/runtime: failed to grant this session write access to memory/.', error)
    }
  }

  const prepare = (agent, signal) => {
    if (disposed || !agentAllowed(agent)) return Promise.resolve(null)
    const session = agent.session
    const state = stateFor(session)
    if (!state.open) return Promise.resolve(null)
    if (state.promise) {
      if (state.text) syncGrant(agent)
      else if (grants.get(session)?.revoking) releaseGrant(session)
      return state.promise
    }

    const startedIn = generation
    const current = () => !disposed && enabled && generation === startedIn
      && states.get(session) === state && state.open && !signal?.aborted

    // No plugin-earned write grant survives while this turn is being checked.
    releaseGrant(session)
    state.promise = (async () => {
      let capture
      try { capture = await snapshots.capture() } catch {
        return null
      }
      if (!current()) return null
      if (capture?.ok !== true) {
        return null
      }

      let text
      try {
        // Reuse the capture. Only legacy test adapters need a separate lookup.
        await resolveMemoryTarget()
        const index = capture.index ?? (typeof store.readIndex === 'function' ? store.readIndex() : store.ensure()?.index)
        if (typeof index !== 'string' || !index.trim()) throw new Error('memory index is empty')
        text = `${GUIDANCE}\n\nMemory directory: ${memoryDirectory}\n\n${index.trim()}`
      } catch (error) {
        warn('memory-together/runtime: could not prepare memory context for this turn.', error)
        return null
      }
      if (!current()) return null
      state.text = text
      syncGrant(agent)
      return text
    })().catch(error => {
      warn('memory-together/runtime: unexpected memory preparation failure.', error)
      return null
    })
    return state.promise
  }

  const offContext = ctx.systemPrompt.context({
    name: CONTEXT_NAME,
    order: 500,
    required: true,
    interpolate: false,
    text: context => context?.signal?.aborted ? '' : textForAgent(context?.agent),
  })

  const disposers = [offContext]
  const listen = (event, listener, options) => {
    const off = ctx.on(event, listener, options)
    if (typeof off === 'function') disposers.push(off)
    return off
  }

  listen('system-prompt/assemble', async (_presentation, context, next) => {
    // Downstream middleware may outlive this turn, session or plugin.
    const agent = context?.agent
    const session = agent?.session
    const turn = session && !disposed ? stateFor(session) : undefined
    const startedIn = generation
    const assembly = await next()
    try {
      if (!turn || startedIn !== generation || states.get(session) !== turn
          || !reconcile(agent) || context.signal?.aborted || !agentAllowed(agent)) {
        assembly.contexts = assembly.contexts.filter(entry => entry.name !== CONTEXT_NAME)
        return assembly
      }
      const text = await prepare(agent, context.signal)
      if (!text || states.get(session) !== turn || context.signal?.aborted || !reconcile(agent) || textForAgent(agent) !== text) {
        assembly.contexts = assembly.contexts.filter(entry => entry.name !== CONTEXT_NAME)
        return assembly
      }
      // alpha.2 refreshContext retains accepted entries after provider removal.
      // Reuse one revocable entry per turn, including compaction retries.
      turn.entry ??= { name: CONTEXT_NAME, text, interpolate: false }
      const index = assembly.contexts.findIndex(entry => entry.name === CONTEXT_NAME)
      assembly.contexts = assembly.contexts.filter(entry => entry.name !== CONTEXT_NAME)
      assembly.contexts.splice(index < 0 ? assembly.contexts.length : index, 0, turn.entry)
    } catch (error) {
      assembly.contexts = assembly.contexts.filter(entry => entry.name !== CONTEXT_NAME)
      warn('memory-together/runtime: failed to add memory context; conversation continues.', error)
    }
    return assembly
  }, { prepend: true })

  listen('session/event', (session, event) => {
    if (event?.type === 'turn/start') {
      releaseGrant(session)
      closeTurn(states.get(session))
      states.set(session, { open: true, text: '', promise: null, revision: gate.revision })
      return
    }
    if (event?.type === 'turn/end') {
      closeTurn(states.get(session))
      releaseGrant(session)
    }
  })

  listen('session/disposed', session => forget(session))
  listen('agent/disposed', payload => forget(payload?.agent?.session))

  listen('agent-preset/selected', sessionId => {
    try {
      const agent = ctx?.agents?.get?.(sessionId)
      if (!agent || agentAllowed(agent)) return
      forget(agent.session)
    } catch (error) {
      warn('memory-together/runtime: failed to reconcile a preset change.', error)
    }
  })

  const checkWrite = session => {
    const turn = states.get(session)
    // A throwing host disposer may leave the previous writable root active.
    if (grants.get(session)?.revoking || (turn && turn.revision !== gate.revision)) throw busyError()
  }

  const onIntent = (target, actor, next) => {
    if (!memoryTarget || actor?.host !== undefined || typeof actor?.token !== 'symbol') return next()
    let inside = false
    try { inside = ctx.fs.contains(memoryTarget, target) } catch (error) {
      warn('memory-together/runtime: could not classify a native file write.', error)
      return next()
    }
    if (!inside) return next()
    checkWrite(actor.agent?.session)
    if (!gate.beginNativeWrite(actor.token)) throw busyError()
    return next()
  }

  listen('fs/write-intent', onIntent, { prepend: true })
  listen('fs/edit-intent', onIntent, { prepend: true })
  listen('fs/delete-intent', onIntent, { prepend: true })
  listen('tools/execute', async (exec, next) => {
    const touchesMemory = exec?.host === undefined
      && shellMayTouchMemory(
        exec?.name,
        exec?.arguments,
        memoryDirectory,
        exec?.agent?.session?.header?.cwd,
      )
    const callId = touchesMemory && typeof exec?.callId === 'string' ? exec.callId : null
    const call = callId && { callId, owner: exec.agent?.id }
    if (call) activeShellCalls.add(call)
    const shell = touchesMemory && typeof exec?.token === 'symbol'
    try {
      if (shell) checkWrite(exec.agent?.session)
      if (shell && !gate.beginNativeWrite(exec.token)) throw busyError()
      return await next()
    } finally {
      if (call) activeShellCalls.delete(call)
      if (typeof exec?.token === 'symbol') gate.endNativeWrite(exec.token)
    }
  }, { prepend: true })

  const jobs = typeof ctx?.get === 'function' ? ctx.get('jobs') : ctx?.jobs
  if (typeof jobs?.events?.subscribe === 'function') {
    try {
      const offJobs = jobs.events.subscribe({ owners: 'all' }, event => {
        const job = event?.job
        const callId = job?.toolCall?.callId
        // Detach changes visibility only. Keep the original writer until settlement.
        if (disposed || !job || event.type === 'detached') return
        if (event.type === 'registered') {
          if (trackedShellJobs.has(job.id) || ![...activeShellCalls].some(call =>
            call.callId === callId && call.owner === job.owner)) return
          if (!gate.beginNativeWrite(job.id)) {
            try { jobs.kill(job.id, job.owner, BUSY_MESSAGE) } catch { /* the tool preflight normally blocks this */ }
            return
          }
          trackedShellJobs.add(job.id)
          return
        }
        if ((event.type === 'settled' || event.type === 'removed') && trackedShellJobs.delete(job.id)) {
          gate.endNativeWrite(job.id)
        }
      })
      if (typeof offJobs === 'function') disposers.push(offJobs)
    } catch (error) {
      warn('memory-together/runtime: could not track background shell jobs.', error)
    }
  }

  function onMemoryChange(payload) {
    try {
      enabled = typeof payload === 'boolean'
        ? payload
        : typeof payload?.enabled === 'boolean' ? payload.enabled : isMemoryEnabled() !== false
      generation += 1
      for (const state of states.values()) closeTurn(state)
      if (!enabled) releaseAllGrants()
    } catch (error) {
      warn('memory-together/runtime: failed to apply a memory switch change.', error)
    }
  }

  try { memoryEvents.on('change', onMemoryChange) } catch (error) {
    warn('memory-together/runtime: failed to subscribe to memory switch changes.', error)
  }

  let cleaned = false
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    disposed = true
    generation += 1
    for (const off of disposers.splice(0).reverse()) {
      try { if (typeof off === 'function') off() } catch (error) {
        warn('memory-together/runtime: failed to remove a runtime listener.', error)
      }
    }
    try {
      if (typeof memoryEvents.off === 'function') memoryEvents.off('change', onMemoryChange)
      else if (typeof memoryEvents.removeListener === 'function') memoryEvents.removeListener('change', onMemoryChange)
    } catch (error) {
      warn('memory-together/runtime: failed to unsubscribe from memory switch changes.', error)
    }
    for (const state of states.values()) closeTurn(state)
    states.clear()
    activeShellCalls.clear()
    for (const job of trackedShellJobs) gate.endNativeWrite(job)
    trackedShellJobs.clear()
    releaseAllGrants()
  }
  ctx.effect(() => cleanup)
  try {
    store.ensure()
    await resolveMemoryTarget()
  } catch (error) {
    warn('memory-together/runtime: failed to initialize native memory tracking.', error)
  }
}
