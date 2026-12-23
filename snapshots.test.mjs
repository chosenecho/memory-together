import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { SnapshotStore, MemoryMutationGate, loadDshFileOperations } from './snapshots.mjs'
import { MemoryStore, ROOTS, isMemoryEnabled, setMemoryEnabled } from './memory-store.mjs'
const sha = s => createHash('sha256').update(s).digest('hex')
const manifestFiles = files => ({ files, filesDigest: sha(JSON.stringify(files)) })
function realOps(extra = {}) { return { readFile: (p, e) => fs.readFile(p, e), readdir: (p, o) => fs.readdir(p, o), mkdir: (p, o) => fs.mkdir(p, o), rm: (p, o) => fs.rm(p, o), rename: (a, b) => fs.rename(a, b), stat: p => fs.stat(p), withFileLock: async (p, fn, options) => fn(), writeFileAtomic: async (p, c, options) => { await fs.mkdir(path.dirname(p), { recursive: true }); return fs.writeFile(p, c, options) }, ...extra } }
async function setup(files = [{ path: 'a.md', content: 'one' }]) { const home = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-snap-')); let current = structuredClone(files); const store = { snapshotFiles: async () => ({ ok: true, files: current }), restoreFiles: async value => { current = structuredClone(value); return { ok: true } }, restoreFile: async (p, c) => { current = [{ path: p, content: c }]; return { ok: true } }, clearAll: async () => { current = []; return { ok: true } } }; return { home, env: { DSH_HOME: home }, store, files: () => current } }
const make = (x, options = {}) => new SnapshotStore({ ...x, fileOps: realOps(), now: () => 1000, random: () => 'a', ...options })
test('dynamic loader requests DSH atomic-write and preserves structured API', async () => { const seen = []; const fake = { writeFileAtomic: async () => {}, withFileLock: async () => {} }; const o = await loadDshFileOperations(async spec => { seen.push(spec); return fake }); assert.deepEqual(seen, ['@deepseek-ai/dsh-atomic-write']); assert.equal(o.writeFileAtomic, fake.writeFileAtomic); assert.equal(o.withFileLock, fake.withFileLock) })
test('capture deduplicates unchanged content and still prunes', async () => { const x = await setup(), s = make(x), a = await s.capture(); let pruned = 0; const old = s.prune.bind(s); s.prune = async o => { pruned++; return old(o) }; const b = await s.capture(); assert.equal(a.created, true); assert.equal(b.created, false); assert.equal(pruned, 1); assert.equal((await s.list()).items.length, 1) })
test('atomic writes use mode 0600 and corrupt blob is rewritten', async () => { const x = await setup(); const calls = []; const o = realOps({ writeFileAtomic: async (p, c, options) => { calls.push({ p, c, options }); return fs.writeFile(p, c, options) } }); const s = new SnapshotStore({ ...x, fileOps: o, now: () => 1000, random: () => 'a' }); const a = await s.capture(); const blob = path.join(x.home, 'memory-together', 'snapshots', 'files', sha('one')); await fs.writeFile(blob, 'bad'); await s.capture(); assert.ok(calls.every(c => c.options.mode === 0o600)); assert.equal(await fs.readFile(blob, 'utf8'), 'one'); assert.equal((await s.list()).items.length, 1); assert.equal(a.created, true) })
test('capture failure leaves old snapshot and adds no manifest', async () => { const x = await setup(); const s = make(x); const a = await s.capture(); x.store.snapshotFiles = async () => ({ ok: true, files: [{ path: 'a.md', content: 'changed' }] }); const old = await fs.readFile(path.join(x.home, 'memory-together', 'snapshots', 'manifests', `${a.id}.json`), 'utf8'); const bad = realOps({ writeFileAtomic: async (p, c) => { if (p.endsWith('.json')) { const e = new Error('disk'); e.code = 'EIO'; throw e }; return fs.writeFile(p, c) } }); const failing = new SnapshotStore({ ...x, fileOps: bad, now: () => 2000, random: () => 'b' }); const r = await failing.capture(); assert.equal(r.ok, false); assert.equal(await fs.readFile(path.join(x.home, 'memory-together', 'snapshots', 'manifests', `${a.id}.json`), 'utf8'), old) })
test('restore chooses restoreFile or restoreFiles and validates before mutation', async () => { const x = await setup([{ path: 'a.md', content: 'one' }, { path: 'b.md', content: 'two' }]); const calls = []; x.store.restoreFile = async (...v) => { calls.push(['file', ...v]); return { ok: true } }; x.store.restoreFiles = async v => { calls.push(['all', v]); return { ok: true } }; const s = make(x), a = await s.capture(); assert.equal((await s.restore(a.id, { path: 'a.md' })).scope, 'file'); assert.equal((await s.restore(a.id)).scope, 'all'); assert.equal(calls[0][0], 'file'); assert.equal(calls[1][0], 'all'); await fs.writeFile(path.join(x.home, 'memory-together', 'snapshots', 'files', sha('one')), 'broken'); assert.equal((await s.restore(a.id)).ok, false); assert.equal(calls.length, 2) })
test('invalid ids and paths are rejected', async () => { const x = await setup(), s = make(x); assert.equal((await s.read('../x', 'a.md')).ok, false); assert.equal((await s.read('x', '../a.md')).ok, false); assert.equal((await s.restore('x/y')).ok, false) })
test('manifests reject backslashes, control characters and unstable path ordering', async () => { const x = await setup(), s = make(x), root = path.join(x.home, 'memory-together', 'snapshots'); await fs.mkdir(path.join(root, 'manifests'), { recursive: true }); const blob = sha('x'); for (const [id, filePath] of [['bad-slash', 'a\\b.md'], ['bad-control', 'a\u0001.md']]) await fs.writeFile(path.join(root, 'manifests', `${id}.json`), JSON.stringify({ version: 1, id, createdAt: 1, ...manifestFiles([{ path: filePath, sha256: blob, size: 1 }]) })); assert.deepEqual((await s.list()).items, []); const ordered = await setup([{ path: 'B.md', content: 'upper' }, { path: 'a.md', content: 'lower' }]); const captured = await make(ordered).capture(); assert.equal(captured.ok, true); assert.equal((await make(ordered).list()).items.length, 1) })
test('gate is process-wide and busy second operation never executes', async () => { let release, ran = false; const g1 = new MemoryMutationGate({ fileOps: realOps() }); const g2 = new MemoryMutationGate({ fileOps: realOps() }); const first = g1.run(({ session }) => new Promise(resolve => { assert.equal(session.id, 'session-a'); assert.ok(session.operationId); release = resolve }), { agent: { session: { id: 'session-a' } } }); const second = await g2.run(() => { ran = true; return { ok: true } }, { agent: { session: { id: 'session-b' } } }); assert.equal(second.error, 'busy'); assert.equal(ran, false); release({ ok: true }); await first })
test('gate coordination is isolated by DSH home', async () => { let release; const a = await setup(), b = await setup(); const g1 = new MemoryMutationGate({ ...a, fileOps: realOps() }), g2 = new MemoryMutationGate({ ...a, fileOps: realOps() }), other = new MemoryMutationGate({ ...b, fileOps: realOps() }); const held = g1.run(() => new Promise(resolve => { release = resolve })); assert.equal((await g2.run(() => ({ ok: true }))).error, 'busy'); assert.equal((await other.run(() => ({ ok: true }))).ok, true); release({ ok: true }); await held })
test('gate treats an active native memory writer as busy until that exact writer ends', async () => { const x = await setup(), actor = {}, other = {}; const g1 = new MemoryMutationGate({ ...x, fileOps: realOps() }), g2 = new MemoryMutationGate({ ...x, fileOps: realOps() }); assert.equal(g1.beginNativeWrite(actor), true); const blocked = await g2.run(() => ({ ok: true })); assert.equal(blocked.error, 'busy'); g2.endNativeWrite(other); assert.equal(g2.busy(), true); g2.endNativeWrite(actor); assert.equal((await g2.run(() => ({ ok: true }))).ok, true) })
test('a native writer cannot enter while an atomic memory mutation is active', async () => { let release; const x = await setup(), gate = new MemoryMutationGate({ ...x, fileOps: realOps() }), actor = {}; const held = gate.run(() => new Promise(resolve => { release = resolve })); assert.equal(gate.beginNativeWrite(actor), false); release({ ok: true }); await held; assert.equal(gate.beginNativeWrite(actor), true); gate.endNativeWrite(actor) })
test('clearAll restores staged snapshots when store fails and reports cleanup failure', async () => { const x = await setup(), s = make(x), a = await s.capture(); x.store.clearAll = async () => ({ ok: false, error: 'store_failed' }); const failed = await s.clearAll(); assert.equal(failed.error, 'store_failed'); assert.equal((await s.list()).items[0].id, a.id); const y = await setup(), sy = make(y); await sy.capture(); y.store.clearAll = async () => ({ ok: true }); let failRm = true; const failingOps = realOps({ rm: async (p, o) => { if (failRm) { const e = new Error('cleanup'); e.code = 'EACCES'; throw e } return fs.rm(p, o) } }); const sf = new SnapshotStore({ ...y, fileOps: failingOps, now: () => 1000, random: () => 'a' }); const result = await sf.clearAll(); assert.equal(result.error, 'EACCES'); assert.equal((await sf.list()).items.length, 0); failRm = false; assert.equal((await sf.clearAll()).ok, true); assert.deepEqual((await fs.readdir(path.join(y.home, 'memory-together'))).filter(name => name.startsWith('snapshots.deleting-')), []) })
test('disabled file and full restores use distinct valid snapshots and preserve switch', async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-real-'))
  t.after(() => fs.rm(home, {recursive:true, force:true}))
  const env = { DSH_HOME:home }, store = new MemoryStore({env})
  setMemoryEnabled(false, env)
  let tick = 1000
  const s = new SnapshotStore({env, store, fileOps:realOps(), now:()=>tick++})
  const before = store.snapshotFiles()
  assert.equal(before.ok, true)
  assert.equal(before.files.length, ROOTS.length)
  const off = await s.capture()
  assert.ok(off.created)
  const original = before.files.find(f => f.path === 'identity.md').content
  assert.ok(store.restoreFile('identity.md', original+'changed').ok)
  assert.ok(store.restoreFile('child.md','extra').ok)
  const changed = store.snapshotFiles()
  assert.ok(changed.ok)
  assert.notDeepEqual(changed.files, before.files)
  const snap = await s.capture()
  assert.ok(snap.created)
  assert.notEqual(off.id, snap.id)
  assert.equal((await s.read(snap.id,'identity.md')).content,original+'changed')
  assert.ok((await s.restore(off.id,{path:'identity.md'})).ok)
  assert.deepEqual(store.snapshotFiles().files, changed.files.map(f => f.path==='identity.md'?{...f,content:original}:f))
  assert.ok((await s.restore(snap.id)).ok)
  assert.deepEqual(store.snapshotFiles(), changed)
  assert.ok((await s.restore(off.id)).ok)
  assert.deepEqual(store.snapshotFiles(), before)
  assert.ok((await s.restore(snap.id)).ok)
  assert.equal(isMemoryEnabled(env),false)
  assert.ok((await s.clearAll()).ok)
  assert.deepEqual(store.snapshotFiles(),before)
  assert.equal(isMemoryEnabled(env),false)
  await assert.rejects(fs.stat(s.dir),{code:'ENOENT'})
})

test('prune keeps newest item per fixed retention bucket and referenced blobs', async () => {
  const x = await setup(), s = new SnapshotStore({ ...x, fileOps: realOps(), now: () => 400 * 86400000, random: () => 'p' }); const root = path.join(x.home, 'memory-together', 'snapshots'); await fs.mkdir(path.join(root, 'manifests'), { recursive: true }); await fs.mkdir(path.join(root, 'files'), { recursive: true }); const now = 400 * 86400000; const rows = [
    ['young', now - 2 * 3600000], ['hour-old', now - 2 * 86400000 + 1], ['hour-new', now - 2 * 86400000 + 2],
    ['week-old', now - 10 * 86400000], ['week-new', now - 10 * 86400000 + 1], ['month-old', now - 40 * 86400000], ['month-new', now - 40 * 86400000 + 1], ['year-old', now - 400 * 86400000 + 1], ['year-new', now - 400 * 86400000 + 2]
  ]; for (const [id, createdAt] of rows) { const content = id; const blob = sha(content); await fs.writeFile(path.join(root, 'files', blob), content); await fs.writeFile(path.join(root, 'manifests', `${id}.json`), JSON.stringify({ version: 1, id, createdAt, ...manifestFiles([{ path: 'a.md', sha256: blob, size: content.length }]) })) }; await s.prune(realOps()); const names = (await fs.readdir(path.join(root, 'manifests'))).sort(); assert.deepEqual(names, ['hour-new.json', 'month-new.json', 'week-new.json', 'year-new.json', 'young.json']); const blobs = await fs.readdir(path.join(root, 'files')); assert.equal(blobs.length, 5)
})

async function snapshotUsage(directory) {
  let files = 0
  let bytes = 0
  const walk = async current => {
    for (const entry of await fs.readdir(current, { withFileTypes: true })) {
      const target = path.join(current, entry.name)
      if (entry.isDirectory()) await walk(target)
      else if (entry.isFile()) {
        files += 1
        bytes += (await fs.stat(target)).size
      }
    }
  }
  await walk(directory)
  return { files, bytes }
}

test('content-addressed snapshots keep unchanged usage flat and add one blob for a changed file', async () => {
  const x = await setup([
    { path: 'a.md', content: 'shared' },
    { path: 'b.md', content: 'shared' },
    { path: 'c.md', content: 'one' },
  ])
  const snapshots = path.join(x.home, 'memory-together', 'snapshots')
  const blobDirectory = path.join(snapshots, 'files')
  const store = make(x)

  const first = await store.capture()
  assert.equal(first.created, true)
  assert.deepEqual((await fs.readdir(blobDirectory)).sort(), [sha('one'), sha('shared')].sort())
  const initialUsage = await snapshotUsage(snapshots)
  const initialBlobUsage = await snapshotUsage(blobDirectory)

  const repeated = await store.capture()
  assert.deepEqual(repeated, { ok: true, id: first.id, created: false, index: first.index })
  assert.deepEqual(await snapshotUsage(snapshots), initialUsage)
  assert.deepEqual(await snapshotUsage(blobDirectory), initialBlobUsage)

  x.store.snapshotFiles = async () => ({
    ok: true,
    files: [
      { path: 'a.md', content: 'shared' },
      { path: 'b.md', content: 'shared' },
      { path: 'c.md', content: 'two' },
    ],
  })
  const writes = []
  const changedOps = realOps({
    writeFileAtomic: async (target, content, options) => {
      writes.push(path.basename(target))
      await fs.mkdir(path.dirname(target), { recursive: true })
      return fs.writeFile(target, content, options)
    },
  })
  const changed = await new SnapshotStore({
    ...x,
    fileOps: changedOps,
    now: () => 2000,
    random: () => 'b',
  }).capture()
  assert.equal(changed.created, true)
  assert.deepEqual((await fs.readdir(blobDirectory)).sort(), [sha('one'), sha('shared'), sha('two')].sort())
  assert.deepEqual(writes.filter(name => !name.endsWith('.json')), [sha('two')])
  assert.deepEqual(await snapshotUsage(blobDirectory), {
    files: 3,
    bytes: Buffer.byteLength('shared') + Buffer.byteLength('one') + Buffer.byteLength('two'),
  })
})



