// Memory Together — file-backed long-term memory store.
//
// Everything lives in `$DSH_HOME/memory-together/` (default `~/.dsh`):
//   memory/                 nine fixed root files, child files, generated MEMORY.md
//   memory/.archive/        deleted items (invisible to recall and search)
//   state.json              { "enabled": boolean }
//   .journal/<opId>/        write-ahead staging + old tree used for rollback/recovery
//
// There is no database and no dependency outside Node's built-ins. All public
// methods are synchronous; JavaScript's single event loop therefore serialises
// reads and writes within one process.

import {
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  lstatSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { homedir } from 'node:os'
import path, { posix } from 'node:path'
import { EventEmitter } from 'node:events'

// ---------------------------------------------------------------------------
// Public constants

export const DEFAULT_DESCRIPTION = 'No entries yet.'

export const ROOTS = Object.freeze([
  Object.freeze({ path: 'material.md', name: 'Material living conditions', description: DEFAULT_DESCRIPTION }),
  Object.freeze({ path: 'relations.md', name: 'Social relationships', description: DEFAULT_DESCRIPTION }),
  Object.freeze({ path: 'identity.md', name: 'Identity and social context', description: DEFAULT_DESCRIPTION }),
  Object.freeze({ path: 'history.md', name: 'Personal history', description: DEFAULT_DESCRIPTION }),
  Object.freeze({ path: 'ability.md', name: 'Knowledge and abilities', description: DEFAULT_DESCRIPTION }),
  Object.freeze({ path: 'interests.md', name: 'Interests and desires', description: DEFAULT_DESCRIPTION }),
  Object.freeze({ path: 'values.md', name: 'Values and beliefs', description: DEFAULT_DESCRIPTION }),
  Object.freeze({ path: 'activities.md', name: 'Activities and works', description: DEFAULT_DESCRIPTION }),
  Object.freeze({ path: 'possibilities.md', name: 'Possibilities not yet realized', description: DEFAULT_DESCRIPTION }),
])

export const LIMITS = Object.freeze({
  name: 60,
  description: 200,
  index: 3000,
  file: 32000,
  total: 500000,
  readPage: 8000,
  searchPageSize: 20,
  path: 320,
  operations: 100,
  query: 200,
})

const ROOT_BY_PATH = new Map(ROOTS.map(root => [root.path, root]))
const ROOT_BY_LOWER = new Map(ROOTS.map(root => [root.path.toLowerCase(), root.path]))
const ROOT_PATHS = new Set(ROOTS.map(root => root.path))
const INDEX_FILE = 'MEMORY.md'
const ARCHIVE_DIR = '.archive'
const ARCHIVE_PREFIX = '.archive/'
const ARCHIVE_PATH_LIMIT = LIMITS.path + 160
const ARCHIVE_META_FILE = '.manifest.json'
const MANIFEST_FILE = 'manifest.json'
const MAX_CURSOR_LENGTH = 4096
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/
const WINDOWS_FORBIDDEN_RE = /[<>:"|?*]/

// ---------------------------------------------------------------------------
// Errors

export class MemoryError extends Error {
  constructor(code, message, details) {
    super(message)
    this.name = 'MemoryError'
    this.code = code
    if (details !== undefined) this.details = details
  }
}

class CrashSignal extends Error {
  constructor(phase) {
    super(`Simulated crash at phase ${phase}`)
    this.name = 'CrashSignal'
    this.phase = phase
  }
}

function failureFromError(error) {
  if (error instanceof MemoryError) {
    const result = { ok: false, error: error.code, message: error.message }
    if (error.details !== undefined) result.details = error.details
    return result
  }
  const detail = error && typeof error.message === 'string' ? error.message : String(error)
  return { ok: false, error: 'internal', message: `Memory storage failed unexpectedly: ${detail}` }
}

function invalidRequest(message, details) {
  return new MemoryError('invalid_request', message, details)
}

function invalidCursor(message) {
  return new MemoryError('invalid_cursor', message)
}

// ---------------------------------------------------------------------------
// Small utilities

function codePointLength(value) {
  let count = 0
  for (const _ of String(value)) count++
  return count
}

function sha256(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function newOpId() {
  return `${Date.now().toString(36)}-${randomBytes(6).toString('hex')}`
}

function describeRaw(raw) {
  if (typeof raw !== 'string') return String(raw)
  const clipped = raw.length > 100 ? `${raw.slice(0, 100)}…` : raw
  return JSON.stringify(clipped)
}

function lstatOrNull(target) {
  try {
    return lstatSync(target)
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null
    throw error
  }
}

function pathInside(parent, child) {
  const relative = path.relative(parent, child)
  if (relative === '') return true
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return false
  return true
}

function realPathInside(realParent, realChild) {
  if (process.platform === 'win32') {
    return pathInside(realParent.toLowerCase(), realChild.toLowerCase())
  }
  return pathInside(realParent, realChild)
}

function removeTree(target) {
  const stat = lstatOrNull(target)
  if (!stat) return false
  if (stat.isSymbolicLink()) {
    // Never follow a link: remove only the link itself. On Windows a directory
    // junction sometimes needs rmdir rather than unlink.
    try {
      unlinkSync(target)
    } catch (error) {
      if (error && (error.code === 'EPERM' || error.code === 'EISDIR' || error.code === 'ENOTDIR')) {
        try {
          rmdirSync(target)
        } catch (nested) {
          if (!nested || nested.code !== 'ENOENT') throw nested
        }
      } else if (!error || error.code !== 'ENOENT') {
        throw error
      }
    }
    return true
  }
  if (stat.isDirectory()) {
    let entries = []
    try {
      entries = readdirSync(target, { withFileTypes: true })
    } catch (error) {
      if (error && error.code === 'ENOENT') return true
      throw error
    }
    for (const entry of entries) removeTree(path.join(target, entry.name))
    try {
      rmdirSync(target)
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error
    }
    return true
  }
  try {
    unlinkSync(target)
  } catch (error) {
    if (!error || error.code !== 'ENOENT') throw error
  }
  return true
}

function writeFileAtomic(target, content) {
  const directory = path.dirname(target)
  mkdirSync(directory, { recursive: true })
  const temporary = path.join(directory, `.${path.basename(target)}.${newOpId()}.tmp`)
  try {
    writeFileSync(temporary, content, 'utf8')
    renameSync(temporary, target)
  } catch (error) {
    try {
      unlinkSync(temporary)
    } catch {
      // The temporary file may never have been created.
    }
    throw error
  }
}

// ---------------------------------------------------------------------------
// Data directory, state file and in-process change notifications

function resolveHome(env) {
  const raw = env && typeof env === 'object' ? env.DSH_HOME : undefined
  if (typeof raw === 'string' && raw.trim() !== '') {
    const trimmed = raw.trim()
    if (trimmed === '~') return homedir()
    if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) return path.join(homedir(), trimmed.slice(2))
    return path.resolve(trimmed)
  }
  return path.join(homedir(), '.dsh')
}

export function memoryDataDirectory(env = process.env) {
  return path.join(resolveHome(env), 'memory-together')
}

export function memoryFilesDirectory(env = process.env) {
  return path.join(memoryDataDirectory(env), 'memory')
}

export function memoryStatePath(env = process.env) {
  return path.join(memoryDataDirectory(env), 'state.json')
}

export const memoryEvents = new EventEmitter()

export function isMemoryEnabled(env = process.env) {
  try {
    const parsed = JSON.parse(readFileSync(memoryStatePath(env), 'utf8'))
    return !(parsed && parsed.enabled === false)
  } catch {
    return true
  }
}

export function setMemoryEnabled(enabled, env = process.env) {
  if (typeof enabled !== 'boolean') {
    throw new MemoryError('invalid_request', 'Memory enabled state must be a boolean.', { field: 'enabled' })
  }
  const directory = memoryDataDirectory(env)
  mkdirSync(directory, { recursive: true })
  writeFileAtomic(memoryStatePath(env), `${JSON.stringify({ enabled }, null, 2)}\n`)
  memoryEvents.emit('change', enabled)
  return enabled
}

// ---------------------------------------------------------------------------
// Root document format and generated index

function serializeRoot(root) {
  return `---\nname: ${JSON.stringify(root.name)}\ndescription: ${JSON.stringify(root.description)}\n---\n\n${root.body}`
}

function rootFormatError(relPath, detail) {
  return new MemoryError(
    'invalid_root_file',
    `Root memory file "${relPath}" is not in the expected format: ${detail}`,
    { path: relPath },
  )
}

function parseRootDocument(relPath, source) {
  let text = typeof source === 'string' ? source : ''
  if (text.startsWith('\uFEFF')) text = text.slice(1)
  const lines = text.split('\n')
  // Tolerate CRLF in the four header lines without altering body line endings.
  const head = index => (lines[index] ?? '').replace(/\r$/, '')
  if (head(0) !== '---') throw rootFormatError(relPath, 'the first line must be "---".')
  if (!lines[1] || !head(1).startsWith('name: ')) {
    throw rootFormatError(relPath, 'the second line must be `name: "<JSON string>"`.')
  }
  if (!lines[2] || !head(2).startsWith('description: ')) {
    throw rootFormatError(relPath, 'the third line must be `description: "<JSON string>"`.')
  }
  if (head(3) !== '---') throw rootFormatError(relPath, 'the front matter must close with "---".')
  if (lines.length < 5 || head(4) !== '') {
    throw rootFormatError(relPath, 'the closing "---" must be followed by a blank line and the body.')
  }
  let name
  let description
  try {
    name = JSON.parse(head(1).slice('name: '.length))
  } catch {
    throw rootFormatError(relPath, '`name` is not a valid JSON string.')
  }
  try {
    description = JSON.parse(head(2).slice('description: '.length))
  } catch {
    throw rootFormatError(relPath, '`description` is not a valid JSON string.')
  }
  if (typeof name !== 'string' || typeof description !== 'string') {
    throw rootFormatError(relPath, '`name` and `description` must both be JSON strings.')
  }
  return { name, description, body: lines.slice(5).join('\n') }
}

function generateIndexFromRoots(roots) {
  const lines = ROOTS.map((root) => {
    const value = roots instanceof Map ? roots.get(root.path) : roots[root.path]
    return `- [${value.name}](${root.path}) — ${value.description}`
  })
  return `${lines.join('\n')}\n`
}

function indexEntryLength(name, rootPath, description) {
  return codePointLength(`- [${name}](${rootPath}) — ${description}`)
}

function indexTooLongError(roots, index) {
  const entries = ROOTS.map((definition, order) => {
    const root = roots.get(definition.path)
    return {
      path: definition.path,
      name: root.name,
      description: root.description,
      length: indexEntryLength(root.name, definition.path, root.description),
      order,
    }
  })
    .sort((a, b) => b.length - a.length || a.order - b.order)
    .map(({ order, ...entry }) => entry)
  const length = codePointLength(index)
  return new MemoryError(
    'index_too_long',
    `The generated MEMORY.md index is ${length} characters; the limit is ${LIMITS.index}. Shorten the name or description of these root entries (longest first): ${entries.slice(0, 5).map(entry => `${entry.path} (${entry.length})`).join(', ')}; values are never truncated.`,
    { length, limit: LIMITS.index, entries },
  )
}

// ---------------------------------------------------------------------------
// Relative Markdown link analysis (fenced/inline code and reference definitions)

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/

function stripBlockquote(line) {
  let text = line
  for (;;) {
    const match = /^ {0,3}> ?/.exec(text)
    if (!match) return text
    text = text.slice(match[0].length)
  }
}

function analyzeMarkdownLines(source) {
  const rawLines = source.split('\n')
  const lines = []
  let offset = 0
  let fence = null
  for (const rawLine of rawLines) {
    const raw = rawLine.replace(/\r$/, '')
    const stripped = stripBlockquote(raw)
    let inFence = false
    let isFence = false
    if (fence) {
      inFence = true
      const close = FENCE_CLOSE_RE.exec(stripped)
      if (close && close[1][0] === fence.char && close[1].length >= fence.len) {
        isFence = true
        fence = null
      }
    } else {
      const open = FENCE_OPEN_RE.exec(stripped)
      if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
        fence = { char: open[1][0], len: open[1].length }
        isFence = true
      }
    }
    lines.push({ raw, text: stripped, offset, inFence, isFence })
    offset += rawLine.length + 1
  }
  return lines
}

function markdownCodeRanges(source, lines) {
  const ranges = []
  for (const line of lines) {
    if (line.inFence || line.isFence) ranges.push([line.offset, line.offset + line.raw.length])
  }
  const inFence = index => ranges.some(([from, to]) => index >= from && index < to)
  let i = 0
  while (i < source.length) {
    if (inFence(i)) {
      i++
      continue
    }
    if (source[i] === '`') {
      let n = 0
      while (source[i + n] === '`') n++
      let j = i + n
      let found = -1
      while (j < source.length) {
        if (inFence(j)) {
          j++
          continue
        }
        if (source[j] === '`') {
          let m = 0
          while (source[j + m] === '`') m++
          if (m === n) {
            found = j
            break
          }
          j += m
          continue
        }
        j++
      }
      if (found >= 0) {
        ranges.push([i, found + n])
        i = found + n
        continue
      }
      i += n
      continue
    }
    i++
  }
  return ranges
}

function isEscapedCharacter(text, index) {
  let count = 0
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) count++
  return count % 2 === 1
}

function findMatchingOpenBracket(source, closeIndex) {
  let depth = 0
  for (let i = closeIndex; i >= 0; i--) {
    if (isEscapedCharacter(source, i)) continue
    const ch = source[i]
    if (ch === ']') depth++
    else if (ch === '[') {
      depth--
      if (depth === 0) return i
      if (depth < 0) return -1
    }
  }
  return -1
}

function splitLinkTarget(raw) {
  let target = String(raw ?? '').trim()
  if (!target) return ''
  if (target.startsWith('<')) {
    const close = target.indexOf('>')
    if (close > 0) return target.slice(1, close)
  }
  const space = target.search(/\s/)
  if (space > 0) {
    const rest = target.slice(space).trim()
    if (!rest || /^["'(]/.test(rest)) target = target.slice(0, space)
  }
  return target
}

// Inline links/images in document order, excluding fenced code and inline code.
function extractInlineLinkTargets(source) {
  if (typeof source !== 'string' || !source) return []
  const lines = analyzeMarkdownLines(source)
  const ranges = markdownCodeRanges(source, lines)
  const inCode = index => ranges.some(([from, to]) => index >= from && index < to)
  const targets = []
  for (let i = 0; i + 1 < source.length; i++) {
    if (source[i] !== ']' || source[i + 1] !== '(') continue
    if (isEscapedCharacter(source, i) || inCode(i)) continue
    let j = i + 2
    while (j < source.length && (source[j] === ' ' || source[j] === '\t')) j++
    let close = -1
    if (source[j] === '<') {
      const gt = source.indexOf('>', j + 1)
      if (gt < 0) continue
      let k = gt + 1
      while (k < source.length && source[k] !== ')' && source[k] !== '\n' && source[k] !== '\r') k++
      if (source[k] !== ')') continue
      close = k
    } else {
      let depth = 1
      let k = j
      while (k < source.length) {
        const ch = source[k]
        if (ch === '\n' || ch === '\r') break
        if (ch === '\\' && k + 1 < source.length) {
          k += 2
          continue
        }
        if (ch === '(') depth++
        else if (ch === ')') {
          depth--
          if (depth === 0) break
        }
        k++
      }
      if (depth !== 0 || k >= source.length) continue
      close = k
    }
    const open = findMatchingOpenBracket(source, i)
    if (open < 0 || inCode(open)) continue
    const target = splitLinkTarget(source.slice(i + 2, close))
    if (target) targets.push(target)
  }
  return targets
}

// Reference-style definitions: `[label]: target "title"`.
function extractReferenceDefinitionTargets(source) {
  if (typeof source !== 'string' || !source) return []
  const targets = []
  for (const line of analyzeMarkdownLines(source)) {
    if (line.inFence || line.isFence) continue
    const match = /^ {0,3}\[[^\]]+\]:[ \t]*(?:<([^>\n]+)>|(\S+))/.exec(line.text)
    if (!match) continue
    const target = splitLinkTarget(match[1] ?? match[2] ?? '')
    if (target) targets.push(target)
  }
  return targets
}

function extractMarkdownLinkTargets(source) {
  return [...extractInlineLinkTargets(source), ...extractReferenceDefinitionTargets(source)]
}

// Returns null when the target is not a relative `.md` link that should be checked.
// Otherwise returns { resolved } where `resolved` is the memory-relative path
// (or an escaping path, which will not be found in the active file set).
function resolveRelativeMarkdownLink(fromPath, rawTarget) {
  let target = String(rawTarget ?? '').trim()
  if (!target) return null
  if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1).trim()
  if (!target) return null
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(target)) return null
  if (target.startsWith('#') || target.startsWith('//')) return null
  const hash = target.indexOf('#')
  let pathPart = hash >= 0 ? target.slice(0, hash) : target
  const query = pathPart.indexOf('?')
  if (query >= 0) pathPart = pathPart.slice(0, query)
  if (!pathPart) return null
  let decoded = pathPart
  try {
    decoded = decodeURIComponent(pathPart)
  } catch {
    // Keep the raw text for malformed escapes.
  }
  if (!decoded.toLowerCase().endsWith('.md')) return null
  if (decoded.includes('\\') || CONTROL_RE.test(decoded) || decoded.startsWith('/')) {
    return { resolved: decoded }
  }
  const base = posix.dirname(fromPath)
  const joined = base === '.' ? decoded : posix.join(base, decoded)
  return { resolved: posix.normalize(joined) }
}

function findDanglingLinks(draft) {
  const active = new Set([...ROOT_PATHS, ...draft.activeFiles.keys()])
  const documents = []
  for (const root of ROOTS) documents.push({ path: root.path, text: draft.roots.get(root.path).body })
  for (const [filePath, content] of draft.activeFiles) documents.push({ path: filePath, text: content })
  const dangling = []
  for (const document of documents) {
    for (const target of extractMarkdownLinkTargets(document.text)) {
      const resolution = resolveRelativeMarkdownLink(document.path, target)
      if (!resolution) continue
      if (!active.has(resolution.resolved)) {
        dangling.push({ path: document.path, target, resolved: resolution.resolved })
      }
    }
  }
  return dangling
}

// ---------------------------------------------------------------------------
// Local lexical search (original terms, Chinese characters/bigrams, whole words)

const HAN_RE = /\p{Script=Han}+/u
const SEARCH_RUN_RE = /\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}])+/gu

function normalizeForSearch(text) {
  return String(text ?? '').normalize('NFKC').toLowerCase()
}

function isHanRun(run) {
  return HAN_RE.test(run)
}

function indexTokens(text) {
  const normalized = normalizeForSearch(text)
  const tokens = new Set()
  for (const match of normalized.matchAll(SEARCH_RUN_RE)) {
    const run = match[0]
    if (isHanRun(run)) {
      const chars = Array.from(run)
      for (let i = 0; i < chars.length; i++) {
        tokens.add(`h:${chars[i]}`)
        if (i + 1 < chars.length) tokens.add(`h:${chars[i]}${chars[i + 1]}`)
      }
    } else {
      tokens.add(`w:${run}`)
    }
  }
  return tokens
}

function queryTokens(query) {
  const normalized = normalizeForSearch(query)
  const tokens = []
  const seen = new Set()
  for (const match of normalized.matchAll(SEARCH_RUN_RE)) {
    const run = match[0]
    const parts = []
    if (isHanRun(run)) {
      const chars = Array.from(run)
      if (chars.length === 1) parts.push(`h:${chars[0]}`)
      else for (let i = 0; i + 1 < chars.length; i++) parts.push(`h:${chars[i]}${chars[i + 1]}`)
    } else {
      parts.push(`w:${run}`)
    }
    for (const token of parts) {
      if (!seen.has(token)) {
        seen.add(token)
        tokens.push(token)
      }
    }
  }
  return tokens
}

function makeSnippet(text, needles, radius = 60) {
  const source = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!source) return ''
  const normalized = normalizeForSearch(source)
  let best = null
  for (const needle of needles) {
    if (!needle) continue
    const at = normalized.indexOf(needle)
    if (at < 0) continue
    if (!best || at < best.at || (at === best.at && needle.length > best.length)) {
      best = { at, length: needle.length }
    }
  }
  let center = 0
  if (best) {
    center = normalized.length === source.length
      ? best.at
      : Math.min(source.length, Math.round((best.at * source.length) / normalized.length))
  }
  const chars = Array.from(source)
  const prefixChars = Array.from(source.slice(0, center)).length
  const start = Math.max(0, prefixChars - radius)
  const end = Math.min(chars.length, prefixChars + (best?.length ?? 0) + radius)
  const piece = chars.slice(start, end).join('')
  return `${start > 0 ? '…' : ''}${piece}${end < chars.length ? '…' : ''}`
}

function searchState(state, query) {
  const tokens = queryTokens(query)
  if (!tokens.length) return []
  const needle = normalizeForSearch(query).trim()
  const documents = []
  for (const definition of ROOTS) {
    const root = state.roots.get(definition.path)
    documents.push({
      path: definition.path,
      root: true,
      name: root.name,
      description: root.description,
      fields: [
        { field: 'name', text: root.name, weight: 5 },
        { field: 'description', text: root.description, weight: 3 },
        { field: 'body', text: root.body, weight: 1 },
      ],
    })
  }
  for (const [filePath, content] of state.activeFiles) {
    documents.push({
      path: filePath,
      root: false,
      fields: [{ field: 'body', text: content, weight: 1 }],
    })
  }
  const hits = []
  for (const document of documents) {
    const fields = document.fields.map(entry => ({
      ...entry,
      tokenSet: indexTokens(entry.text),
      normalized: normalizeForSearch(entry.text),
    }))
    let score = 0
    let matched = 0
    for (const token of tokens) {
      let bestWeight = 0
      for (const entry of fields) if (entry.tokenSet.has(token)) bestWeight = Math.max(bestWeight, entry.weight)
      if (bestWeight > 0) {
        matched++
        score += bestWeight
      }
    }
    if (matched < tokens.length) continue
    let phraseField = null
    for (const entry of fields) {
      if (needle && entry.normalized.includes(needle)) {
        phraseField = entry
        break
      }
    }
    if (phraseField) score += 4
    const matchesAny = entry => tokens.some(token => entry.tokenSet.has(token))
    const bodyField = fields.find(entry => entry.field === 'body')
    const descriptionField = fields.find(entry => entry.field === 'description')
    const nameField = fields.find(entry => entry.field === 'name')
    const snippetField = phraseField
      ?? (bodyField && matchesAny(bodyField) ? bodyField : null)
      ?? (descriptionField && matchesAny(descriptionField) ? descriptionField : null)
      ?? (nameField && matchesAny(nameField) ? nameField : null)
      ?? fields[0]
    const needles = [needle, ...tokens.map(token => token.replace(/^[hw]:/, ''))].filter(Boolean)
    const snippet = makeSnippet(snippetField?.text ?? '', needles)
    const version = sha256(JSON.stringify(fields.map(entry => [entry.field, entry.text])))
    const hit = { path: document.path, snippet, score, _version: version }
    if (document.root) {
      hit.name = document.name
      hit.description = document.description
    }
    hits.push(hit)
  }
  hits.sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return hits
}

function searchDigest(hits) {
  return sha256(hits.map(hit => `${hit.path}\u0000${hit._version}`).join('\n'))
}

function encodeCursor(payload) {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
}

function decodeCursor(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_CURSOR_LENGTH) return null
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.v !== 1) return null
    return parsed
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// Path validation

function invalidPathError(raw, reason, detail, extra) {
  return new MemoryError(
    'invalid_path',
    `Invalid memory path ${describeRaw(raw)}: ${detail}`,
    { reason, ...(extra ?? {}) },
  )
}

function isWindowsReservedSegment(segment) {
  const stem = segment.split('.')[0].toUpperCase()
  return /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(stem)
}

function validateRelativePath(raw, { requireMarkdown = true } = {}) {
  if (typeof raw !== 'string') throw invalidPathError(raw, 'not_string', 'the path must be a string.')
  if (raw.length === 0) throw invalidPathError(raw, 'empty', 'the path must not be empty.')
  const length = codePointLength(raw)
  if (length > LIMITS.path) {
    throw invalidPathError(raw, 'too_long', `the path is ${length} characters; the limit is ${LIMITS.path}.`)
  }
  if (CONTROL_RE.test(raw)) throw invalidPathError(raw, 'control_character', 'control characters are not allowed.')
  if (raw.includes('\\')) throw invalidPathError(raw, 'backslash', 'backslashes are not allowed; use "/" between segments.')
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) {
    throw invalidPathError(raw, 'absolute', 'absolute paths are not allowed; use a path relative to the memory directory.')
  }
  const segments = raw.split('/')
  for (const segment of segments) {
    if (segment === '') throw invalidPathError(raw, 'empty_segment', 'empty path segments are not allowed.')
    if (segment === '.') throw invalidPathError(raw, 'dot_segment', '"." segments are not allowed.')
    if (segment === '..') throw invalidPathError(raw, 'parent_segment', '".." segments are not allowed.')
    if (segment.startsWith('.')) throw invalidPathError(raw, 'hidden_segment', 'segments starting with "." are not allowed.')
    if (WINDOWS_FORBIDDEN_RE.test(segment)) {
      throw invalidPathError(raw, 'invalid_character', 'characters < > : " | ? * are not allowed.')
    }
    if (isWindowsReservedSegment(segment)) {
      throw invalidPathError(raw, 'reserved_name', 'Windows reserved device names (CON, PRN, AUX, NUL, COM1-9, LPT1-9) are not allowed.')
    }
    if (segment.endsWith('.') || segment.endsWith(' ')) {
      throw invalidPathError(raw, 'invalid_segment', 'segments must not end with a dot or space.')
    }
    if (Buffer.byteLength(segment, 'utf8') > 255) {
      throw invalidPathError(raw, 'segment_too_long', 'each path segment must be at most 255 UTF-8 bytes for cross-platform filesystem compatibility.')
    }
  }
  if (requireMarkdown && !raw.endsWith('.md')) {
    throw invalidPathError(raw, 'not_markdown', 'child memory files must use the ".md" extension.')
  }
  return segments
}

function parseArchiveInput(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.length === 0) {
    throw new MemoryError('invalid_path', 'Archive path must be a non-empty string such as ".archive/notes.md".', { reason: 'empty' })
  }
  const length = codePointLength(rawPath)
  if (length > ARCHIVE_PATH_LIMIT) {
    throw new MemoryError('invalid_path', `Archive path is ${length} characters; the limit is ${ARCHIVE_PATH_LIMIT}.`, { reason: 'too_long' })
  }
  if (CONTROL_RE.test(rawPath)) {
    throw new MemoryError('invalid_path', 'Invalid archive path: control characters are not allowed.', { reason: 'control_character' })
  }
  if (rawPath.includes('\\')) {
    throw new MemoryError('invalid_path', 'Invalid archive path: backslashes are not allowed; use "/" between segments.', { reason: 'backslash' })
  }
  if (rawPath.startsWith('/') || /^[A-Za-z]:/.test(rawPath)) {
    throw new MemoryError('invalid_path', 'Invalid archive path: use a path relative to the memory directory.', { reason: 'absolute' })
  }
  const segments = rawPath.split('/')
  if (segments[0] !== ARCHIVE_DIR) {
    throw new MemoryError('invalid_path', 'Archive paths must start with ".archive/".', { reason: 'not_archive_path', path: describeRaw(rawPath) })
  }
  if (segments.length < 2) {
    throw new MemoryError('invalid_path', 'Archive path must name an item inside ".archive/".', { reason: 'missing_archive_item' })
  }
  for (const segment of segments.slice(1)) {
    if (segment === '') throw new MemoryError('invalid_path', 'Invalid archive path: empty path segments are not allowed.', { reason: 'empty_segment' })
    if (segment === '.' || segment === '..' || segment.startsWith('.')) {
      throw new MemoryError('invalid_path', 'Invalid archive path: "." and ".." and hidden segments are not allowed inside the archive.', { reason: 'hidden_segment' })
    }
    if (WINDOWS_FORBIDDEN_RE.test(segment)) {
      throw new MemoryError('invalid_path', 'Invalid archive path: characters < > : " | ? * are not allowed.', { reason: 'invalid_character' })
    }
    if (segment.endsWith('.') || segment.endsWith(' ')) {
      throw new MemoryError('invalid_path', 'Invalid archive path: segments must not end with a dot or space.', { reason: 'invalid_segment' })
    }
    if (Buffer.byteLength(segment, 'utf8') > 255) {
      throw new MemoryError('invalid_path', 'Invalid archive path: each segment must be at most 255 UTF-8 bytes.', { reason: 'segment_too_long' })
    }
  }
  return segments.slice(1).join('/')
}

// Top-level fixed names are reserved regardless of letter case so behaviour is
// consistent on case-insensitive Windows file systems.
function reservedTopKind(segments) {
  if (segments.length === 1) {
    const lower = segments[0].toLowerCase()
    if (lower === 'memory.md') return 'index'
    if (ROOT_BY_LOWER.has(lower)) return 'root'
  }
  return null
}

function reservedAncestorKind(segments) {
  if (segments.length > 1) {
    const lower = segments[0].toLowerCase()
    if (lower === 'memory.md') return 'index'
    if (ROOT_BY_LOWER.has(lower)) return 'root'
  }
  return null
}

function protectedRootError(rawPath, verb, canonical) {
  return new MemoryError(
    'invalid_path',
    `"${rawPath}" is a fixed root memory file${canonical && canonical !== rawPath ? ` ("${canonical}")` : ''} and cannot be ${verb}; rewrite its content or metadata instead.`,
    { reason: 'protected_root', path: rawPath },
  )
}

function readOnlyIndexError(rawPath) {
  return new MemoryError(
    'invalid_path',
    `"${rawPath}" is the generated memory index (MEMORY.md) and is read-only.`,
    { reason: 'read_only_index', path: rawPath },
  )
}

function symlinkPathError(relPath, archive = false) {
  return new MemoryError(
    'invalid_path',
    `${archive ? 'Archived path' : 'Memory path'} "${relPath}" cannot be used because it is, or passes through, a symbolic link or junction.`,
    { reason: 'symlink', path: relPath },
  )
}

function archivedPathError(rawPath) {
  return new MemoryError(
    'archived',
    `"${rawPath}" is archived and cannot be read as active memory.`,
    { path: rawPath },
  )
}

function isWellFormedArchiveReadPath(raw) {
  if (raw === ARCHIVE_DIR) return true
  if (!raw.startsWith(ARCHIVE_PREFIX)) return false
  const rest = raw.slice(ARCHIVE_PREFIX.length).split('/')
  if (rest.length === 0) return false
  return rest.every(segment => (
    segment !== ''
    && segment !== '.'
    && segment !== '..'
    && !segment.startsWith('.')
    && !segment.includes('\\')
    && !CONTROL_RE.test(segment)
    && !WINDOWS_FORBIDDEN_RE.test(segment)
    && !segment.endsWith('.')
    && !segment.endsWith(' ')
  ))
}

function normalizeReadPath(raw) {
  if (typeof raw === 'string' && isWellFormedArchiveReadPath(raw)) throw archivedPathError(raw)
  const segments = validateRelativePath(raw, { requireMarkdown: true })
  const reserved = reservedTopKind(segments)
  if (reserved === 'index') throw readOnlyIndexError(raw)
  if (reserved === 'root') return { path: ROOT_BY_LOWER.get(segments[0].toLowerCase()), isRoot: true, segments: [ROOT_BY_LOWER.get(segments[0].toLowerCase())] }
  const ancestor = reservedAncestorKind(segments)
  if (ancestor === 'index') throw readOnlyIndexError(segments[0])
  if (ancestor === 'root') throw protectedRootError(raw, 'used as a directory', ROOT_BY_LOWER.get(segments[0].toLowerCase()))
  return { path: raw, isRoot: false, segments }
}

// ---------------------------------------------------------------------------
// Archive naming helpers

function archiveStamp(date = new Date()) {
  const pad = (value, width = 2) => String(value).padStart(width, '0')
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}-${pad(date.getUTCMilliseconds(), 3)}`
}

const ARCHIVE_STAMP_RE = /^(.*)-(\d{8}-\d{6}-\d{3})(?:-(\d+))?(\.[^./]*)?$/

function stripArchiveStamp(name) {
  const match = ARCHIVE_STAMP_RE.exec(name)
  if (!match) return name
  return `${match[1]}${match[4] ?? ''}`
}

// The archive keeps a tiny hidden map from each top-level archive container
// name to its original top-level name. Without it, a legitimate file or
// directory whose own name ends in a timestamp-shaped suffix would be
// misidentified when listed or restored. The heuristic strip above remains
// only as a fallback for archives that predate or lack the map.
function emptyArchiveMeta() {
  return new Map()
}

function loadArchiveMeta(archiveRoot, strictLinks) {
  const target = path.join(archiveRoot, ARCHIVE_META_FILE)
  const stat = lstatOrNull(target)
  if (!stat) return emptyArchiveMeta()
  if (stat.isSymbolicLink() || !stat.isFile()) {
    if (strictLinks) throw symlinkPathError(`${ARCHIVE_PREFIX}${ARCHIVE_META_FILE}`, true)
    return emptyArchiveMeta()
  }
  try {
    const parsed = JSON.parse(readFileSync(target, 'utf8'))
    const originalTop = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed.originalTop : null
    if (!originalTop || typeof originalTop !== 'object' || Array.isArray(originalTop)) return emptyArchiveMeta()
    const meta = new Map()
    for (const [archiveName, originalName] of Object.entries(originalTop)) {
      if (typeof archiveName !== 'string' || typeof originalName !== 'string') continue
      if (!archiveName || !originalName || archiveName.startsWith('.') || originalName.startsWith('.')) continue
      if (archiveName.includes('/') || originalName.includes('/')) continue
      meta.set(archiveName, originalName)
    }
    return meta
  } catch {
    return emptyArchiveMeta()
  }
}

function deriveOriginalPathWithMeta(archiveRel, archiveMeta) {
  const segments = archiveRel.split('/')
  const top = segments[0]
  const mapped = archiveMeta instanceof Map ? archiveMeta.get(top) : undefined
  segments[0] = mapped !== undefined ? mapped : stripArchiveStamp(top)
  return segments.join('/')
}

function archiveTopStillPresent(draft, top) {
  const prefix = `${top}/`
  for (const key of draft.archiveFiles.keys()) if (key === top || key.startsWith(prefix)) return true
  for (const dir of draft.archiveDirs) if (dir === top || dir.startsWith(prefix)) return true
  return false
}

function pruneArchiveMeta(draft, archiveRel) {
  const top = archiveRel.split('/')[0]
  if (!archiveTopStillPresent(draft, top)) draft.archiveMeta.delete(top)
}

// ---------------------------------------------------------------------------
// Draft helpers (pure in-memory state manipulation)

function cloneDraft(state) {
  const draft = {
    roots: new Map(),
    activeFiles: new Map(state.activeFiles),
    activeDirs: new Set(state.activeDirs),
    archiveFiles: new Map(state.archiveFiles),
    archiveDirs: new Set(state.archiveDirs),
    archiveMeta: new Map(state.archiveMeta ?? []),
    index: state.index,
  }
  for (const definition of ROOTS) {
    const value = state.roots.get(definition.path)
    draft.roots.set(definition.path, { name: value.name, description: value.description, body: value.body })
  }
  return draft
}

function lowerSet(values) {
  const result = new Set()
  for (const value of values) result.add(value.toLowerCase())
  return result
}

// True when `rel` is already used, is a descendant of an existing file, or is
// an ancestor of an existing entry. Existing ancestor directories are allowed.
function occupiedIn(filesLower, dirsLower, rel) {
  const lower = rel.toLowerCase()
  const segments = lower.split('/')
  let prefix = ''
  for (let i = 0; i < segments.length; i++) {
    prefix = i === 0 ? segments[i] : `${prefix}/${segments[i]}`
    const isFile = filesLower.has(prefix)
    const isDir = dirsLower.has(prefix)
    if (isFile || isDir) {
      if (i === segments.length - 1) return true
      if (isFile) return true
    }
  }
  const slash = `${lower}/`
  for (const file of filesLower) if (file.startsWith(slash)) return true
  for (const dir of dirsLower) if (dir.startsWith(slash)) return true
  return false
}

function activeOccupancy(draft) {
  const files = lowerSet(['memory.md', ...ROOTS.map(root => root.path), ...draft.activeFiles.keys()])
  const dirs = lowerSet(draft.activeDirs)
  return { files, dirs }
}

function activeOccupied(draft, rel) {
  const { files, dirs } = activeOccupancy(draft)
  return occupiedIn(files, dirs, rel)
}

function archiveOccupancy(draft) {
  return { files: lowerSet(draft.archiveFiles.keys()), dirs: lowerSet(draft.archiveDirs) }
}

function archiveOccupied(draft, rel) {
  const { files, dirs } = archiveOccupancy(draft)
  return occupiedIn(files, dirs, rel)
}

function ensureActiveParents(draft, rel) {
  const segments = rel.split('/')
  for (let i = 1; i < segments.length; i++) draft.activeDirs.add(segments.slice(0, i).join('/'))
}

function ensureArchiveParents(draft, rel) {
  const segments = rel.split('/')
  for (let i = 1; i < segments.length; i++) draft.archiveDirs.add(segments.slice(0, i).join('/'))
}

function uniqueArchivePath(draft, originalPath, kind) {
  if (!archiveOccupied(draft, originalPath)) return originalPath
  const stamp = archiveStamp()
  // Only the first segment is decorated; the archive metadata map records the
  // original first segment (and the heuristic strip is a fallback). Nested
  // archived files therefore keep recovering their exact original path, and a
  // collision never hides inside an existing archive folder.
  const segments = originalPath.split('/')
  const first = segments[0]
  const stampFirst = (suffix) => (first.endsWith('.md')
    ? `${first.slice(0, -3)}${suffix}.md`
    : `${first}${suffix}`)
  let counter = 1
  for (;;) {
    const suffix = counter === 1 ? `-${stamp}` : `-${stamp}-${counter}`
    const candidate = [stampFirst(suffix), ...segments.slice(1)].join('/')
    if (!archiveOccupied(draft, candidate)) return candidate
    counter++
  }
}

function pruneArchiveEmptyParents(draft, rel) {
  const segments = rel.split('/')
  segments.pop()
  while (segments.length > 0) {
    const dir = segments.join('/')
    if (!draft.archiveDirs.has(dir)) {
      segments.pop()
      continue
    }
    const prefix = `${dir}/`
    const hasChildFile = [...draft.archiveFiles.keys()].some(key => key.startsWith(prefix))
    const hasChildDir = [...draft.archiveDirs].some(key => key.startsWith(prefix))
    if (hasChildFile || hasChildDir) break
    draft.archiveDirs.delete(dir)
    segments.pop()
  }
}

function draftTotalChars(draft) {
  let total = 0
  for (const definition of ROOTS) total += codePointLength(draft.roots.get(definition.path).body)
  for (const content of draft.activeFiles.values()) total += codePointLength(content)
  return total
}

function validateDraft(draft) {
  // Root metadata and per-file size checks.
  for (const definition of ROOTS) {
    const root = draft.roots.get(definition.path)
    const nameLength = codePointLength(root.name)
    if (nameLength > LIMITS.name) {
      throw new MemoryError(
        'name_too_long',
        `The title (name) of root file "${definition.path}" is ${nameLength} characters; the limit is ${LIMITS.name}. Shorten it; values are never truncated.`,
        { path: definition.path, field: 'name', length: nameLength, limit: LIMITS.name },
      )
    }
    const descriptionLength = codePointLength(root.description)
    if (descriptionLength > LIMITS.description) {
      throw new MemoryError(
        'description_too_long',
        `The description of root file "${definition.path}" is ${descriptionLength} characters; the limit is ${LIMITS.description}. Shorten it; values are never truncated.`,
        { path: definition.path, field: 'description', length: descriptionLength, limit: LIMITS.description },
      )
    }
    const bodyLength = codePointLength(root.body)
    if (bodyLength > LIMITS.file) {
      throw new MemoryError(
        'file_too_long',
        `Root file "${definition.path}" is ${bodyLength} characters; the per-file limit is ${LIMITS.file}. Shorten or split it; content is never truncated.`,
        { path: definition.path, length: bodyLength, limit: LIMITS.file },
      )
    }
  }
  for (const [filePath, content] of draft.activeFiles) {
    const length = codePointLength(content)
    if (length > LIMITS.file) {
      throw new MemoryError(
        'file_too_long',
        `Memory file "${filePath}" is ${length} characters; the per-file limit is ${LIMITS.file}. Shorten or split it; content is never truncated.`,
        { path: filePath, length, limit: LIMITS.file },
      )
    }
  }
  const total = draftTotalChars(draft)
  if (total > LIMITS.total) {
    const largest = []
    for (const definition of ROOTS) {
      largest.push({ path: definition.path, length: codePointLength(draft.roots.get(definition.path).body) })
    }
    for (const [filePath, content] of draft.activeFiles) largest.push({ path: filePath, length: codePointLength(content) })
    largest.sort((a, b) => b.length - a.length || (a.path < b.path ? -1 : 1))
    const top = largest.slice(0, 10)
    throw new MemoryError(
      'total_too_long',
      `All active memory totals ${total} characters; the limit is ${LIMITS.total}. Shorten, merge, or remove content (largest first: ${top.slice(0, 5).map(item => `${item.path} (${item.length})`).join(', ')}); content is never truncated.`,
      { length: total, limit: LIMITS.total, largest: top },
    )
  }
  const index = generateIndexFromRoots(draft.roots)
  const indexLength = codePointLength(index)
  if (indexLength > LIMITS.index) {
    throw indexTooLongError(draft.roots, index)
  }
  const dangling = findDanglingLinks(draft)
  if (dangling.length > 0) {
    const first = dangling[0]
    throw new MemoryError(
      'dangling_link',
      `Broken relative Markdown link${dangling.length === 1 ? '' : 's'}: "${first.path}" links to "${first.target}", which does not resolve to an active memory file${dangling.length > 1 ? ` (and ${dangling.length - 1} more)` : ''}. Update the link or create the missing file in the same batch.`,
      { links: dangling },
    )
  }
  draft.index = index
  return index
}

// ---------------------------------------------------------------------------
// Staging writer

function writeDraftToStage(stageDir, draft) {
  mkdirSync(stageDir, { recursive: true })
  const writeRel = (rel, content) => {
    const target = path.join(stageDir, ...rel.split('/'))
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, content, 'utf8')
  }
  const sortedDirs = [...draft.activeDirs].sort((a, b) => a.split('/').length - b.split('/').length || (a < b ? -1 : a > b ? 1 : 0))
  for (const dir of sortedDirs) mkdirSync(path.join(stageDir, ...dir.split('/')), { recursive: true })
  for (const filePath of [...draft.activeFiles.keys()].sort()) writeRel(filePath, draft.activeFiles.get(filePath))
  for (const definition of ROOTS) writeRel(definition.path, serializeRoot(draft.roots.get(definition.path)))
  writeRel(INDEX_FILE, draft.index)
  mkdirSync(path.join(stageDir, ARCHIVE_DIR), { recursive: true })
  for (const dir of [...draft.archiveDirs].sort()) mkdirSync(path.join(stageDir, ARCHIVE_DIR, ...dir.split('/')), { recursive: true })
  for (const rel of [...draft.archiveFiles.keys()].sort()) writeRel(`${ARCHIVE_DIR}/${rel}`, draft.archiveFiles.get(rel))
  if (draft.archiveMeta && draft.archiveMeta.size > 0) {
    const originalTop = {}
    for (const [archiveName, originalName] of [...draft.archiveMeta].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
      originalTop[archiveName] = originalName
    }
    writeRel(`${ARCHIVE_DIR}/${ARCHIVE_META_FILE}`, `${JSON.stringify({ version: 1, originalTop })}\n`)
  }
}

function readManifest(entryDir) {
  try {
    const parsed = JSON.parse(readFileSync(path.join(entryDir, MANIFEST_FILE), 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

function writeManifest(entryDir, manifest) {
  writeFileAtomic(path.join(entryDir, MANIFEST_FILE), `${JSON.stringify(manifest)}\n`)
}

// ---------------------------------------------------------------------------
// MemoryStore

export class MemoryStore {
  constructor({ env = process.env, hooks = null } = {}) {
    this.env = env ?? process.env
    this.dataDir = memoryDataDirectory(this.env)
    this.root = memoryFilesDirectory(this.env)
    this.archiveRoot = path.join(this.root, ARCHIVE_DIR)
    this.journalRoot = path.join(this.dataDir, '.journal')
    this._hooks = hooks
  }

  // ----- lifecycle ------------------------------------------------------

  ensure() {
    this._prepareForRead()
    return this.summary()
  }

  summary() {
    this._prepareForRead()
    const state = this._scanState({ strictLinks: false, withArchive: false })
    const index = this._readIndexFile()
    let totalChars = 0
    for (const definition of ROOTS) totalChars += codePointLength(state.roots.get(definition.path).body)
    for (const content of state.activeFiles.values()) totalChars += codePointLength(content)
    return {
      index,
      roots: ROOTS.map((definition) => {
        const root = state.roots.get(definition.path)
        return { path: definition.path, name: root.name, description: root.description }
      }),
      totalChars,
      limits: { ...LIMITS },
    }
  }

  readIndex() {
    this._prepareForRead()
    return this._readIndexFile()
  }

  _prepareForRead() {
    this._recoverJournal()
    this._ensureLayout()
  }

  _ensureDir(directory, label) {
    const stat = lstatOrNull(directory)
    if (!stat) {
      mkdirSync(directory, { recursive: true })
      return
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new MemoryError('invalid_path', `The ${label} is not a real directory.`, { reason: 'unsafe_directory' })
    }
  }

  _ensureLayout() {
    const dataStat = lstatOrNull(this.dataDir)
    if (dataStat && (dataStat.isSymbolicLink() || !dataStat.isDirectory())) {
      throw new MemoryError('invalid_path', 'The memory data directory is not a real directory.', { reason: 'unsafe_directory' })
    }
    mkdirSync(this.dataDir, { recursive: true })
    this._ensureDir(this.root, 'memory directory')
    this._ensureDir(this.archiveRoot, 'archive directory')
    this._ensureDir(this.journalRoot, 'journal directory')
    for (const definition of ROOTS) {
      const target = path.join(this.root, definition.path)
      const stat = lstatOrNull(target)
      if (!stat) {
        writeFileAtomic(target, serializeRoot({ name: definition.name, description: definition.description, body: '' }))
        continue
      }
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new MemoryError(
          'invalid_path',
          `Root memory file "${definition.path}" is missing or is not a regular file.`,
          { reason: 'unsafe_root', path: definition.path },
        )
      }
    }
    const indexStat = lstatOrNull(path.join(this.root, INDEX_FILE))
    if (!indexStat) {
      const roots = this._loadRootsForIndex()
      const index = generateIndexFromRoots(roots)
      const length = codePointLength(index)
      if (length > LIMITS.index) {
        throw indexTooLongError(roots, index)
      }
      writeFileAtomic(path.join(this.root, INDEX_FILE), index)
    } else if (indexStat.isSymbolicLink() || !indexStat.isFile()) {
      throw new MemoryError('invalid_path', `"${INDEX_FILE}" is generated by the plugin and must be a regular file.`, {
        reason: 'unsafe_index',
        path: INDEX_FILE,
      })
    }
  }

  _loadRootsForIndex() {
    const roots = new Map()
    for (const definition of ROOTS) {
      const target = path.join(this.root, definition.path)
      const stat = lstatOrNull(target)
      if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
        throw new MemoryError('invalid_path', `Root memory file "${definition.path}" is missing or is not a regular file.`, {
          reason: 'unsafe_root',
          path: definition.path,
        })
      }
      roots.set(definition.path, parseRootDocument(definition.path, readFileSync(target, 'utf8')))
    }
    return roots
  }

  _readIndexFile() {
    const target = path.join(this.root, INDEX_FILE)
    const stat = lstatOrNull(target)
    if (!stat) {
      const index = generateIndexFromRoots(this._loadRootsForIndex())
      const length = codePointLength(index)
      if (length > LIMITS.index) {
        throw indexTooLongError(this._loadRootsForIndex(), index)
      }
      writeFileAtomic(target, index)
      return index
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new MemoryError('invalid_path', `"${INDEX_FILE}" is generated by the plugin and must be a regular file.`, {
        reason: 'unsafe_index',
        path: INDEX_FILE,
      })
    }
    return readFileSync(target, 'utf8')
  }

  // ----- journal recovery ----------------------------------------------

  _recoverJournal() {
    const stat = lstatOrNull(this.journalRoot)
    if (!stat) return
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new MemoryError('invalid_path', 'The journal directory is not a real directory.', { reason: 'unsafe_directory' })
    }
    let entries = []
    try {
      entries = readdirSync(this.journalRoot, { withFileTypes: true })
    } catch (error) {
      if (error && error.code === 'ENOENT') return
      throw error
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      const entryDir = path.join(this.journalRoot, entry.name)
      let entryStat
      try {
        entryStat = lstatOrNull(entryDir)
      } catch (error) {
        throw new MemoryError('recovery_failed', `An interrupted memory update could not be inspected: ${error.message}`, { journal: entry.name })
      }
      if (!entryStat) continue
      if (entryStat.isSymbolicLink() || !entryStat.isDirectory()) {
        // Unknown leftover files are not journals; remove them without following links.
        try {
          removeTree(entryDir)
        } catch (error) {
          throw new MemoryError('recovery_failed', `A leftover journal entry could not be cleaned up: ${error.message}`, { journal: entry.name })
        }
        continue
      }
      try {
        this._recoverJournalEntry(entryDir)
      } catch (error) {
        if (error instanceof MemoryError && error.code === 'recovery_failed') throw error
        throw new MemoryError('recovery_failed', `An interrupted memory update could not be recovered: ${error.message}`, { journal: entry.name })
      }
    }
    try {
      rmdirSync(this.journalRoot)
    } catch {
      // A non-empty or locked directory can be retried on the next call.
    }
  }

  _recoverJournalEntry(entryDir) {
    const manifest = readManifest(entryDir)
    if (manifest && manifest.phase === 'committed') {
      removeTree(entryDir)
      return
    }
    const oldDir = path.join(entryDir, 'old')
    const oldStat = lstatOrNull(oldDir)
    if (oldStat) {
      removeTree(this.root)
      renameSync(oldDir, this.root)
    } else if (manifest && manifest.phase === 'applying' && manifest.hadMemory === false) {
      removeTree(this.root)
    }
    removeTree(entryDir)
  }

  _ensureJournalRoot() {
    mkdirSync(this.dataDir, { recursive: true })
    const stat = lstatOrNull(this.journalRoot)
    if (stat) {
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new MemoryError('invalid_path', 'The journal directory is not a real directory.', { reason: 'unsafe_directory' })
      }
      return
    }
    mkdirSync(this.journalRoot, { recursive: true })
  }

  _hook(phase, info) {
    const hooks = this._hooks
    if (!hooks) return
    if (typeof hooks.crashAt === 'function' && hooks.crashAt(phase, info)) throw new CrashSignal(phase)
    if (phase !== 'committed' && typeof hooks.failAt === 'function' && hooks.failAt(phase, info)) {
      throw new Error(`Injected storage failure at phase ${phase}`)
    }
  }

  _commitDraft(draft, { action = 'write' } = {}) {
    this._ensureJournalRoot()
    const opId = newOpId()
    const entryDir = path.join(this.journalRoot, opId)
    const stageDir = path.join(entryDir, 'stage')
    const oldDir = path.join(entryDir, 'old')
    mkdirSync(entryDir, { recursive: true })
    try {
      writeDraftToStage(stageDir, draft)
      const hadMemory = lstatOrNull(this.root) !== null
      const base = { version: 1, opId, action, hadMemory }
      writeManifest(entryDir, { ...base, phase: 'prepared' })
      this._hook('prepared', { opId })
      writeManifest(entryDir, { ...base, phase: 'applying' })
      this._hook('applying', { opId })
      if (hadMemory) renameSync(this.root, oldDir)
      this._hook('displaced', { opId })
      renameSync(stageDir, this.root)
      this._hook('applied', { opId })
      writeManifest(entryDir, { ...base, phase: 'committed' })
      this._hook('committed', { opId })
    } catch (error) {
      if (error instanceof CrashSignal) throw error
      const previousMessage = error && typeof error.message === 'string' ? error.message : String(error)
      try {
        this._recoverJournalEntry(entryDir)
      } catch (rollbackError) {
        const rollbackMessage = rollbackError && typeof rollbackError.message === 'string' ? rollbackError.message : String(rollbackError)
        throw new MemoryError(
          'rollback_failed',
          `The memory update failed (${previousMessage}) and automatic rollback also failed (${rollbackMessage}). The write-ahead journal was kept and will be retried on the next memory operation.`,
          { opId },
        )
      }
      throw error
    }
    try {
      removeTree(entryDir)
      try {
        rmdirSync(this.journalRoot)
      } catch {
        // The journal root may be missing or non-empty; either is harmless.
      }
    } catch {
      // The committed marker lets a later recovery finish cleaning this up.
    }
  }

  // ----- tree scanning --------------------------------------------------

  _scanState({ strictLinks = true, withArchive = true } = {}) {
    const state = {
      roots: new Map(),
      activeFiles: new Map(),
      activeDirs: new Set(),
      archiveFiles: new Map(),
      archiveDirs: new Set(),
      archiveMeta: emptyArchiveMeta(),
      index: '',
    }
    state.roots = this._loadRootsForIndex()
    const seenLower = new Map()
    for (const definition of ROOTS) seenLower.set(definition.path.toLowerCase(), definition.path)
    seenLower.set(INDEX_FILE.toLowerCase(), INDEX_FILE)
    const walkActive = (absoluteDir, relativeDir) => {
      let entries
      try {
        entries = readdirSync(absoluteDir, { withFileTypes: true })
      } catch (error) {
        if (error && error.code === 'ENOENT') return
        throw error
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      for (const entry of entries) {
        const name = entry.name
        if (relativeDir === '') {
          if (name === ARCHIVE_DIR) continue
          if (name.toLowerCase() === INDEX_FILE.toLowerCase()) continue
          // Root files were already loaded (and validated) above.
          if (ROOT_BY_LOWER.has(name.toLowerCase())) continue
        }
        if (name.startsWith('.')) continue
        const rel = relativeDir ? `${relativeDir}/${name}` : name
        const absolute = path.join(absoluteDir, name)
        const stat = lstatOrNull(absolute)
        if (!stat) continue
        if (entry.isSymbolicLink() || stat.isSymbolicLink()) {
          if (strictLinks) throw symlinkPathError(rel)
          continue
        }
        if (stat.isDirectory()) {
          let valid = true
          try {
            validateRelativePath(rel, { requireMarkdown: false })
          } catch {
            valid = false
          }
          if (!valid) continue
          const lower = rel.toLowerCase()
          if (seenLower.has(lower)) {
            if (strictLinks) {
              throw new MemoryError('invalid_path', `Memory path "${rel}" collides with "${seenLower.get(lower)}" on case-insensitive file systems.`, {
                reason: 'case_collision',
                path: rel,
              })
            }
            continue
          }
          seenLower.set(lower, rel)
          state.activeDirs.add(rel)
          walkActive(absolute, rel)
          continue
        }
        if (!stat.isFile()) continue
        if (!name.endsWith('.md')) continue
        let valid = true
        try {
          validateRelativePath(rel, { requireMarkdown: true })
        } catch {
          valid = false
        }
        if (!valid) continue
        const lower = rel.toLowerCase()
        if (seenLower.has(lower)) {
          if (strictLinks) {
            throw new MemoryError('invalid_path', `Memory path "${rel}" collides with "${seenLower.get(lower)}" on case-insensitive file systems.`, {
              reason: 'case_collision',
              path: rel,
            })
          }
          continue
        }
        seenLower.set(lower, rel)
        state.activeFiles.set(rel, readFileSync(absolute, 'utf8'))
      }
    }
    walkActive(this.root, '')
    if (withArchive) this._scanArchiveInto(state, strictLinks)
    state.index = generateIndexFromRoots(state.roots)
    return state
  }

  _scanArchiveInto(state, strictLinks) {
    const archiveStat = lstatOrNull(this.archiveRoot)
    if (!archiveStat) return
    if (archiveStat.isSymbolicLink() || !archiveStat.isDirectory()) {
      if (strictLinks) {
        throw new MemoryError('invalid_path', 'The archive directory is not a real directory.', { reason: 'unsafe_archive' })
      }
      return
    }
    state.archiveMeta = loadArchiveMeta(this.archiveRoot, strictLinks)
    const seen = new Set()
    const walk = (absoluteDir, relativeDir) => {
      let entries
      try {
        entries = readdirSync(absoluteDir, { withFileTypes: true })
      } catch (error) {
        if (error && error.code === 'ENOENT') return
        throw error
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      for (const entry of entries) {
        const name = entry.name
        if (name.startsWith('.')) continue
        const rel = relativeDir ? `${relativeDir}/${name}` : name
        if (CONTROL_RE.test(rel) || rel.includes('\\')) continue
        const absolute = path.join(absoluteDir, name)
        const stat = lstatOrNull(absolute)
        if (!stat) continue
        if (entry.isSymbolicLink() || stat.isSymbolicLink()) {
          if (strictLinks) throw symlinkPathError(`${ARCHIVE_PREFIX}${rel}`, true)
          continue
        }
        const lower = rel.toLowerCase()
        if (seen.has(lower)) {
          if (strictLinks) {
            throw new MemoryError('invalid_path', `Archived path "${ARCHIVE_PREFIX}${rel}" collides on case-insensitive file systems.`, {
              reason: 'case_collision',
              path: `${ARCHIVE_PREFIX}${rel}`,
            })
          }
          continue
        }
        seen.add(lower)
        if (stat.isDirectory()) {
          state.archiveDirs.add(rel)
          walk(absolute, rel)
        } else if (stat.isFile()) {
          state.archiveFiles.set(rel, readFileSync(absolute, 'utf8'))
        }
      }
    }
    walk(this.archiveRoot, '')
  }

  // ----- active reads ---------------------------------------------------

  _resolveActiveFile(segments, displayPath) {
    const rootStat = lstatOrNull(this.root)
    if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      throw new MemoryError('not_found', `Memory file "${displayPath}" was not found.`, { path: displayPath })
    }
    let current = this.root
    for (let i = 0; i < segments.length; i++) {
      current = path.join(current, segments[i])
      const stat = lstatOrNull(current)
      if (!stat) {
        throw new MemoryError('not_found', `Memory file "${displayPath}" was not found.`, { path: displayPath })
      }
      if (stat.isSymbolicLink()) throw symlinkPathError(displayPath)
      const last = i === segments.length - 1
      if (!last) {
        if (!stat.isDirectory()) {
          throw new MemoryError('not_found', `Memory file "${displayPath}" was not found.`, { path: displayPath })
        }
      } else if (!stat.isFile()) {
        throw new MemoryError('invalid_path', `"${displayPath}" is not a regular file.`, { reason: 'not_a_file', path: displayPath })
      }
    }
    const realRoot = realpathSync(this.root)
    const realTarget = realpathSync(current)
    if (realTarget === realRoot || !realPathInside(realRoot, realTarget)) {
      throw new MemoryError('invalid_path', `Memory path "${displayPath}" resolves outside the memory directory.`, {
        reason: 'outside_memory',
        path: displayPath,
      })
    }
    return realTarget
  }

  readActive(rawPath) {
    try {
      this._prepareForRead()
      const normalized = normalizeReadPath(rawPath)
      const absolute = this._resolveActiveFile(normalized.segments, normalized.path)
      const raw = readFileSync(absolute, 'utf8')
      const version = sha256(raw)
      if (normalized.isRoot) {
        const parsed = parseRootDocument(normalized.path, raw)
        return {
          ok: true,
          path: normalized.path,
          content: parsed.body,
          version,
          name: parsed.name,
          description: parsed.description,
        }
      }
      return { ok: true, path: normalized.path, content: raw, version }
    } catch (error) {
      return failureFromError(error)
    }
  }

  // ----- recall ---------------------------------------------------------

  recall(args = {}) {
    try {
      if (args === undefined || args === null) args = {}
      if (typeof args !== 'object' || Array.isArray(args)) {
        throw invalidRequest('recall expects an object with optional "path", "query", or "cursor" fields.')
      }
      const hasPath = args.path !== undefined
      const hasQuery = args.query !== undefined
      const hasCursor = args.cursor !== undefined
      if (hasPath && hasQuery) {
        throw invalidRequest('Provide either "path" or "query", not both.')
      }
      this._prepareForRead()
      if (!hasPath && !hasQuery) {
        if (hasCursor) throw invalidCursor('A cursor requires the "path" or "query" it was issued for.')
        return { ok: true, path: INDEX_FILE, content: this._readIndexFile() }
      }
      if (hasPath) {
        if (typeof args.path !== 'string') throw invalidRequest('"path" must be a string.')
        if (hasCursor && typeof args.cursor !== 'string') throw invalidCursor('The cursor must be a string returned by a previous recall call.')
        const active = this.readActive(args.path)
        if (!active.ok) return active
        let offset = 0
        if (hasCursor) {
          const cursor = decodeCursor(args.cursor)
          if (!cursor || cursor.k !== 'read') throw invalidCursor('The cursor is invalid or does not belong to a path read.')
          if (cursor.path !== active.path) throw invalidCursor('The cursor belongs to a different memory file. Pass the same "path" and cursor.')
          if (cursor.version !== active.version) {
            throw invalidCursor('The cursor is stale because this file changed. Read the file again from the beginning.')
          }
          if (!Number.isInteger(cursor.offset) || cursor.offset <= 0) throw invalidCursor('The cursor offset is invalid.')
          offset = cursor.offset
        }
        const characters = Array.from(active.content)
        if (hasCursor && offset >= characters.length) throw invalidCursor('The cursor offset is past the end of this memory file.')
        const pageLength = Math.min(LIMITS.readPage, Math.max(0, characters.length - offset))
        const content = characters.slice(offset, offset + pageLength).join('')
        const result = { ok: true, path: active.path, content, version: active.version }
        if (active.name !== undefined) result.name = active.name
        if (active.description !== undefined) result.description = active.description
        if (offset + pageLength < characters.length) {
          result.nextCursor = encodeCursor({ v: 1, k: 'read', path: active.path, offset: offset + pageLength, version: active.version })
        }
        return result
      }
      if (typeof args.query !== 'string') throw invalidRequest('"query" must be a string.')
      const query = args.query
      if (query.trim().length === 0) throw invalidRequest('"query" must not be empty.')
      const queryLength = codePointLength(query)
      if (queryLength > LIMITS.query) {
        throw new MemoryError('query_too_long', `The search query is ${queryLength} characters; the limit is ${LIMITS.query}. Use a shorter keyword or phrase.`, {
          length: queryLength,
          limit: LIMITS.query,
        })
      }
      if (hasCursor && typeof args.cursor !== 'string') throw invalidCursor('The cursor must be a string returned by a previous recall call.')
      const state = this._scanState({ strictLinks: false, withArchive: false })
      const hits = searchState(state, query)
      const digest = searchDigest(hits)
      let offset = 0
      if (hasCursor) {
        const cursor = decodeCursor(args.cursor)
        if (!cursor || cursor.k !== 'search') throw invalidCursor('The cursor is invalid or does not belong to a search.')
        if (cursor.query !== query) throw invalidCursor('The cursor belongs to a different search query. Pass the same "query" and cursor.')
        if (cursor.digest !== digest) {
          throw invalidCursor('Search results changed since this cursor was issued. Run the search again from the beginning.')
        }
        if (!Number.isInteger(cursor.offset) || cursor.offset <= 0 || cursor.offset >= hits.length) {
          throw invalidCursor('The cursor offset is invalid for this search.')
        }
        offset = cursor.offset
      }
      const page = hits.slice(offset, offset + LIMITS.searchPageSize).map((hit) => {
        const item = { path: hit.path }
        if (hit.name !== undefined) item.name = hit.name
        if (hit.description !== undefined) item.description = hit.description
        item.snippet = hit.snippet
        return item
      })
      const result = { ok: true, query, results: page }
      if (offset + page.length < hits.length) {
        result.nextCursor = encodeCursor({ v: 1, k: 'search', query, offset: offset + page.length, digest })
      }
      return result
    } catch (error) {
      return failureFromError(error)
    }
  }

  // ----- write ----------------------------------------------------------

  write(args) {
    try {
      if (!args || typeof args !== 'object' || Array.isArray(args)) {
        throw invalidRequest('write expects an object with an "operations" array.')
      }
      const operations = args.operations
      if (!Array.isArray(operations)) throw invalidRequest('"operations" must be an array of memory operations.')
      if (operations.length === 0) throw invalidRequest('Provide at least one operation in "operations".')
      if (operations.length > LIMITS.operations) {
        throw new MemoryError('too_many_operations', `At most ${LIMITS.operations} operations are allowed in one write; received ${operations.length}. Split the work into smaller batches.`, {
          limit: LIMITS.operations,
          received: operations.length,
        })
      }
      this._prepareForRead()
      const state = this._scanState({ strictLinks: true, withArchive: true })
      const draft = cloneDraft(state)
      const changed = []
      const seenChanged = new Set()
      const addChanged = (value) => {
        if (seenChanged.has(value)) return
        seenChanged.add(value)
        changed.push(value)
      }
      this._applyOperations(draft, operations, addChanged)
      validateDraft(draft)
      this._commitDraft(draft, { action: 'write' })
      return { ok: true, changed, indexUpdated: true }
    } catch (error) {
      if (error instanceof CrashSignal) throw error
      return failureFromError(error)
    }
  }

  _applyOperations(draft, operations, addChanged) {
    for (let index = 0; index < operations.length; index++) {
      const operation = operations[index]
      const prefix = `Operation ${index + 1}`
      try {
        if (!operation || typeof operation !== 'object' || Array.isArray(operation)) {
          throw invalidRequest(`${prefix} must be an object.`, { operation: index })
        }
        const action = operation.action
        if (typeof action !== 'string' || !['create', 'replace', 'append', 'patch', 'setMeta', 'move', 'delete'].includes(action)) {
          throw invalidRequest(`${prefix} has an unknown action ${JSON.stringify(action)}. Use create, replace, append, patch, setMeta, move, or delete.`, {
            operation: index,
          })
        }
        switch (action) {
          case 'create':
            this._opCreate(draft, operation, index, prefix, addChanged)
            break
          case 'replace':
            this._opReplace(draft, operation, index, prefix, addChanged)
            break
          case 'append':
            this._opAppend(draft, operation, index, prefix, addChanged)
            break
          case 'patch':
            this._opPatch(draft, operation, index, prefix, addChanged)
            break
          case 'setMeta':
            this._opSetMeta(draft, operation, index, prefix, addChanged)
            break
          case 'move':
            this._opMove(draft, operation, index, prefix, addChanged)
            break
          case 'delete':
            this._opDelete(draft, operation, index, prefix, addChanged)
            break
        }
      } catch (error) {
        if (error instanceof MemoryError) {
          if (!error.message.startsWith(`${prefix} `) && !error.message.startsWith('Operation ')) {
            error.message = `${prefix} (${typeof operation?.action === 'string' ? operation.action : 'unknown'}): ${error.message}`
          }
          if (error.details === undefined) error.details = { operation: index }
          else if (typeof error.details === 'object' && !Array.isArray(error.details)) error.details.operation = index
        }
        throw error
      }
    }
  }

  _requiredString(operation, field, prefix) {
    if (typeof operation[field] !== 'string') {
      throw invalidRequest(`${prefix} requires "${field}" to be a string.`, { field })
    }
    return operation[field]
  }

  _optionalMeta(operation, prefix, { required = false } = {}) {
    const meta = {}
    let provided = false
    for (const field of ['name', 'description']) {
      if (operation[field] !== undefined) {
        if (typeof operation[field] !== 'string') {
          throw invalidRequest(`${prefix} requires "${field}" to be a string when provided.`, { field })
        }
        meta[field] = operation[field]
        provided = true
      }
    }
    if (required && !provided) {
      throw invalidRequest(`${prefix} (setMeta) requires at least one of "name" or "description".`, { fields: ['name', 'description'] })
    }
    return meta
  }

  _pathSegments(raw, prefix, { requireMarkdown = true } = {}) {
    try {
      return validateRelativePath(raw, { requireMarkdown })
    } catch (error) {
      if (error instanceof MemoryError) error.message = `${prefix}: ${error.message}`
      throw error
    }
  }

  _rejectProtectedTarget(segments, rawPath, verb) {
    const reserved = reservedTopKind(segments)
    if (reserved === 'index') throw readOnlyIndexError(rawPath)
    if (reserved === 'root') throw protectedRootError(rawPath, verb, ROOT_BY_LOWER.get(segments[0].toLowerCase()))
    const ancestor = reservedAncestorKind(segments)
    if (ancestor === 'index') throw readOnlyIndexError(segments[0])
    if (ancestor === 'root') throw protectedRootError(segments[0], 'used as a directory', ROOT_BY_LOWER.get(segments[0].toLowerCase()))
  }

  _opCreate(draft, operation, index, prefix, addChanged) {
    const content = this._requiredString(operation, 'content', prefix)
    const rawPath = this._requiredString(operation, 'path', prefix)
    const segments = this._pathSegments(rawPath, prefix, { requireMarkdown: true })
    this._rejectProtectedTarget(segments, rawPath, 'created')
    const rel = rawPath
    if (activeOccupied(draft, rel)) {
      throw new MemoryError('conflict', `Cannot create "${rel}": a file or directory with that name already exists.`, { path: rel })
    }
    draft.activeFiles.set(rel, content)
    ensureActiveParents(draft, rel)
    addChanged(rel)
  }

  _locateEditableFile(draft, rawPath, segments, prefix, action) {
    const rel = rawPath
    if (draft.activeFiles.has(rel)) return { root: false, path: rel }
    if (draft.activeDirs.has(rel)) {
      throw new MemoryError('invalid_path', `${prefix}: "${rel}" is a directory; "${action}" applies to files only.`, {
        reason: 'not_a_file',
        path: rel,
      })
    }
    throw new MemoryError('not_found', `${prefix}: active memory file "${rel}" was not found.`, { path: rel })
  }

  _opReplace(draft, operation, index, prefix, addChanged) {
    const content = this._requiredString(operation, 'content', prefix)
    const rawPath = this._requiredString(operation, 'path', prefix)
    const segments = this._pathSegments(rawPath, prefix, { requireMarkdown: true })
    const reserved = reservedTopKind(segments)
    if (reserved === 'index') throw readOnlyIndexError(rawPath)
    if (reserved === 'root') {
      const canonical = ROOT_BY_LOWER.get(segments[0].toLowerCase())
      const meta = this._optionalMeta(operation, prefix)
      const root = draft.roots.get(canonical)
      root.body = content
      if (meta.name !== undefined) root.name = meta.name
      if (meta.description !== undefined) root.description = meta.description
      addChanged(canonical)
      return
    }
    const ancestor = reservedAncestorKind(segments)
    if (ancestor === 'index') throw readOnlyIndexError(segments[0])
    if (ancestor === 'root') throw protectedRootError(segments[0], 'used as a directory', ROOT_BY_LOWER.get(segments[0].toLowerCase()))
    const located = this._locateEditableFile(draft, rawPath, segments, prefix, 'replace')
    draft.activeFiles.set(located.path, content)
    addChanged(located.path)
  }

  _opAppend(draft, operation, index, prefix, addChanged) {
    const text = this._requiredString(operation, 'text', prefix)
    const rawPath = this._requiredString(operation, 'path', prefix)
    const segments = this._pathSegments(rawPath, prefix, { requireMarkdown: true })
    const reserved = reservedTopKind(segments)
    if (reserved === 'index') throw readOnlyIndexError(rawPath)
    if (reserved === 'root') {
      const canonical = ROOT_BY_LOWER.get(segments[0].toLowerCase())
      const meta = this._optionalMeta(operation, prefix)
      const root = draft.roots.get(canonical)
      root.body += text
      if (meta.name !== undefined) root.name = meta.name
      if (meta.description !== undefined) root.description = meta.description
      addChanged(canonical)
      return
    }
    const ancestor = reservedAncestorKind(segments)
    if (ancestor === 'index') throw readOnlyIndexError(segments[0])
    if (ancestor === 'root') throw protectedRootError(segments[0], 'used as a directory', ROOT_BY_LOWER.get(segments[0].toLowerCase()))
    const located = this._locateEditableFile(draft, rawPath, segments, prefix, 'append')
    draft.activeFiles.set(located.path, `${draft.activeFiles.get(located.path)}${text}`)
    addChanged(located.path)
  }

  _opPatch(draft, operation, index, prefix, addChanged) {
    const oldText = this._requiredString(operation, 'oldText', prefix)
    const newText = this._requiredString(operation, 'newText', prefix)
    const rawPath = this._requiredString(operation, 'path', prefix)
    if (oldText.length === 0) throw invalidRequest(`${prefix} (patch) requires "oldText" to be a non-empty string.`, { field: 'oldText' })
    if (operation.replaceAll !== undefined && typeof operation.replaceAll !== 'boolean') {
      throw invalidRequest(`${prefix} (patch) requires "replaceAll" to be a boolean when provided.`, { field: 'replaceAll' })
    }
    const replaceAll = operation.replaceAll === true
    const segments = this._pathSegments(rawPath, prefix, { requireMarkdown: true })
    const reserved = reservedTopKind(segments)
    if (reserved === 'index') throw readOnlyIndexError(rawPath)
    if (reserved === 'root') {
      const canonical = ROOT_BY_LOWER.get(segments[0].toLowerCase())
      const meta = this._optionalMeta(operation, prefix)
      const root = draft.roots.get(canonical)
      const replaced = this._patchText(root.body, oldText, newText, replaceAll, canonical, prefix)
      root.body = replaced
      if (meta.name !== undefined) root.name = meta.name
      if (meta.description !== undefined) root.description = meta.description
      addChanged(canonical)
      return
    }
    const ancestor = reservedAncestorKind(segments)
    if (ancestor === 'index') throw readOnlyIndexError(segments[0])
    if (ancestor === 'root') throw protectedRootError(segments[0], 'used as a directory', ROOT_BY_LOWER.get(segments[0].toLowerCase()))
    const located = this._locateEditableFile(draft, rawPath, segments, prefix, 'patch')
    const current = draft.activeFiles.get(located.path)
    const replaced = this._patchText(current, oldText, newText, replaceAll, located.path, prefix)
    draft.activeFiles.set(located.path, replaced)
    addChanged(located.path)
  }

  _patchText(target, oldText, newText, replaceAll, displayPath, prefix) {
    const parts = target.split(oldText)
    const occurrences = parts.length - 1
    if (occurrences === 0) {
      throw new MemoryError('text_not_found', `${prefix}: the text to replace was not found in "${displayPath}". Read the file again and copy the exact text.`, {
        path: displayPath,
      })
    }
    if (occurrences > 1 && !replaceAll) {
      throw new MemoryError(
        'ambiguous_match',
        `${prefix}: the text to replace occurs ${occurrences} times in "${displayPath}". Provide more surrounding text or set "replaceAll": true.`,
        { path: displayPath, occurrences },
      )
    }
    if (replaceAll) return parts.join(newText)
    return `${parts[0]}${newText}${parts.slice(1).join(oldText)}`
  }

  _opSetMeta(draft, operation, index, prefix, addChanged) {
    const rawPath = this._requiredString(operation, 'path', prefix)
    const segments = this._pathSegments(rawPath, prefix, { requireMarkdown: true })
    const reserved = reservedTopKind(segments)
    if (reserved === 'index') throw readOnlyIndexError(rawPath)
    if (reserved !== 'root') {
      const ancestor = reservedAncestorKind(segments)
      if (ancestor === 'index') throw readOnlyIndexError(segments[0])
      if (ancestor === 'root') throw protectedRootError(segments[0], 'used as a directory', ROOT_BY_LOWER.get(segments[0].toLowerCase()))
      throw new MemoryError('invalid_path', `${prefix}: "setMeta" can only change the nine root files; "${rawPath}" is not a root file.`, {
        reason: 'not_root',
        path: rawPath,
      })
    }
    const canonical = ROOT_BY_LOWER.get(segments[0].toLowerCase())
    const meta = this._optionalMeta(operation, prefix, { required: true })
    const root = draft.roots.get(canonical)
    if (meta.name !== undefined) root.name = meta.name
    if (meta.description !== undefined) root.description = meta.description
    addChanged(canonical)
  }

  _opMove(draft, operation, index, prefix, addChanged) {
    const fromRaw = this._requiredString(operation, 'from', prefix)
    const toRaw = this._requiredString(operation, 'to', prefix)
    const fromSegments = this._pathSegments(fromRaw, prefix, { requireMarkdown: false })
    this._rejectProtectedTarget(fromSegments, fromRaw, 'moved')
    const toSegments = this._pathSegments(toRaw, prefix, { requireMarkdown: false })
    this._rejectProtectedTarget(toSegments, toRaw, 'moved')
    const from = fromRaw
    const to = toRaw
    const isFile = draft.activeFiles.has(from)
    const isDir = draft.activeDirs.has(from)
    if (!isFile && !isDir) {
      throw new MemoryError('not_found', `${prefix}: memory path "${from}" was not found.`, { path: from })
    }
    if (activeOccupied(draft, to)) {
      throw new MemoryError('conflict', `${prefix}: cannot move "${from}" to "${to}"; the destination already exists.`, { from, to })
    }
    if (isDir && to.startsWith(`${from}/`)) {
      throw new MemoryError('invalid_path', `${prefix}: cannot move directory "${from}" into itself ("${to}").`, {
        reason: 'move_into_descendant',
        from,
        to,
      })
    }
    if (isFile) {
      if (!to.endsWith('.md')) {
        throw invalidPathError(toRaw, 'not_markdown', 'moved child files must keep the ".md" extension.')
      }
      const content = draft.activeFiles.get(from)
      draft.activeFiles.delete(from)
      draft.activeFiles.set(to, content)
      ensureActiveParents(draft, to)
    } else {
      const files = [...draft.activeFiles].filter(([filePath]) => filePath.startsWith(`${from}/`))
      const dirs = [...draft.activeDirs].filter(dir => dir === from || dir.startsWith(`${from}/`))
      for (const [filePath] of files) draft.activeFiles.delete(filePath)
      for (const dir of dirs) draft.activeDirs.delete(dir)
      ensureActiveParents(draft, to)
      draft.activeDirs.add(to)
      for (const dir of dirs) {
        if (dir === from) continue
        draft.activeDirs.add(`${to}${dir.slice(from.length)}`)
      }
      for (const [filePath, content] of files) {
        const target = `${to}${filePath.slice(from.length)}`
        draft.activeFiles.set(target, content)
        ensureActiveParents(draft, target)
      }
    }
    addChanged(from)
    addChanged(to)
  }

  _opDelete(draft, operation, index, prefix, addChanged) {
    const rawPath = this._requiredString(operation, 'path', prefix)
    const segments = this._pathSegments(rawPath, prefix, { requireMarkdown: false })
    this._rejectProtectedTarget(segments, rawPath, 'deleted')
    const rel = rawPath
    if (draft.activeFiles.has(rel)) {
      const archiveRel = uniqueArchivePath(draft, rel, 'file')
      draft.archiveMeta.set(archiveRel.split('/')[0], rel.split('/')[0])
      const content = draft.activeFiles.get(rel)
      draft.activeFiles.delete(rel)
      draft.archiveFiles.set(archiveRel, content)
      ensureArchiveParents(draft, archiveRel)
      addChanged(rel)
      addChanged(`${ARCHIVE_PREFIX}${archiveRel}`)
      return
    }
    if (draft.activeDirs.has(rel)) {
      const archiveRel = uniqueArchivePath(draft, rel, 'directory')
      draft.archiveMeta.set(archiveRel.split('/')[0], rel.split('/')[0])
      ensureArchiveParents(draft, archiveRel)
      draft.archiveDirs.add(archiveRel)
      const files = [...draft.activeFiles].filter(([filePath]) => filePath.startsWith(`${rel}/`))
      const dirs = [...draft.activeDirs].filter(dir => dir === rel || dir.startsWith(`${rel}/`))
      for (const [filePath, content] of files) {
        draft.activeFiles.delete(filePath)
        const target = `${archiveRel}${filePath.slice(rel.length)}`
        draft.archiveFiles.set(target, content)
        ensureArchiveParents(draft, target)
      }
      for (const dir of dirs) {
        draft.activeDirs.delete(dir)
        const target = `${archiveRel}${dir.slice(rel.length)}`
        draft.archiveDirs.add(target)
        ensureArchiveParents(draft, target)
      }
      addChanged(rel)
      addChanged(`${ARCHIVE_PREFIX}${archiveRel}`)
      return
    }
    throw new MemoryError('not_found', `${prefix}: memory path "${rel}" was not found.`, { path: rel })
  }

  // ----- archive management --------------------------------------------

  listArchive() {
    try {
      this._prepareForRead()
      const items = []
      const archiveStat = lstatOrNull(this.archiveRoot)
      if (!archiveStat) return { ok: true, items }
      if (archiveStat.isSymbolicLink() || !archiveStat.isDirectory()) {
        throw new MemoryError('invalid_path', 'The archive directory is not a real directory.', { reason: 'unsafe_archive' })
      }
      const archiveMeta = loadArchiveMeta(this.archiveRoot, false)
      // Listing is leaf-oriented: every archived file is its own restorable
      // item. Parent folders inside `.archive/` are storage containers, not
      // deleted items themselves, so restoring a listed item never fails merely
      // because an active sibling keeps the original parent directory alive.
      const collect = (absoluteDir, relativeDir) => {
        let entries = []
        try {
          entries = readdirSync(absoluteDir, { withFileTypes: true })
        } catch (error) {
          if (error && error.code === 'ENOENT') return 0
          throw error
        }
        entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
        let count = 0
        for (const entry of entries) {
          if (entry.name.startsWith('.')) continue
          const absolute = path.join(absoluteDir, entry.name)
          const stat = lstatOrNull(absolute)
          if (!stat) continue
          if (entry.isSymbolicLink() || stat.isSymbolicLink()) continue
          const rel = relativeDir ? `${relativeDir}/${entry.name}` : entry.name
          if (stat.isDirectory()) {
            const children = collect(absolute, rel)
            count += children
          } else if (stat.isFile()) {
            items.push({ path: `${ARCHIVE_PREFIX}${rel}`, originalPath: deriveOriginalPathWithMeta(rel, archiveMeta), kind: 'file', size: stat.size })
            count++
          }
        }
        return count
      }
      collect(this.archiveRoot, '')
      items.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
      return { ok: true, items }
    } catch (error) {
      return failureFromError(error)
    }
  }

  restoreArchive(rawPath) {
    try {
      this._prepareForRead()
      const archiveRel = parseArchiveInput(rawPath)
      const archiveDisplay = `${ARCHIVE_PREFIX}${archiveRel}`
      const state = this._scanState({ strictLinks: true, withArchive: true })
      const draft = cloneDraft(state)
      const isDir = draft.archiveDirs.has(archiveRel)
      const isFile = draft.archiveFiles.has(archiveRel)
      if (!isDir && !isFile) {
        throw new MemoryError('not_found', `Archived item "${archiveDisplay}" was not found.`, { path: archiveDisplay })
      }
      const targetPath = deriveOriginalPathWithMeta(archiveRel, draft.archiveMeta)
      let targetSegments
      try {
        targetSegments = validateRelativePath(targetPath, { requireMarkdown: isFile })
      } catch {
        throw new MemoryError('invalid_path', `Archived item "${archiveDisplay}" cannot be restored because its original path "${targetPath}" is not a valid active memory path.`, {
          reason: 'invalid_restore_target',
          path: archiveDisplay,
        })
      }
      const reserved = reservedTopKind(targetSegments)
      if (reserved === 'index') throw readOnlyIndexError(targetPath)
      if (reserved === 'root') throw protectedRootError(targetPath, 'restored over', ROOT_BY_LOWER.get(targetSegments[0].toLowerCase()))
      const ancestor = reservedAncestorKind(targetSegments)
      if (ancestor === 'index') throw readOnlyIndexError(targetSegments[0])
      if (ancestor === 'root') throw protectedRootError(targetSegments[0], 'used as a directory', ROOT_BY_LOWER.get(targetSegments[0].toLowerCase()))
      if (activeOccupied(draft, targetPath)) {
        throw new MemoryError('conflict', `Cannot restore "${archiveDisplay}" to "${targetPath}": an active file or directory already exists there.`, {
          path: targetPath,
          archivedPath: archiveDisplay,
        })
      }
      if (isFile) {
        const content = draft.archiveFiles.get(archiveRel)
        draft.archiveFiles.delete(archiveRel)
        draft.activeFiles.set(targetPath, content)
        ensureActiveParents(draft, targetPath)
        pruneArchiveEmptyParents(draft, archiveRel)
        pruneArchiveMeta(draft, archiveRel)
      } else {
        const files = [...draft.archiveFiles].filter(([filePath]) => filePath.startsWith(`${archiveRel}/`))
        const dirs = [...draft.archiveDirs].filter(dir => dir === archiveRel || dir.startsWith(`${archiveRel}/`))
        for (const [filePath] of files) {
          const suffix = filePath.slice(archiveRel.length + 1)
          const restoredPath = `${targetPath}/${suffix}`
          try {
            validateRelativePath(restoredPath, { requireMarkdown: true })
          } catch {
            throw new MemoryError('invalid_path', `Archived item "${archiveDisplay}" contains a path that cannot be restored as an active memory file.`, {
              reason: 'invalid_restore_target',
              path: archiveDisplay,
            })
          }
        }
        for (const [filePath] of files) draft.archiveFiles.delete(filePath)
        for (const dir of dirs) draft.archiveDirs.delete(dir)
        draft.activeDirs.add(targetPath)
        ensureActiveParents(draft, targetPath)
        for (const dir of dirs) {
          const restoredDir = `${targetPath}${dir.slice(archiveRel.length)}`
          if (restoredDir !== targetPath) draft.activeDirs.add(restoredDir)
        }
        for (const [filePath, content] of files) {
          const restoredPath = `${targetPath}${filePath.slice(archiveRel.length)}`
          draft.activeFiles.set(restoredPath, content)
          ensureActiveParents(draft, restoredPath)
        }
        pruneArchiveEmptyParents(draft, archiveRel)
        pruneArchiveMeta(draft, archiveRel)
      }
      validateDraft(draft)
      this._commitDraft(draft, { action: 'restoreArchive' })
      return { ok: true, path: targetPath, archivedPath: archiveDisplay }
    } catch (error) {
      if (error instanceof CrashSignal) throw error
      return failureFromError(error)
    }
  }

  removeArchive(rawPath) {
    try {
      this._prepareForRead()
      const archiveRel = parseArchiveInput(rawPath)
      const archiveDisplay = `${ARCHIVE_PREFIX}${archiveRel}`
      const state = this._scanState({ strictLinks: true, withArchive: true })
      const draft = cloneDraft(state)
      const isDir = draft.archiveDirs.has(archiveRel)
      const isFile = draft.archiveFiles.has(archiveRel)
      if (!isDir && !isFile) {
        throw new MemoryError('not_found', `Archived item "${archiveDisplay}" was not found.`, { path: archiveDisplay })
      }
      if (isDir) {
        const dirs = [...draft.archiveDirs].filter(dir => dir === archiveRel || dir.startsWith(`${archiveRel}/`))
        for (const filePath of [...draft.archiveFiles.keys()]) {
          if (filePath.startsWith(`${archiveRel}/`)) draft.archiveFiles.delete(filePath)
        }
        for (const dir of dirs) draft.archiveDirs.delete(dir)
      } else {
        draft.archiveFiles.delete(archiveRel)
      }
      pruneArchiveEmptyParents(draft, archiveRel)
      pruneArchiveMeta(draft, archiveRel)
      draft.index = generateIndexFromRoots(draft.roots)
      this._commitDraft(draft, { action: 'removeArchive' })
      return { ok: true, path: archiveDisplay }
    } catch (error) {
      if (error instanceof CrashSignal) throw error
      return failureFromError(error)
    }
  }

  clearAll() {
    try {
      this._recoverJournal()
      const draft = {
        roots: new Map(ROOTS.map(definition => [definition.path, { name: definition.name, description: definition.description, body: '' }])),
        activeFiles: new Map(),
        activeDirs: new Set(),
        archiveFiles: new Map(),
        archiveDirs: new Set(),
        archiveMeta: new Map(),
        index: '',
      }
      validateDraft(draft)
      this._commitDraft(draft, { action: 'clearAll' })
      return { ok: true }
    } catch (error) {
      if (error instanceof CrashSignal) throw error
      return failureFromError(error)
    }
  }
}
