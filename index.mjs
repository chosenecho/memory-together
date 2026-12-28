import { Buffer } from 'node:buffer'
import { parseRootDocument, MemoryStore, memorySwitch, setMemoryEnabled } from './memory-store.mjs'
import { isSnapshotPath, SnapshotStore } from './snapshots.mjs'

export const name = 'memory-together-settings'
export const inject = ['webServer']

const MAX_BODY = 4096
const SETTINGS_HEADER = 'x-memory-together-settings'
const ROUTE_PATH = '/memory-together/settings'

const ACTIONS = new Set([
  'space',
  'file-read',
  'search',
  'snapshot-list',
  'snapshot-read',
  'snapshot-restore',
  'clear',
  'on',
  'off',
])

// Store validation failures are part of the public contract. They keep their
// stable code so the settings page can tell "you asked for something invalid"
// apart from "that memory does not exist" or "that target already exists".
const INVALID_CODES = new Set([
  'invalid_request',
  'invalid_path',
  'invalid_cursor',
  'invalid_action',
  'invalid_content',
  'invalid_front_matter',
  'invalid_meta',
  'invalid_name',
  'invalid_description',
  'invalid_query',
  'invalid_operation',
  'invalid_operations',
  'invalid_root_file',
  'invalid_target',
  'invalid_from',
  'invalid_to',
  'query_too_long',
  'name_too_long',
  'file_too_long',
  'index_too_long',
  'total_too_long',
  'too_many_operations',
  'text_not_found',
  'ambiguous_match',
  'dangling_link',
  'unsupported_action',
  'protected_path',
  'snapshot_not_found',
])
const SNAPSHOT_FAILURE_CODES = new Set([
  'snapshot_corrupt',
  'capture_failed',
  'restore_failed',
  'clear_failed',
])

// HTTP responses carry only a stable, path-free code. Store results expose the
// code in `error`; MemoryError and Node system errors expose it in `code`.
// Anything unrecognised (filesystem failures, unexpected exceptions, ...)
// becomes a generic 500 `internal` so paths, messages and stacks never reach
// the settings page.
function failure(error) {
  const code = typeof error === 'string'
    ? error
    : error && typeof error === 'object'
      ? (typeof error.error === 'string' ? error.error : typeof error.code === 'string' ? error.code : undefined)
      : undefined
  if (code === 'not_found' || code === 'snapshot_not_found') return [404, code]
  if (code === 'busy') return [409, 'busy']
  if (code === 'conflict') return [409, 'conflict']
  if (typeof code === 'string' && INVALID_CODES.has(code)) return [400, code]
  if (typeof code === 'string' && SNAPSHOT_FAILURE_CODES.has(code)) return [500, code]
  return [500, 'internal']
}

// Diagnostics stay on the Host. Logging is best effort for the same reason:
// a broken logger must never stop the settings plugin or memory storage.
function warn(ctx, message, error) {
  try {
    const detail = error instanceof Error && error.message ? error.message
      : error === undefined || error === null ? '' : String(error)
    const text = detail ? `${message}: ${detail}` : message
    let logger = ctx?.logger
    if (logger && typeof logger.warn !== 'function' && typeof logger === 'function') logger = logger(name)
    if (logger && typeof logger.warn === 'function') { logger.warn(text); return }
    console.warn(text)
  } catch { /* ignore */ }
}

// Node lowercases incoming header names. Accept a case-insensitive lookup as
// well so direct handler callers with plain header bags behave like HTTP.
function readHeader(headers, name) {
  if (!headers || typeof headers !== 'object') return undefined
  const direct = headers[name]
  if (direct !== undefined) return direct
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === name) return headers[key]
  }
  return undefined
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(payload))
}

function sendFailure(res, error) {
  const [status, code] = failure(error)
  return sendJson(res, status, { error: code })
}

export function apply(ctx, options = {}) {
  let store = options.store ?? null
  let snapshotStore = options.snapshotStore ?? null
  let startupError
  // First activation initializes the nine empty topic files once. This is
  // best-effort: a failure only warns and the route is still registered. A
  // later request retries initialization before touching the store.
  try {
    store ??= new MemoryStore()
    snapshotStore ??= new SnapshotStore({ env: process.env, store, fileOps: options.fileOps })
    store.ensure()
  } catch (error) {
    startupError = error
    warn(ctx, 'memory-together: failed to initialize memory storage', error)
  }
  const getStore = action => {
    if (!store) store = new MemoryStore()
    if (!snapshotStore) snapshotStore = new SnapshotStore({ env: process.env, store, fileOps: options.fileOps })
    if (startupError) {
      const damaged = ['invalid_root_file', 'index_too_long'].includes(startupError.code)
      if (!damaged || action === 'file-read' || action === 'search') {
        store.ensure()
        startupError = null
      }
    }
    return store
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: ROUTE_PATH,
    auth: 'required',
    async handler(req, res) {
      res.setHeader('Cache-Control', 'no-store')
      const headers = req.headers || {}
      // Desktop validates the dsh-app origin before forwarding and removes
      // Origin/Fetch-Site. Host authentication and the custom header remain
      // required in both transports; browser requests that do send Origin or
      // Sec-Fetch-Site must be same-origin.
      const origin = readHeader(headers, 'origin')
      const site = readHeader(headers, 'sec-fetch-site')
      const host = readHeader(headers, 'host')
      const badOrigin = origin !== undefined && (typeof host !== 'string'
        || (origin !== 'http://' + host && origin !== 'https://' + host))
      const badSite = site !== undefined && site !== 'same-origin'
      if (req.method !== 'POST' || readHeader(headers, SETTINGS_HEADER) !== '1' || badOrigin || badSite) {
        res.writeHead(403)
        res.end()
        return
      }

      // Accumulate raw bytes and decode once: decoding per chunk corrupts a
      // multibyte UTF-8 character split across TCP chunks. The limit is bytes.
      const chunks = []
      let bytes = 0
      try {
        for await (const part of req) {
          const chunk = Buffer.isBuffer(part) ? part
            : typeof part === 'string' ? Buffer.from(part, 'utf8')
              : ArrayBuffer.isView(part) ? Buffer.from(part.buffer, part.byteOffset, part.byteLength)
                : Buffer.from(String(part), 'utf8')
          bytes += chunk.length
          if (bytes > MAX_BODY) {
            res.writeHead(413)
            res.end()
            return
          }
          chunks.push(chunk)
        }
      } catch {
        sendJson(res, 400, { error: 'invalid_request' })
        return
      }
      const input = Buffer.concat(chunks).toString('utf8')
      let body
      try {
        body = JSON.parse(input)
      } catch {
        sendJson(res, 400, { error: 'invalid_request' })
        return
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        sendJson(res, 400, { error: 'invalid_request' })
        return
      }
      const action = body.action
      if (typeof action !== 'string' || !ACTIONS.has(action)) {
        sendJson(res, 400, { error: 'invalid_request' })
        return
      }

      try {
        const memory = getStore(action)
        if (action === 'space') {
          const state = memorySwitch()
          try {
            const summary = await memory.summary({ includeOccupancy: true, presentation: body.presentation === true })
            return sendJson(res, 200, { ...state, memory: summary })
          } catch (error) {
            if (!['invalid_root_file', 'index_too_long'].includes(error.code)) throw error
            return sendJson(res, 200, { ...state, memory: null, memoryError: error.code })
          }
        }
        if (action === 'file-read') {
          if (typeof body.path !== 'string') return sendJson(res, 400, { error: 'invalid_path' })
          const file = await memory.readActive(body.path, body.presentation === true)
          if (!file || file.ok !== true) return sendFailure(res, file)
          return sendJson(res, 200, { file })
        }
        if (action === 'search') {
          if (typeof body.query !== 'string') return sendJson(res, 400, { error: 'invalid_request' })
          const args = { query: body.query }
          if (body.cursor !== undefined) {
            if (typeof body.cursor !== 'string') return sendJson(res, 400, { error: 'invalid_cursor' })
            args.cursor = body.cursor
          }
          const result = await memory.recall(args, true)
          if (!result || result.ok === false) return sendFailure(res, result)
          return sendJson(res, 200, result)
        }
        if (action === 'snapshot-list') {
          const result = await snapshotStore.list()
          if (result && result.ok === false) return sendFailure(res, result)
          return sendJson(res, 200, Array.isArray(result) ? { ok: true, items: result } : result)
        }
        if (action === 'snapshot-read') {
          if (typeof body.id !== 'string' || !body.id) return sendJson(res, 400, { error: 'invalid_request' })
          if (!isSnapshotPath(body.path)) return sendJson(res, 400, { error: 'invalid_path' })
          const result = await snapshotStore.read(body.id, body.path)
          if (result && result.ok === false) return sendFailure(res, result)
          const content = typeof result === 'string' ? result : result.content
          const view = parseRootDocument(body.path, content, body.presentation === true)
          return sendJson(res, 200, { ok: true, id: body.id, path: body.path, content, ...(view.name || body.presentation === true ? { view } : {}) })
        }
        if (action === 'snapshot-restore') {
          if (typeof body.id !== 'string' || !body.id) return sendJson(res, 400, { error: 'invalid_request' })
          if (body.path !== undefined && !isSnapshotPath(body.path)) return sendJson(res, 400, { error: 'invalid_path' })
          const result = await snapshotStore.restore(body.id, body.path === undefined ? {} : { path: body.path })
          if (result && result.ok === false) return sendFailure(res, result)
          return sendJson(res, 200, result)
        }
        if (action === 'clear') {
          const result = await snapshotStore.clearAll()
          if (result && result.ok === false) return sendFailure(res, result)
          return sendJson(res, 200, { ok: true })
        }
        // on / off
        const desired = action === 'on'
        const result = await setMemoryEnabled(desired)
        if (result && typeof result === 'object' && result.ok === false) return sendFailure(res, result)
        // setMemoryEnabled returns a boolean; verify the persisted state
        // instead of interpreting that boolean, so a silent failure (the
        // switch did not actually move) is reported as internal, not success.
        const { enabled, stateError } = memorySwitch()
        if (stateError || enabled !== desired) return sendFailure(res, { ok: false, error: 'internal' })
        return sendJson(res, 200, { enabled })
      } catch (error) {
        const [status, code] = failure(error)
        try {
          if (!res.headersSent) sendJson(res, status, { error: code })
          else res.end()
        } catch {
          try { res.end() } catch { /* ignore */ }
        }
      }
    },
  }))
}
