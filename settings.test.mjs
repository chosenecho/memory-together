// Integration coverage for the Memory Together settings Host API.
//
// Every test activates index.mjs against a throwaway DSH_HOME and talks to the
// registered handler through a fake Readable request and a recording response.
// The real MemoryStore does the file work, so these are end-to-end checks of
// the route guards, the 4096-byte body limit, every settings action and the
// stable error-code mapping. No real user directory, model or network is used.

import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { Buffer } from 'node:buffer'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, name as pluginName, inject as pluginInject } from './index.mjs'
import { MemoryStore, ROOTS, LIMITS, isMemoryEnabled } from './memory-store.mjs'

const ROUTE = '/memory-together/settings'
const SETTINGS_HEADER = 'x-memory-together-settings'
const JSON_TYPE = 'application/json'
const HOST = '127.0.0.1:50781'
const DEFAULT_DESCRIPTION = 'No entries yet.'

// The nine fixed slots, in order, with the English titles from the product
// guidance. Kept literal here so a drift in the store's ROOTS is noticed.
const TOPICS = [
  ['material.md', 'Material living conditions'],
  ['relations.md', 'Social relationships'],
  ['identity.md', 'Identity and social context'],
  ['history.md', 'Personal history'],
  ['ability.md', 'Knowledge and abilities'],
  ['interests.md', 'Interests and desires'],
  ['values.md', 'Values and beliefs'],
  ['activities.md', 'Activities and works'],
  ['possibilities.md', 'Possibilities not yet realized'],
]
const TOPIC_FILES = TOPICS.map(([path]) => path)
const TOPIC_NAMES = TOPICS.map(([, title]) => title)

const INTERESTS_NAME = '兴趣与爱好'
const INTERESTS_DESCRIPTION = '喜欢钢琴、编曲与编程。'
const INTERESTS_BODY = '# 兴趣\n\n喜欢弹钢琴，也在用 Python 写编曲脚本。\n'
const MUSIC_BODY = '# 音乐\n\n最近在学钢琴，最喜欢肖邦的夜曲。\n'
const FAMILY_BODY = '# 家庭\n\n常和妹妹通电话，周末一起做饭。\n'
const FAMILY_NEW_BODY = '# 新家庭\n\n这是重新创建的文件。\n'

const SEED_OPERATIONS = [
  {
    action: 'replace',
    path: 'interests.md',
    content: INTERESTS_BODY,
    name: INTERESTS_NAME,
    description: INTERESTS_DESCRIPTION,
  },
  { action: 'create', path: 'interests/music.md', content: MUSIC_BODY },
  { action: 'create', path: 'relations/family.md', content: FAMILY_BODY },
]

// A recording ServerResponse stand-in. Headers are normalised to lower case
// like Node's IncomingMessage/ServerResponse accessors.
function makeResponse() {
  const res = {
    statusCode: null,
    headers: Object.create(null),
    headersSent: false,
    ended: false,
    text: '',
    setHeader(key, value) {
      res.headers[String(key).toLowerCase()] = value
      return res
    },
    getHeader(key) {
      return res.headers[String(key).toLowerCase()]
    },
    writeHead(status, headers) {
      res.statusCode = status
      if (headers) {
        for (const [key, value] of Object.entries(headers)) res.headers[String(key).toLowerCase()] = value
      }
      res.headersSent = true
      return res
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) {
        res.text += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
      }
      res.ended = true
      res.headersSent = true
      return res
    },
  }
  return res
}

// Invoke the registered handler directly. `chunks` may be Buffers or strings
// and is fed through a real Readable async iterator; `raw` is the raw request
// text and `body` is JSON-encoded first.
async function call(route, options = {}) {
  const { method = 'POST', body, raw, chunks, headers = {} } = options
  let parts
  if (chunks !== undefined) parts = chunks
  else if (raw !== undefined) parts = [Buffer.from(raw, 'utf8')]
  else if (body !== undefined) parts = [Buffer.from(JSON.stringify(body), 'utf8')]
  else parts = []
  const req = Readable.from(parts)
  req.method = method
  req.headers = { host: HOST, ...headers }
  const res = makeResponse()
  await route.handler(req, res)
  let json
  try {
    json = res.text ? JSON.parse(res.text) : undefined
  } catch { /* tests that expect a JSON error assert on the parsed body */ }
  return { status: res.statusCode, headers: res.headers, text: res.text, body: json, ended: res.ended }
}

// Activate the settings Host with a temporary DSH_HOME. The returned helpers
// always use the single route the plugin registered.
function harness(t, prepare, createSnapshotStore) {
  const root = mkdtempSync(join(tmpdir(), 'memory-together-settings-'))
  const previous = process.env.DSH_HOME
  if (typeof prepare === 'function') prepare(root)
  process.env.DSH_HOME = root
  const registrations = []
  const warnings = []
  let route
  const ctx = {
    logger: { warn: (...args) => warnings.push(args.map(String).join(' ')) },
    effect: fn => fn(),
    webServer: {
      register(value) {
        registrations.push(value)
        route = value
        return () => {}
      },
    },
  }
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    try { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) } catch { /* Windows may hold a handle briefly */ }
  })
  const injectedStore = new MemoryStore()
  const snapshotStore = createSnapshotStore
    ? createSnapshotStore(injectedStore)
    : {
        async list() { return { ok: true, items: [] } },
        async read() { return { ok: false, error: 'snapshot_not_found' } },
        async restore() { return { ok: false, error: 'snapshot_not_found' } },
        async clearAll() { return injectedStore.clearAll() },
      }
  apply(ctx, { store: injectedStore, snapshotStore })
  const jsonHeaders = { [SETTINGS_HEADER]: '1', 'content-type': JSON_TYPE }
  return {
    root,
    dataDir: join(root, 'memory-together'),
    memoryDir: join(root, 'memory-together', 'memory'),
    route,
    registrations,
    warnings,
    getStore: () => new MemoryStore(),
    call: options => call(route, options),
    post: (body, headers = {}) => call(route, { method: 'POST', body, headers: { ...jsonHeaders, ...headers } }),
    postRaw: (raw, headers = {}) => call(route, { method: 'POST', raw, headers: { ...jsonHeaders, ...headers } }),
  }
}

function assertNoStore(r) {
  assert.equal(r.headers['cache-control'], 'no-store')
}

function assertError(r, status, code) {
  assert.equal(r.status, status, `expected HTTP ${status} ${code}, got ${r.status}: ${r.text}`)
  assertNoStore(r)
  assert.equal(r.headers['content-type'], JSON_TYPE)
  assert.deepEqual(r.body, { error: code })
  assert.deepEqual(Object.keys(r.body), ['error'])
}

function assertRejectedEmpty(r, status = 403) {
  assert.equal(r.status, status)
  assertNoStore(r)
  assert.equal(r.text, '')
  assert.equal(r.ended, true)
}

async function writeOk(store, operations) {
  const result = await store.write({ operations })
  assert.equal(result?.ok, true, 'seed write should succeed: ' + JSON.stringify(result))
  return result
}

async function seed(store) {
  await writeOk(store, SEED_OPERATIONS)
}

test('module exports, exact route registration and activation seed nine empty topics once', async t => {
  let legacyFile
  const h = harness(t, root => {
    const oldDir = join(root, 'explore-together')
    mkdirSync(oldDir)
    legacyFile = join(oldDir, 'legacy.json')
    writeFileSync(legacyFile, '{"legacy":true}')
  })

  assert.equal(pluginName, 'memory-together-settings')
  assert.deepEqual(pluginInject, ['webServer'])
  assert.equal(h.registrations.length, 1)
  assert.equal(h.route.kind, 'exact')
  assert.equal(h.route.path, ROUTE)
  assert.equal(h.route.auth, 'required')
  assert.equal(typeof h.route.handler, 'function')
  assert.equal(h.warnings.length, 0)

  // First activation created the empty memory: the fixed ROOTS order and
  // English titles match the product guidance, and the default description.
  assert.deepEqual(ROOTS.map(root => root.path), TOPIC_FILES)
  assert.deepEqual(ROOTS.map(root => root.name), TOPIC_NAMES)
  assert.ok(ROOTS.every(root => root.description === DEFAULT_DESCRIPTION))
  assert.ok(existsSync(h.memoryDir))
  for (const file of TOPIC_FILES) assert.ok(existsSync(join(h.memoryDir, file)), file + ' should exist')
  assert.equal(isMemoryEnabled(), true, 'memory is enabled by default')
  assert.equal(existsSync(join(h.dataDir, 'state.json')), false, 'default-enabled needs no state file yet')

  const r = await h.post({ action: 'space' })
  assert.equal(r.status, 200)
  assertNoStore(r)
  assert.equal(r.headers['content-type'], JSON_TYPE)
  assert.deepEqual(Object.keys(r.body).sort(), ['enabled', 'memory'])
  assert.equal(r.body.enabled, true)
  const memory = r.body.memory
  assert.deepEqual(Object.keys(memory).sort(), ['index', 'limits', 'roots', 'totalChars'])
  assert.deepEqual(memory.roots, ROOTS.map(({ path, name, description }) => ({ path, name, description })))
  assert.equal(memory.roots.length, 9)
  assert.ok(memory.roots.every(root => root.description === DEFAULT_DESCRIPTION))
  assert.equal(memory.totalChars, 0)
  assert.deepEqual(memory.limits, LIMITS)
  assert.equal(typeof memory.index, 'string')
  for (const [i, file] of TOPIC_FILES.entries()) {
    assert.ok(memory.index.includes(file), 'index should list ' + file)
    assert.ok(memory.index.includes(TOPIC_NAMES[i]), 'index should list the title of ' + file)
  }
  assert.ok(memory.index.includes(DEFAULT_DESCRIPTION))

  // An untouched root is readable through the API and carries its front
  // matter metadata separately from the empty body.
  const read = await h.post({ action: 'file-read', path: 'interests.md' })
  assert.equal(read.status, 200)
  assertNoStore(read)
  assert.deepEqual(Object.keys(read.body), ['file'])
  const file = read.body.file
  assert.equal(file.ok, true)
  assert.equal(file.path, 'interests.md')
  assert.equal(file.content.trim(), '')
  assert.equal(file.name, 'Interests and desires')
  assert.equal(file.description, DEFAULT_DESCRIPTION)
  assert.ok(Object.hasOwn(file, 'version'))

  // A second activation is idempotent: it registers the same exact route and
  // leaves the existing templates untouched.
  const before = readFileSync(join(h.memoryDir, 'interests.md'), 'utf8')
  const secondRoutes = []
  apply({
    logger: { warn() {} },
    effect: fn => fn(),
    webServer: { register(value) { secondRoutes.push(value); return () => {} } },
  })
  assert.equal(secondRoutes.length, 1)
  assert.equal(secondRoutes[0].path, ROUTE)
  assert.equal(secondRoutes[0].kind, 'exact')
  assert.equal(readFileSync(join(h.memoryDir, 'interests.md'), 'utf8'), before)
  assert.deepEqual(readdirSync(h.memoryDir).filter(item => item.endsWith('.md')).sort(), [...TOPIC_FILES].sort())
  assert.equal(readFileSync(legacyFile, 'utf8'), '{"legacy":true}', 'old explore data must stay untouched')
  assert.deepEqual(readdirSync(join(h.root, 'explore-together')), ['legacy.json'])
  assert.deepEqual(readdirSync(h.root).sort(), ['explore-together', 'memory-together'], 'no profile or legacy artifacts are created')
})

test('route guards require POST, the new settings header and same-origin Origin/Sec-Fetch-Site', async t => {
  const h = harness(t)
  const auth = { [SETTINGS_HEADER]: '1' }
  const space = { action: 'space' }

  // Only POST is accepted; GET/PUT/OPTIONS are rejected before any work.
  for (const method of ['GET', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']) {
    const r = await h.call({ method, body: space, headers: auth })
    assertRejectedEmpty(r)
  }

  // The new custom header must be exactly "1".
  let r = await h.call({ method: 'POST', body: space })
  assertRejectedEmpty(r)
  for (const value of ['', '0', 'true', '2', '01', '1 ', 'yes']) {
    r = await h.call({ method: 'POST', body: space, headers: { [SETTINGS_HEADER]: value } })
    assertRejectedEmpty(r)
  }

  // The old Explore header never grants access.
  r = await h.call({ method: 'POST', body: space, headers: { 'x-explore-together-settings': '1' } })
  assertRejectedEmpty(r)

  // Origin, when present, must be exactly http(s)://<Host>; Sec-Fetch-Site,
  // when present, must be same-origin. Anything else is rejected.
  for (const origin of ['https://evil.example', 'null', 'http://127.0.0.1:9999', 'file://', 'http://' + HOST + '/']) {
    r = await h.post(space, { origin })
    assertRejectedEmpty(r)
  }
  for (const site of ['cross-site', 'same-site', 'none', '']) {
    r = await h.post(space, { 'sec-fetch-site': site })
    assertRejectedEmpty(r)
  }

  // Same-origin browser requests and origin-less desktop requests are allowed.
  r = await h.post(space, { origin: 'http://' + HOST, 'sec-fetch-site': 'same-origin' })
  assert.equal(r.status, 200)
  assertNoStore(r)
  assert.equal(r.body.enabled, true)
  r = await h.post(space, { origin: 'https://' + HOST })
  assert.equal(r.status, 200)
  assertNoStore(r)
  r = await h.post(space)
  assert.equal(r.status, 200)
  assertNoStore(r)

  // Header names are case-insensitive in HTTP; direct callers may use the
  // canonical casing. Content-Type is never required or inspected.
  r = await h.call({ method: 'POST', body: space, headers: { 'X-Memory-Together-Settings': '1' } })
  assert.equal(r.status, 200)
  assertNoStore(r)
  r = await h.post(space, { 'content-type': 'text/plain' })
  assert.equal(r.status, 200)
  r = await h.post(space, { 'content-type': 'application/x-www-form-urlencoded' })
  assert.equal(r.status, 200)
  r = await h.call({ method: 'POST', body: space, headers: { 'content-type': 'application/json', [SETTINGS_HEADER]: '1' } })
  assert.equal(r.status, 200)
  assert.equal(h.warnings.length, 0)
})

test('request bodies are limited to 4096 bytes, decoded once as UTF-8 and must be object JSON', async t => {
  const h = harness(t)
  const base = JSON.stringify({ action: 'space' })
  const exact = base + ' '.repeat(4096 - Buffer.byteLength(base))
  assert.equal(Buffer.byteLength(exact), 4096)

  // 4096 bytes is allowed, both as one chunk and as several chunks.
  let r = await h.postRaw(exact)
  assert.equal(r.status, 200, r.text)
  assert.equal(r.body.enabled, true)
  const split = [
    Buffer.from(exact.slice(0, 1000), 'utf8'),
    Buffer.from(exact.slice(1000, 3000), 'utf8'),
    Buffer.from(exact.slice(3000), 'utf8'),
  ]
  r = await h.call({ method: 'POST', chunks: split, headers: { [SETTINGS_HEADER]: '1' } })
  assert.equal(r.status, 200, r.text)

  // One byte over the limit is rejected, also when spread across chunks.
  const over = base + ' '.repeat(4097 - Buffer.byteLength(base))
  assert.equal(Buffer.byteLength(over), 4097)
  r = await h.postRaw(over)
  assertRejectedEmpty(r, 413)
  r = await h.call({ method: 'POST', chunks: [Buffer.from(exact, 'utf8'), Buffer.from(' ', 'utf8')], headers: { [SETTINGS_HEADER]: '1' } })
  assertRejectedEmpty(r, 413)

  // The limit is bytes, not characters: 1400 CJK characters fit in a JS
  // string well below 4096 characters but need more than 4096 UTF-8 bytes.
  const longQuery = '琴'.repeat(1400)
  r = await h.post({ action: 'search', query: longQuery })
  assertRejectedEmpty(r, 413)

  // A multibyte character split across two Buffer chunks arrives intact
  // because the body is accumulated and decoded exactly once.
  const query = '跨块中文关键词'
  const payload = Buffer.from(JSON.stringify({ action: 'search', query }), 'utf8')
  const cut = payload.indexOf(Buffer.from('跨', 'utf8')) + 1
  assert.ok(cut > 0)
  r = await h.call({ method: 'POST', chunks: [payload.subarray(0, cut), payload.subarray(cut)], headers: { [SETTINGS_HEADER]: '1' } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.body.query, query)
  assert.deepEqual(r.body.results, [])

  // String chunks from a custom async iterable are accepted as UTF-8 too.
  r = await h.call({ method: 'POST', chunks: ['{"action":', '"space"}'], headers: { [SETTINGS_HEADER]: '1' } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.body.enabled, true)

  // Malformed JSON, empty bodies, non-object JSON and illegal actions all
  // answer 400 with only the stable invalid_request code.
  const invalidRaw = [
    '{not json', '', '   ', 'null', '[]', '["space"]', '"space"', '42', 'true', '{}',
    '{"action":""}', '{"action":123}', '{"action":["space"]}', '{"action":" space "}',
    '{"action":"space"} trailing', '{"action":"totally-unknown-action"}',
  ]
  for (const raw of invalidRaw) {
    r = await h.postRaw(raw)
    assertError(r, 400, 'invalid_request')
  }
  for (const body of [{}, { action: '' }, { action: 123 }, { action: null }, { action: ['space'] }, { action: ' space ' }, { action: 'totally-unknown-action' }]) {
    r = await h.post(body)
    assertError(r, 400, 'invalid_request')
  }

  // A rejected oversized or malformed request never changed the memory.
  r = await h.post({ action: 'space' })
  assert.equal(r.status, 200)
  assert.equal(r.body.memory.totalChars, 0)
  assert.equal(h.warnings.length, 0)
})

test('space, file-read and search expose the seeded nine-topic memory with read-only semantics', async t => {
  const h = harness(t)
  const store = h.getStore()
  await seed(store)

  // space: updated metadata + regenerated index, but bodies never enter it.
  let r = await h.post({ action: 'space' })
  assert.equal(r.status, 200)
  assertNoStore(r)
  assert.equal(r.body.enabled, true)
  const memory = r.body.memory
  assert.equal(memory.roots.length, 9)
  assert.deepEqual(memory.roots.map(root => root.path), TOPIC_FILES)
  const interests = memory.roots.find(root => root.path === 'interests.md')
  assert.equal(interests.name, INTERESTS_NAME)
  assert.equal(interests.description, INTERESTS_DESCRIPTION)
  assert.ok(memory.index.includes(INTERESTS_NAME))
  assert.ok(memory.index.includes(INTERESTS_DESCRIPTION))
  assert.ok(memory.index.includes('interests.md'))
  assert.ok(!memory.index.includes('肖邦'), 'child body must not be in the index')
  assert.ok(!memory.index.includes('最近在学钢琴'), 'file bodies must not be in the index')
  assert.ok(memory.totalChars > 0)
  assert.deepEqual(memory.limits, LIMITS)
  // Untouched topics keep their default title and description.
  const values = memory.roots.find(root => root.path === 'values.md')
  assert.equal(values.name, 'Values and beliefs')
  assert.equal(values.description, DEFAULT_DESCRIPTION)

  // file-read root: body only, metadata separate, version present.
  r = await h.post({ action: 'file-read', path: 'interests.md' })
  assert.equal(r.status, 200)
  assertNoStore(r)
  assert.deepEqual(Object.keys(r.body), ['file'])
  let file = r.body.file
  assert.equal(file.ok, true)
  assert.equal(file.path, 'interests.md')
  assert.equal(file.content, INTERESTS_BODY)
  assert.ok(!file.content.includes('name:'))
  assert.equal(file.name, INTERESTS_NAME)
  assert.equal(file.description, INTERESTS_DESCRIPTION)
  assert.ok(Object.hasOwn(file, 'version'))

  // file-read child: the whole child content.
  r = await h.post({ action: 'file-read', path: 'interests/music.md' })
  assert.equal(r.status, 200)
  assertNoStore(r)
  file = r.body.file
  assert.equal(file.ok, true)
  assert.equal(file.path, 'interests/music.md')
  assert.equal(file.content, MUSIC_BODY)
  assert.ok(Object.hasOwn(file, 'version'))

  // file-read of a missing child is a 404 not_found with no detail.
  r = await h.post({ action: 'file-read', path: 'interests/missing.md' })
  assertError(r, 404, 'not_found')
  assert.ok(!r.text.includes('missing'))

  // search passes the recall result through unchanged.
  const expectedPiano = await store.recall({ query: '钢琴' })
  r = await h.post({ action: 'search', query: '钢琴' })
  assert.equal(r.status, 200)
  assertNoStore(r)
  assert.deepEqual(r.body, expectedPiano)
  assert.equal(r.body.ok, true)
  assert.equal(r.body.query, '钢琴')
  assert.ok(r.body.results.length >= 2)
  const pianoPaths = r.body.results.map(item => item.path)
  assert.ok(pianoPaths.includes('interests.md'))
  assert.ok(pianoPaths.includes('interests/music.md'))
  for (const item of r.body.results) {
    assert.equal(typeof item.path, 'string')
    assert.equal(typeof item.snippet, 'string')
  }
  r = await h.post({ action: 'search', query: '肖邦' })
  assert.equal(r.status, 200)
  assert.deepEqual(r.body, await store.recall({ query: '肖邦' }))
  assert.ok(r.body.results.some(item => item.path === 'interests/music.md'))
  r = await h.post({ action: 'search', query: '妹妹' })
  assert.equal(r.status, 200)
  assert.ok(r.body.results.some(item => item.path === 'relations/family.md'))
  r = await h.post({ action: 'search', query: '不存在的关键词xyz' })
  assert.equal(r.status, 200)
  assert.equal(r.body.ok, true)
  assert.deepEqual(r.body.results, [])

  // search is read-only: nothing on disk changed.
  assert.equal(readFileSync(join(h.memoryDir, 'interests.md'), 'utf8').includes(INTERESTS_BODY.trim()), true)
  assert.equal(isMemoryEnabled(), true)

  // Invalid query shapes are 400 invalid_request; a bad cursor is 400
  // invalid_cursor (the stable code from recall).
  for (const body of [{ action: 'search' }, { action: 'search', query: 123 }, { action: 'search', query: null }, { action: 'search', query: ['钢琴'] }]) {
    r = await h.post(body)
    assertError(r, 400, 'invalid_request')
  }
  r = await h.post({ action: 'search', query: '钢琴', cursor: 'not-a-real-cursor' })
  assertError(r, 400, 'invalid_cursor')
  r = await h.post({ action: 'search', query: '钢琴', cursor: 123 })
  assertError(r, 400, 'invalid_cursor')
  // A query over the 200-code-point limit is a validation failure; its
  // contract code is kept instead of leaking anything else.
  r = await h.post({ action: 'search', query: '琴'.repeat(201) })
  assertError(r, 400, 'query_too_long')

  // readActive failures keep their contract codes and reveal no paths or
  // messages. Direct store results are the oracle for path classification.
  for (const path of ['../outside.md', '/etc/passwd', 'interests\\music.md', 'interests', 'interests/.hidden.md', '']) {
    const direct = await store.readActive(path)
    assert.equal(direct.ok, false, 'store should reject ' + JSON.stringify(path))
    assert.equal(direct.error, 'invalid_path', 'store classification for ' + JSON.stringify(path))
    r = await h.post({ action: 'file-read', path })
    assertError(r, 400, direct.error)
    assert.ok(!r.text.includes('outside'))
    assert.ok(!r.text.includes('passwd'))
    assert.ok(!r.text.includes(h.root))
    assert.ok(!r.text.includes('message'))
    assert.ok(!r.text.includes('stack'))
  }
  for (const path of [undefined, 123, null, ['interests.md'], { path: 'interests.md' }]) {
    const body = path === undefined ? { action: 'file-read' } : { action: 'file-read', path }
    r = await h.post(body)
    assertError(r, 400, 'invalid_path')
  }
})

test('snapshot actions validate parameters, keep stable codes and stay usable while memory is off', async t => {
  const manifest = {
    version: 1,
    id: '1700000000000-snapshot',
    createdAt: 1700000000000,
    files: [
      { path: 'interests.md', sha256: 'a'.repeat(64), size: 128 },
      { path: 'interests/music.md', sha256: 'b'.repeat(64), size: 64 },
    ],
  }
  const calls = []
  let cleared = false
  let busy = false
  let clearFailure = false
  const h = harness(t, undefined, injectedStore => ({
    async list() {
      calls.push(['list'])
      return { ok: true, items: cleared ? [] : [manifest] }
    },
    async read(id, path) {
      calls.push(['read', id, path])
      if (busy) return { ok: false, error: 'busy', message: 'private lock path' }
      if (id === 'corrupt') return { ok: false, error: 'snapshot_corrupt', message: 'private snapshot path' }
      if (id === 'missing' || path === 'missing.md') {
        return { ok: false, error: 'snapshot_not_found', message: 'private snapshot path' }
      }
      return { ok: true, id, path, content: MUSIC_BODY }
    },
    async restore(id, options) {
      calls.push(['restore', id, options])
      if (busy) return { ok: false, error: 'busy', message: 'private lock path' }
      if (id === 'capture-failed') return { ok: false, error: 'capture_failed', message: 'private snapshot path' }
      if (id === 'restore-failed') return { ok: false, error: 'restore_failed', message: 'private snapshot path' }
      if (id === 'missing' || options.path === 'missing.md') {
        return { ok: false, error: 'snapshot_not_found', message: 'private snapshot path' }
      }
      return { ok: true, snapshotId: id, scope: options.path ? 'file' : 'all' }
    },
    async clearAll() {
      calls.push(['clear'])
      if (busy) return { ok: false, error: 'busy', message: 'private lock path' }
      if (clearFailure) return { ok: false, error: 'clear_failed', message: 'private snapshot path' }
      cleared = true
      return injectedStore.clearAll()
    },
  }))
  const store = h.getStore()
  await seed(store)

  let r = await h.post({ action: 'off' })
  assert.equal(r.status, 200)
  assert.deepEqual(r.body, { enabled: false })
  assert.equal(isMemoryEnabled(), false)

  r = await h.post({ action: 'space' })
  assert.equal(r.status, 200)
  assert.equal(r.body.enabled, false)
  assert.ok(r.body.memory.totalChars > 0)
  r = await h.post({ action: 'file-read', path: 'interests.md' })
  assert.equal(r.status, 200)
  assert.equal(r.body.file.content, INTERESTS_BODY)
  r = await h.post({ action: 'search', query: '钢琴' })
  assert.equal(r.status, 200)
  assert.ok(r.body.results.length >= 2)

  r = await h.post({ action: 'snapshot-list' })
  assert.equal(r.status, 200)
  assert.deepEqual(r.body, { ok: true, items: [manifest] })
  r = await h.post({ action: 'snapshot-read', id: manifest.id, path: 'interests/music.md' })
  assert.equal(r.status, 200)
  assert.deepEqual(r.body, { ok: true, id: manifest.id, path: 'interests/music.md', content: MUSIC_BODY })
  r = await h.post({ action: 'snapshot-restore', id: manifest.id, path: 'interests/music.md' })
  assert.equal(r.status, 200)
  assert.deepEqual(r.body, { ok: true, snapshotId: manifest.id, scope: 'file' })
  r = await h.post({ action: 'snapshot-restore', id: manifest.id })
  assert.equal(r.status, 200)
  assert.deepEqual(r.body, { ok: true, snapshotId: manifest.id, scope: 'all' })

  calls.length = 0
  const invalidIds = [
    { action: 'snapshot-read', path: 'interests.md' },
    { action: 'snapshot-read', id: '', path: 'interests.md' },
    { action: 'snapshot-read', id: 123, path: 'interests.md' },
    { action: 'snapshot-read', id: null, path: 'interests.md' },
    { action: 'snapshot-read', id: [], path: 'interests.md' },
    { action: 'snapshot-restore', path: 'interests.md' },
    { action: 'snapshot-restore', id: '', path: 'interests.md' },
    { action: 'snapshot-restore', id: 123, path: 'interests.md' },
    { action: 'snapshot-restore', id: null, path: 'interests.md' },
    { action: 'snapshot-restore', id: [], path: 'interests.md' },
  ]
  for (const body of invalidIds) {
    r = await h.post(body)
    assertError(r, 400, 'invalid_request')
  }
  const invalidPaths = [
    { action: 'snapshot-read', id: manifest.id },
    { action: 'snapshot-read', id: manifest.id, path: '' },
    { action: 'snapshot-read', id: manifest.id, path: 123 },
    { action: 'snapshot-read', id: manifest.id, path: null },
    { action: 'snapshot-read', id: manifest.id, path: [] },
    { action: 'snapshot-restore', id: manifest.id, path: '' },
    { action: 'snapshot-restore', id: manifest.id, path: 123 },
    { action: 'snapshot-restore', id: manifest.id, path: null },
    { action: 'snapshot-restore', id: manifest.id, path: [] },
    ...[
      '../escape.md',
      '/absolute.md',
      'interests\\music.md',
      'interests/.hidden.md',
      'MEMORY.md',
      'interests/music.txt',
      'a'.repeat(LIMITS.path) + '.md',
    ].flatMap(path => [
      { action: 'snapshot-read', id: manifest.id, path },
      { action: 'snapshot-restore', id: manifest.id, path },
    ]),
  ]
  for (const body of invalidPaths) {
    r = await h.post(body)
    assertError(r, 400, 'invalid_path')
  }
  assert.deepEqual(calls, [], 'invalid snapshot requests must not reach the store')

  r = await h.post({ action: 'snapshot-read', id: 'missing', path: 'interests.md' })
  assertError(r, 404, 'snapshot_not_found')
  assert.ok(!r.text.includes('private'))
  r = await h.post({ action: 'snapshot-read', id: manifest.id, path: 'missing.md' })
  assertError(r, 404, 'snapshot_not_found')
  r = await h.post({ action: 'snapshot-restore', id: 'missing' })
  assertError(r, 404, 'snapshot_not_found')
  r = await h.post({ action: 'snapshot-restore', id: manifest.id, path: 'missing.md' })
  assertError(r, 404, 'snapshot_not_found')
  assert.ok(!r.text.includes('private'))

  for (const [body, code] of [
    [{ action: 'snapshot-read', id: 'corrupt', path: 'interests.md' }, 'snapshot_corrupt'],
    [{ action: 'snapshot-restore', id: 'capture-failed' }, 'capture_failed'],
    [{ action: 'snapshot-restore', id: 'restore-failed' }, 'restore_failed'],
  ]) {
    r = await h.post(body)
    assertError(r, 500, code)
    assert.ok(!r.text.includes('private'))
  }
  clearFailure = true
  r = await h.post({ action: 'clear' })
  assertError(r, 500, 'clear_failed')
  assert.ok(!r.text.includes('private'))
  clearFailure = false

  busy = true
  r = await h.post({ action: 'snapshot-restore', id: manifest.id })
  assertError(r, 409, 'busy')
  assert.ok(!r.text.includes('private'))
  r = await h.post({ action: 'clear' })
  assertError(r, 409, 'busy')
  assert.ok(!r.text.includes('private'))
  busy = false
  r = await h.post({ action: 'file-read', path: 'interests.md' })
  assert.equal(r.status, 200)
  assert.equal(r.body.file.content, INTERESTS_BODY)

  r = await h.post({ action: 'clear' })
  assert.equal(r.status, 200)
  assert.deepEqual(r.body, { ok: true })
  assert.equal(isMemoryEnabled(), false)
  r = await h.post({ action: 'space' })
  assert.equal(r.status, 200)
  assert.equal(r.body.enabled, false)
  assert.equal(r.body.memory.totalChars, 0)
  r = await h.post({ action: 'snapshot-list' })
  assert.deepEqual(r.body, { ok: true, items: [] })
  r = await h.post({ action: 'file-read', path: 'interests.md' })
  assert.equal(r.status, 200)
  assert.equal(r.body.file.content.trim(), '')
})

test('on/off persist state.json while memory stays readable, and clear resets all nine topics but keeps the switch', async t => {
  const h = harness(t)
  const store = h.getStore()
  await seed(store)
  const stateFile = join(h.dataDir, 'state.json')

  // Seeded and enabled.
  let r = await h.post({ action: 'space' })
  assert.equal(r.status, 200)
  assert.equal(r.body.enabled, true)
  assert.ok(r.body.memory.totalChars > 0)
  assert.equal(r.body.memory.roots.find(root => root.path === 'interests.md').name, INTERESTS_NAME)

  // off: persisted atomically as {enabled:false}; default memory remains
  // viewable and searchable while the model-side switch is off.
  r = await h.post({ action: 'off' })
  assert.equal(r.status, 200)
  assertNoStore(r)
  assert.deepEqual(r.body, { enabled: false })
  assert.equal(isMemoryEnabled(), false)
  assert.deepEqual(JSON.parse(readFileSync(stateFile, 'utf8')), { enabled: false })
  r = await h.post({ action: 'space' })
  assert.equal(r.status, 200)
  assert.equal(r.body.enabled, false)
  assert.equal(r.body.memory.totalChars > 0, true)
  assert.equal(r.body.memory.roots.find(root => root.path === 'interests.md').name, INTERESTS_NAME)
  r = await h.post({ action: 'file-read', path: 'interests.md' })
  assert.equal(r.status, 200)
  assert.equal(r.body.file.content, INTERESTS_BODY)
  r = await h.post({ action: 'search', query: '钢琴' })
  assert.equal(r.status, 200)
  assert.ok(r.body.results.length >= 2)
  // off again is idempotent.
  r = await h.post({ action: 'off' })
  assert.equal(r.status, 200)
  assert.deepEqual(r.body, { enabled: false })

  // clear while off: active content is wiped, the switch stays
  // off in state.json, and the nine empty templates + index are restored.
  r = await h.post({ action: 'clear' })
  assert.equal(r.status, 200)
  assertNoStore(r)
  assert.deepEqual(r.body, { ok: true })
  assert.equal(isMemoryEnabled(), false)
  assert.deepEqual(JSON.parse(readFileSync(stateFile, 'utf8')), { enabled: false })
  r = await h.post({ action: 'space' })
  assert.equal(r.status, 200)
  assert.equal(r.body.enabled, false)
  assert.equal(r.body.memory.roots.length, 9)
  assert.deepEqual(r.body.memory.roots.map(root => root.path), TOPIC_FILES)
  assert.deepEqual(r.body.memory.roots.map(root => root.name), TOPIC_NAMES)
  assert.ok(r.body.memory.roots.every(root => root.description === DEFAULT_DESCRIPTION))
  assert.equal(r.body.memory.totalChars, 0)
  assert.ok(!r.body.memory.index.includes(INTERESTS_NAME))
  assert.ok(!r.body.memory.index.includes('钢琴'))
  for (const [i, file] of TOPIC_FILES.entries()) {
    assert.ok(r.body.memory.index.includes(file))
    assert.ok(r.body.memory.index.includes(TOPIC_NAMES[i]))
  }
  r = await h.post({ action: 'search', query: '钢琴' })
  assert.equal(r.status, 200)
  assert.deepEqual(r.body.results, [])
  r = await h.post({ action: 'file-read', path: 'interests/music.md' })
  assertError(r, 404, 'not_found')
  r = await h.post({ action: 'file-read', path: 'relations/family.md' })
  assertError(r, 404, 'not_found')
  r = await h.post({ action: 'file-read', path: 'interests.md' })
  assert.equal(r.status, 200)
  assert.equal(r.body.file.content.trim(), '')
  assert.equal(r.body.file.name, 'Interests and desires')
  assert.equal(r.body.file.description, DEFAULT_DESCRIPTION)

  // on: persisted; only one upload of empty memory is there.
  r = await h.post({ action: 'on' })
  assert.equal(r.status, 200)
  assertNoStore(r)
  assert.deepEqual(r.body, { enabled: true })
  assert.equal(isMemoryEnabled(), true)
  assert.deepEqual(JSON.parse(readFileSync(stateFile, 'utf8')), { enabled: true })
  r = await h.post({ action: 'space' })
  assert.equal(r.body.enabled, true)
  assert.equal(r.body.memory.totalChars, 0)
  // on/off toggles back and forth correctly and on again is idempotent.
  r = await h.post({ action: 'on' })
  assert.deepEqual(r.body, { enabled: true })
  r = await h.post({ action: 'off' })
  assert.deepEqual(r.body, { enabled: false })
  r = await h.post({ action: 'on' })
  assert.deepEqual(r.body, { enabled: true })
  // Clearing empty, enabled memory is still {ok:true} and keeps enabled.
  r = await h.post({ action: 'clear' })
  assert.equal(r.status, 200)
  assert.deepEqual(r.body, { ok: true })
  assert.equal(isMemoryEnabled(), true)
  assert.deepEqual(JSON.parse(readFileSync(stateFile, 'utf8')), { enabled: true })
})

test('internal failures answer 500 internal without leaking paths or messages', async t => {
  const h = harness(t)
  const store = h.getStore()
  await seed(store)

  // Make a store method throw an unexpected error: the response must be the
  // generic code only, while the real error text never reaches the client.
  const originalSummary = MemoryStore.prototype.summary
  assert.equal(typeof originalSummary, 'function')
  MemoryStore.prototype.summary = function throwingSummary() {
    throw new Error('secret-path ' + h.root + ' at Object.summary (memory-store.mjs:1:1)')
  }
  try {
    const r = await h.post({ action: 'space' })
    assertError(r, 500, 'internal')
    assert.ok(!r.text.includes('secret-path'))
    assert.ok(!r.text.includes(h.root))
    assert.ok(!r.text.includes('memory-store.mjs'))
    assert.ok(!r.text.includes('summary'))
  } finally {
    MemoryStore.prototype.summary = originalSummary
  }

  // A store result with an unknown error code also becomes internal.
  const originalRead = MemoryStore.prototype.readActive
  MemoryStore.prototype.readActive = function unknownError() {
    return { ok: false, error: 'ENOENT', message: '/secret/path/does/not/exist' }
  }
  try {
    const r = await h.post({ action: 'file-read', path: 'interests.md' })
    assertError(r, 500, 'internal')
    assert.ok(!r.text.includes('ENOENT'))
    assert.ok(!r.text.includes('/secret/path'))
  } finally {
    MemoryStore.prototype.readActive = originalRead
  }

  // The store is healthy again afterwards.
  const r = await h.post({ action: 'space' })
  assert.equal(r.status, 200)
  assert.equal(r.body.memory.roots.find(root => root.path === 'interests.md').name, INTERESTS_NAME)
})

test('activation storage failure only warns, still registers the route, and request errors stay stable and path-free', async t => {
  const root = mkdtempSync(join(tmpdir(), 'memory-together-settings-broken-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = root
  // A regular file where the data directory should be makes ensure() fail.
  writeFileSync(join(root, 'memory-together'), 'not a directory')
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    try { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) } catch { /* ignore */ }
  })

  const registrations = []
  const warnings = []
  assert.doesNotThrow(() => apply({
    logger: { warn: (...args) => warnings.push(args.map(String).join(' ')) },
    effect: fn => fn(),
    webServer: { register(value) { registrations.push(value); return () => {} } },
  }))
  assert.equal(registrations.length, 1)
  assert.equal(registrations[0].path, ROUTE)
  assert.equal(registrations[0].kind, 'exact')
  assert.equal(registrations[0].auth, 'required')
  assert.equal(typeof registrations[0].handler, 'function')
  assert.ok(warnings.length >= 1, 'activation failure must be reported as a warning')
  assert.ok(warnings.join('\n').includes('memory-together'))

  const headers = { [SETTINGS_HEADER]: '1', 'content-type': JSON_TYPE }
  // Unknown actions are still 400 invalid_request without touching storage.
  let r = await call(registrations[0], { method: 'POST', body: { action: 'owner' }, headers })
  assertError(r, 400, 'invalid_request')
  // Every valid action retries initialization before touching the store. The
  // store reports its stable invalid_path code; no raw filesystem error, path
  // or message may reach the settings page.
  const validBodies = [
    { action: 'space' },
    { action: 'file-read', path: 'interests.md' },
    { action: 'search', query: '钢琴' },
    { action: 'clear' },
    { action: 'on' },
    { action: 'off' },
  ]
  for (const body of validBodies) {
    r = await call(registrations[0], { method: 'POST', body, headers })
    assertError(r, 400, 'invalid_path')
    assert.ok(!r.text.includes(root))
    assert.ok(!r.text.includes('not a directory'))
    assert.ok(!/EEXIST|ENOTDIR|ENOENT|EPERM|EACCES/.test(r.text))
  }
})

test('old profile, evidence, activity and owner actions are invalid on the only new route', async t => {
  const h = harness(t)
  assert.equal(h.registrations.length, 1)
  assert.equal(h.route.path, ROUTE)
  assert.equal(h.registrations.filter(route => route.path === '/explore-together/settings').length, 0)

  // Old header plus the new header is still just a normal authorized request
  // with no legacy behaviour; the response has only the new space shape.
  let r = await h.post({ action: 'space' }, { 'x-explore-together-settings': '1', 'x-session-id': 'legacy-session' })
  assert.equal(r.status, 200)
  assert.deepEqual(Object.keys(r.body).sort(), ['enabled', 'memory'])
  assert.equal('profile' in r.body, false)
  assert.equal('profiles' in r.body, false)
  assert.equal('bound' in r.body, false)

  // Every legacy action is rejected with only invalid_request, including old
  // profile/owner/session/evidence payloads.
  const legacyActions = [
    'owner', 'create', 'rename', 'select', 'bind', 'list', 'profiles', 'current', 'memory-status',
    'space-search', 'memory-archive', 'memory-delete', 'evidence-delete', 'evidence', 'archive',
    'archive-list', 'archive-restore', 'archive-delete',
    'organize', 'remember', 'write', 'recall', 'read', 'delete', 'restore', 'export', 'import', 'migrate',
    'settings', 'status',
  ]
  for (const action of legacyActions) {
    r = await h.post({ action })
    assertError(r, 400, 'invalid_request')
    r = await h.post({ action, id: 1, profileId: 1, sessionId: 'sess-1', name: 'x', path: 'interests.md', query: '钢琴' })
    assertError(r, 400, 'invalid_request')
  }

  // Old extra fields on a valid new action are ignored: there is one global
  // memory, no session/profile binding and no per-profile response fields.
  r = await h.post({ action: 'space', sessionId: 'sess-abc', profileId: 7, owner: 'legacy' })
  assert.equal(r.status, 200)
  assert.deepEqual(Object.keys(r.body).sort(), ['enabled', 'memory'])
  assert.equal(r.body.memory.roots.length, 9)

  // Only the memory store directory exists under the data root; no profile
  // database, session binding or old data directory was created.
  assert.deepEqual(readdirSync(h.dataDir).sort(), ['.journal', 'memory'])
  assert.equal(existsSync(join(h.root, 'explore-together')), false)
  assert.deepEqual(readdirSync(join(h.dataDir, 'memory')).filter(item => item.endsWith('.sqlite')), [])
  assert.equal(h.warnings.length, 0)
})
