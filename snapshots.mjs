import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { indexFromFiles, unknownIndex, isMemoryFilePath as safePath, memoryDataDirectory } from './memory-store.mjs'

const DAY = 86400000
let loader
const defaultImporter = spec => import(spec)
const activeMutationTokens = new Map()
const activeNativeWriters = new Map()
const revisions = new Map()
export async function loadDshFileOperations(importer = defaultImporter) {
  if (!loader || importer !== loadDshFileOperations._importer) {
    const loaded = await importer('@deepseek-ai/dsh-atomic-write')
    loader = loaded
    loadDshFileOperations._importer = importer
  }
  const dsh = loader
  return { readFile: (p, e) => fs.readFile(p, e), readdir: (p, o) => fs.readdir(p, o), mkdir: (p, o) => fs.mkdir(p, o), rm: (p, o) => fs.rm(p, o), rename: (a, b) => fs.rename(a, b), stat: p => fs.stat(p), writeFileAtomic: dsh.writeFileAtomic, withFileLock: dsh.withFileLock }
}
async function nativeOps() { return loadDshFileOperations() }
const digest = value => createHash('sha256').update(Buffer.from(value)).digest('hex')
const failure = (error, message) => ({ ok: false, error, message })
function filesOf(value) {
  if (!value || value.ok === false) throw new Error(value?.message || 'snapshotFiles failed')
  return [...(value.files || [])].map(f => ({ path: String(f.path), content: String(f.content ?? '') })).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
}
const safeId = id => typeof id === 'string' && /^[A-Za-z0-9_-]+$/.test(id)
export const isSnapshotPath = safePath

export class MemoryMutationGate {
  constructor({ env = process.env, fileOps, now = () => Date.now(), random = randomUUID } = {}) { this.env = env; this.fileOps = fileOps; this.now = now; this.random = random }
  get key() { return memoryDataDirectory(this.env) }
  get revision() { return revisions.get(this.key) ?? 0 }
  changed() { revisions.set(this.key, this.revision + 1) }
  busy() {
    return activeMutationTokens.has(this.key) || (activeNativeWriters.get(this.key)?.size ?? 0) > 0
  }
  beginNativeWrite(actor) {
    if (activeMutationTokens.has(this.key)) return false
    let writers = activeNativeWriters.get(this.key)
    if (!writers) {
      writers = new Set()
      activeNativeWriters.set(this.key, writers)
    }
    writers.add(actor)
    return true
  }
  endNativeWrite(actor) {
    const writers = activeNativeWriters.get(this.key)
    if (!writers) return
    writers.delete(actor)
    if (writers.size === 0) activeNativeWriters.delete(this.key)
  }
  async run(operation, { agent } = {}) {
    const key = this.key
    if (this.busy()) return failure('busy', 'Another memory mutation is in progress.')
    const token = `${this.now()}-${this.random()}`
    activeMutationTokens.set(key, token)
    try {
      const ops = this.fileOps || await nativeOps(), lock = path.join(key, '.memory-mutation.lock')
      const sessionId = typeof agent?.session?.id === 'string' ? agent.session.id : typeof agent?.id === 'string' ? agent.id : token
      const execute = () => operation({ agent, session: { id: sessionId, operationId: token, agent, startedAt: this.now() } })
      if (!ops.withFileLock) throw new Error('withFileLock is required')
      try { return await ops.withFileLock(lock, execute, { waitMs: 0 }) } catch (e) { if (e?.name === 'FileLockError' || e?.code === 'FILE_LOCK_TIMEOUT' || e?.code === 'EBUSY' || e?.code === 'ELOCKED') return failure('busy', e.message); throw e }
    } finally { if (activeMutationTokens.get(key) === token) activeMutationTokens.delete(key) }
  }
}

export class SnapshotStore {
  constructor({ env = process.env, store, fileOps, now = () => Date.now(), random = randomUUID, gate } = {}) { if (!store) throw new TypeError('store is required'); this.env = env; this.store = store; this.fileOps = fileOps; this.now = now; this.random = random; this.gate = gate || new MemoryMutationGate({ env, fileOps, now }); this.root = memoryDataDirectory(env); this.dir = path.join(this.root, 'snapshots'); this.capturePromise = null }
  async ops() { return this.fileOps || nativeOps() }
  async ensure(o) { await o.mkdir(path.join(this.dir, 'files'), { recursive: true }); await o.mkdir(path.join(this.dir, 'manifests'), { recursive: true }) }
  async atomic(o, target, content) { await o.mkdir(path.dirname(target), { recursive: true }); return o.writeFileAtomic(target, content, { mode: 0o600 }) }
  async names(o) { try { return (await o.readdir(path.join(this.dir, 'manifests'))).filter(n => n.endsWith('.json')).sort((a,b) => parseInt(a,10) - parseInt(b,10) || a.localeCompare(b,'en')) } catch (e) { if (e.code === 'ENOENT') return []; throw e } }
  async manifest(o, name) {
    const id = name.replace(/\.json$/, '')
    const missing = () => Object.assign(new Error('snapshot not found'), { code: 'snapshot_not_found' })
    const corrupt = () => Object.assign(new Error('snapshot corrupt'), { code: 'snapshot_corrupt' })
    if (!safeId(id)) throw missing()
    let m
    try { m = JSON.parse(await o.readFile(path.join(this.dir, 'manifests', name), 'utf8')) }
    catch (error) { throw error.code === 'ENOENT' ? missing() : corrupt() }
    if (!m || m.version !== 1 || m.id !== id || !Number.isFinite(m.createdAt) ||
        m.createdAt < 0 || !Array.isArray(m.files)) throw corrupt()
    if (m.filesDigest !== digest(JSON.stringify(m.files))) throw corrupt()
    let previous = ''
    for (const f of m.files) {
      if (!safePath(f?.path) || f.path <= previous || !/^[a-f0-9]{64}$/.test(f.sha256) ||
          !Number.isInteger(f.size) || f.size < 0) throw corrupt()
      previous = f.path
    }
    return m
  }
  async captureUnlocked(o, includeFiles = false) {
    await this.ensure(o)
    const files = filesOf(await this.store.snapshotFiles())
    const entries = files.map(({path, content}) => ({
      path, sha256: digest(content), size: Buffer.byteLength(content),
    }))
    if (entries.some(f => !safePath(f.path))) throw new Error('Invalid snapshot path')
    const names = await this.names(o)
    // Don't guess the previous state when reading its manifest fails.
    const last = names.length ? await this.manifest(o, names.at(-1)) : null
    for (const [i, file] of files.entries()) {
      const target = path.join(this.dir, 'files', entries[i].sha256)
      let valid = false
      try { valid = digest(await o.readFile(target)) === entries[i].sha256 }
      catch (error) { if (error.code !== 'ENOENT') throw error }
      if (!valid) await this.atomic(o, target, file.content)
    }
    const created = !last || JSON.stringify(last.files) !== JSON.stringify(entries)
    let id = last?.id
    if (created) {
      const createdAt = Math.max(this.now(), (last?.createdAt ?? -1) + 1)
      id = createdAt + '-' + this.random()
      const manifest = { version: 1, id, createdAt, files: entries, filesDigest: digest(JSON.stringify(entries)) }
      await this.atomic(o, path.join(this.dir, 'manifests', id + '.json'), JSON.stringify(manifest, null, 2) + '\n')
    }
    await this.prune(o)
    if (includeFiles) return { ok: true, id, created, files }
    // Failure to derive retrieval hints must never invalidate a durable backup.
    let index
    try { index = indexFromFiles(files) } catch { index = unknownIndex() }
    return { ok: true, id, created, index }
  }
  async capture() {
    if (this.capturePromise) return this.capturePromise
    const pending = (async () => {
      try { return await this.gate.run(async () => this.captureUnlocked(await this.ops())) } catch (e) { return failure('capture_failed', e.message) }
    })()
    this.capturePromise = pending
    try { return await pending } finally { if (this.capturePromise === pending) this.capturePromise = null }
  }
  async prune(o) {
    // Build the complete reference set before deleting anything. An
    // unreadable manifest may be the only owner of a historical file.
    const rows = []
    for (const name of await this.names(o)) {
      try { rows.push(await this.manifest(o, name)) }
      catch { return }
    }
    const keep = new Set(), buckets = new Map(), now = this.now()
    for (const row of rows) {
      const time = row.createdAt, age = now - time
      if (age < DAY) {
        keep.add(row.id)
        continue
      }
      let key
      if (age < 7 * DAY) key = 'h' + Math.floor(time / 3600000)
      else if (age < 30 * DAY) key = 'd' + Math.floor(time / DAY)
      else if (age < 365 * DAY) key = 'w' + Math.floor(time / (7 * DAY))
      else {
        const date = new Date(time)
        key = 'm' + date.getUTCFullYear() + '-' + date.getUTCMonth()
      }
      if (!buckets.has(key) || buckets.get(key).createdAt < time) buckets.set(key, row)
    }
    for (const row of buckets.values()) keep.add(row.id)
    const refs = new Set()
    for (const row of rows) {
      if (keep.has(row.id)) {
        for (const file of row.files) refs.add(file.sha256)
      } else await o.rm(path.join(this.dir, 'manifests', row.id + '.json'), { force: true })
    }
    for (const name of await o.readdir(path.join(this.dir, 'files'))) {
      if (!refs.has(name)) await o.rm(path.join(this.dir, 'files', name), { force: true })
    }
  }
  async list() {
    const o = await this.ops(), items = []
    let partial = false
    for (const name of await this.names(o)) {
      try { items.push(await this.manifest(o, name)) }
      catch { partial = true }
    }
    if (!items.length && partial) return { ...failure('snapshot_corrupt', 'Cannot read history.'), items }
    return partial ? { ok: true, items, partial } : { ok: true, items }
  }
  async read(id, filePath) { try { if (!safeId(id) || !safePath(filePath)) throw Object.assign(new Error('snapshot not found'), { code: 'snapshot_not_found' }); const o = await this.ops(), m = await this.manifest(o, `${id}.json`), f = m.files.find(x => x.path === filePath); if (!f) return failure('snapshot_not_found', 'file not found'); const content = await o.readFile(path.join(this.dir, 'files', f.sha256), 'utf8'); if (Buffer.byteLength(content) !== f.size || digest(content) !== f.sha256) throw Object.assign(new Error('snapshot corrupt'), { code: 'snapshot_corrupt' }); return { ok: true, id, path: filePath, content } } catch (e) { return failure(e.code || 'snapshot_corrupt', e.message) } }
  async restore(id, { path: filePath } = {}) {
    try {
      return await this.gate.run(async () => {
        const o = await this.ops(), m = await this.manifest(o, `${id}.json`), fsx = []
        if (filePath !== undefined && !safePath(filePath)) throw Object.assign(new Error('snapshot not found'), { code: 'snapshot_not_found' })
        for (const f of m.files) {
          if (filePath && f.path !== filePath) continue
          const content = await o.readFile(path.join(this.dir, 'files', f.sha256), 'utf8')
          if (Buffer.byteLength(content) !== f.size || digest(content) !== f.sha256) throw Object.assign(new Error('snapshot corrupt'), { code: 'snapshot_corrupt' })
          fsx.push({ path: f.path, content })
        }
        if (filePath && !fsx.length) throw Object.assign(new Error('snapshot not found'), { code: 'snapshot_not_found' })
        let current
        try {
          current = await this.captureUnlocked(o, true)
        } catch (e) {
          return failure('capture_failed', e.message)
        }
        if (!current.ok) return current
        // Backing up may yield to another writer. Compare again immediately
        // before the synchronous store commit, including deletions.
        const latest = filesOf(await this.store.snapshotFiles())
        if (JSON.stringify(latest) !== JSON.stringify(current.files)) return failure('busy', 'Memory changed during backup.')
        const result = filePath
          ? await this.store.restoreFile(filePath, fsx[0].content, { snapshot: true })
          : await this.store.restoreFiles(fsx, { snapshot: true })
        if (result?.ok !== false) this.gate.changed?.()
        return result?.ok === false ? result : { ok: true, snapshotId: id, scope: filePath ? 'file' : 'all' }
      })
    } catch (e) {
      return failure(e.code || 'restore_failed', e.message)
    }
  }
  async clearAll() {
    return this.gate.run(async () => {
      const o = await this.ops(), parent = path.dirname(this.dir)
      const staging = this.dir + '.deleting-' + this.now() + '-' + this.random()
      let moved = false
      try {
        await o.mkdir(parent, { recursive: true })
        for (const name of await o.readdir(parent)) {
          if (name.startsWith('snapshots.deleting-')) await o.rm(path.join(parent, name), { recursive: true, force: true })
        }
        if (typeof this.store.clearWithSnapshots === 'function') {
          const result = await this.store.clearWithSnapshots()
          if (result.ok) this.gate.changed?.()
          return result
        }
        // Stores without a shared journal still need the two-step fallback.
        try { await o.rename(this.dir, staging); moved = true }
        catch (e) { if (e.code !== 'ENOENT') throw e }
        const result = await this.store.clearAll()
        if (result?.ok === false) {
          if (moved) await o.rename(staging, this.dir)
          return result
        }
        this.gate.changed?.()
        moved = false
        await o.rm(staging, { recursive: true, force: true })
        return { ok: true }
      } catch (e) {
        if (moved) {
          try { await o.rename(staging, this.dir) } catch {}
        }
        return failure(e.code || 'clear_failed', e.message)
      }
    })
  }
}
