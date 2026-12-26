import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { dirname, join, sep } from 'node:path'
import { apply as settings } from '../../index.mjs'
import { apply as runtime } from '../../runtime.mjs'
import { MemoryStore } from '../../memory-store.mjs'
import { SnapshotStore } from '../../snapshots.mjs'

// The settings route and runtime both use process.env. Keep these tests serial
// in their own node:test process and restore the environment even on failure.
export async function library(t) {
  const home = await fs.mkdtemp(join(import.meta.dirname, '.home-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const cleanup = []
  t.after(async () => {
    try { for (const dispose of cleanup.reverse()) dispose() }
    finally {
      if (previous === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previous
      await fs.rm(home, { recursive: true, force: true, maxRetries: 3 })
    }
  })
  const store = new MemoryStore()
  const ops = { ...fs, withFileLock: (_, run) => run(), writeFileAtomic: fs.writeFile }
  const snapshots = new SnapshotStore({ store, fileOps: ops })
  let route
  settings({
    effect: fn => fn(),
    webServer: { register(value) { route = value } },
  }, { store, snapshotStore: snapshots })

  async function send(url, { method, headers, body }) {
    assert.equal(url, route.path)
    let status, data
    await route.handler(Object.assign([body], { method, headers }), {
      setHeader() {},
      writeHead(code) { status = code },
      end(text) { data = text && JSON.parse(text) },
    })
    return { ok: status === 200, status, json: async () => data }
  }
  const file = name => join(store.root, name)
  async function put(name, value) {
    await fs.mkdir(dirname(file(name)), { recursive: true })
    await fs.writeFile(file(name), value)
  }
  function inventory() {
    const result = store.snapshotFiles()
    assert.equal(result.ok, true, result.message)
    return Object.fromEntries(result.files.map(row => [row.path, row.content]))
  }
  async function capture() {
    const result = await snapshots.capture()
    assert.equal(result.ok, true, result.message)
    return result.id
  }
  async function start() {
    const events = {}, grants = new Map()
    let context
    await runtime({
      effect(fn) { cleanup.push(fn()) },
      on(name, fn) { events[name] = fn },
      systemPrompt: { context(value) { context = value } },
      fs: { resolve: async path => path, contains: (root, path) => path.startsWith(root + sep) },
      sandboxPolicy: {
        resolve: ({ session }) => ({ mode: session.mode }),
        registerWritableRoot(session, path) {
          grants.set(session, path)
          return () => grants.delete(session)
        },
      },
    }, { snapshotStore: snapshots })
    const begin = agent => events['session/event'](agent.session, { type: 'turn/start' })
    const agent = (id, mode = 'workspace-write') => {
      const value = { session: { id, mode } }
      begin(value)
      return value
    }
    async function assemble(agent) {
      const host = { name: 'host', text: 'base' }
      const result = await events['system-prompt/assemble']({}, { agent }, async () => ({
        contexts: [host, { name: context.name, text: context.text({ agent }) }],
      }))
      assert.deepEqual(result.contexts[0], { name: 'host', text: 'base' })
      return result.contexts.slice(1).map(row => row.text)
    }
    function intent(agent, kind, next, path = 'identity.md') {
      const actor = { agent, token: Symbol(), name: kind }
      return events['tools/execute'](actor, () =>
        events['fs/' + kind + '-intent'](join(realpathSync.native(store.root), path), actor, next))
    }
    return { agent, begin, assemble, grants, intent, events }
  }
  return { store, ops, snapshots, send, file, put, inventory, capture, start }
}
