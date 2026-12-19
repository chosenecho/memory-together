import test from 'node:test'
import assert from 'node:assert/strict'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import path from 'node:path'
import {
  DEFAULT_DESCRIPTION,
  LIMITS,
  MemoryError,
  MemoryStore,
  ROOTS,
  isMemoryEnabled,
  memoryDataDirectory,
  memoryEvents,
  memoryFilesDirectory,
  memoryStatePath,
  setMemoryEnabled,
} from './memory-store.mjs'

// ---------------------------------------------------------------------------
// Helpers

function fresh(t, hooks = null) {
  const base = mkdtempSync(path.join(tmpdir(), 'memory-together-test-'))
  const home = path.join(base, 'dsh-home')
  const env = { DSH_HOME: home }
  t.after(() => {
    try {
      rmSync(base, { recursive: true, force: true })
    } catch {
      // Best-effort cleanup of temporary test directories.
    }
  })
  const store = new MemoryStore({ env, ...(hooks ? { hooks } : {}) })
  return { base, home, env, store }
}

function openStore(env, hooks = null) {
  return new MemoryStore({ env, ...(hooks ? { hooks } : {}) })
}

function okWrite(store, operations) {
  const result = store.write({ operations })
  assert.equal(result.ok, true, `write should succeed: ${JSON.stringify(result)}`)
  assert.equal(result.indexUpdated, true)
  assert.ok(Array.isArray(result.changed))
  return result
}

function failedWrite(store, operations, expectedCode) {
  const result = store.write({ operations })
  assert.equal(result.ok, false, 'write should fail')
  assert.equal(result.error, expectedCode, `unexpected error: ${JSON.stringify(result)}`)
  assert.equal(typeof result.message, 'string')
  assert.ok(result.message.length > 0)
  return result
}

function journalEntries(store) {
  try {
    return readdirSync(store.journalRoot)
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

function activeDiskFiles(store) {
  const files = {}
  const walk = (absoluteDir, relativeDir) => {
    for (const entry of readdirSync(absoluteDir, { withFileTypes: true })) {
      if (entry.name === '.archive' && relativeDir === '') continue
      const rel = relativeDir ? `${relativeDir}/${entry.name}` : entry.name
      const absolute = path.join(absoluteDir, entry.name)
      if (entry.isDirectory()) walk(absolute, rel)
      else if (entry.isFile()) files[rel] = readFileSync(absolute, 'utf8')
    }
  }
  walk(store.root, '')
  return files
}

function tryLink(target, link, kind) {
  try {
    symlinkSync(target, link, kind)
    return null
  } catch (error) {
    return error.code ?? String(error)
  }
}

function rootFrontMatter(raw) {
  const lines = raw.split('\n')
  assert.equal(lines[0], '---')
  const name = JSON.parse(lines[1].slice('name: '.length))
  const description = JSON.parse(lines[2].slice('description: '.length))
  assert.equal(lines[3], '---')
  assert.equal(lines[4], '')
  return { name, description, body: lines.slice(5).join('\n') }
}

const LONG = (char, count) => char.repeat(count)

// ---------------------------------------------------------------------------
// Constants, data directories and legacy isolation

test('exports fixed constants and resolves the new data directories only', (t) => {
  assert.deepEqual(
    ROOTS.map(root => root.path),
    ['material.md', 'relations.md', 'identity.md', 'history.md', 'ability.md', 'interests.md', 'values.md', 'activities.md', 'possibilities.md'],
  )
  assert.deepEqual(ROOTS.map(root => root.name), [
    'Material living conditions',
    'Social relationships',
    'Identity and social context',
    'Personal history',
    'Knowledge and abilities',
    'Interests and desires',
    'Values and beliefs',
    'Activities and works',
    'Possibilities not yet realized',
  ])
  for (const root of ROOTS) {
    assert.equal(root.description, 'No entries yet.')
    assert.equal(Object.isFrozen(root), true)
  }
  assert.equal(Object.isFrozen(ROOTS), true)
  assert.equal(DEFAULT_DESCRIPTION, 'No entries yet.')
  assert.deepEqual({ ...LIMITS }, {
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
  assert.equal(Object.isFrozen(LIMITS), true)

  const env = { DSH_HOME: path.join(tmpdir(), 'some-custom-dsh-home') }
  const data = path.join(path.resolve(env.DSH_HOME), 'memory-together')
  assert.equal(memoryDataDirectory(env), data)
  assert.equal(memoryFilesDirectory(env), path.join(data, 'memory'))
  assert.equal(memoryStatePath(env), path.join(data, 'state.json'))
  assert.equal(memoryDataDirectory({}), path.join(homedir(), '.dsh', 'memory-together'))
  assert.equal(memoryDataDirectory({ DSH_HOME: '   ' }), path.join(homedir(), '.dsh', 'memory-together'))

  const { env: tempEnv, store } = fresh(t)
  assert.equal(store.dataDir, memoryDataDirectory(tempEnv))
  assert.equal(store.root, memoryFilesDirectory(tempEnv))
  assert.equal(store.archiveRoot, path.join(store.root, '.archive'))
  assert.equal(store.journalRoot, path.join(store.dataDir, '.journal'))
  assert.equal(store.dataDir.includes('explore-together'), false)
})

test('existing explore-together data is never read or modified and the store ignores it', (t) => {
  const { home, env, store } = fresh(t)
  const legacy = path.join(home, 'explore-together')
  mkdirSync(path.join(legacy, 'nested'), { recursive: true })
  const sentinel = path.join(legacy, 'nested', 'sentinel.txt')
  writeFileSync(sentinel, 'legacy-data-must-stay', 'utf8')
  const before = readdirSync(legacy, { recursive: true }).sort()

  store.ensure()
  okWrite(store, [{ action: 'create', path: 'notes/a.md', content: 'hello' }])
  assert.equal(store.recall().content.includes('legacy-data-must-stay'), false)
  assert.equal(store.recall({ query: 'legacy' }).results.length, 0)
  assert.equal(store.clearAll().ok, true)

  assert.equal(readFileSync(sentinel, 'utf8'), 'legacy-data-must-stay')
  assert.deepEqual(readdirSync(legacy, { recursive: true }).sort(), before)
  assert.ok(existsSync(path.join(home, 'memory-together', 'memory', 'MEMORY.md')))
  assert.equal(memoryDataDirectory(env), path.join(path.resolve(home), 'memory-together'))
})

test('a store without an explicit env captures process.env.DSH_HOME and defaults are restored', (t) => {
  const { home, store } = fresh(t)
  const previous = process.env.DSH_HOME
  try {
    process.env.DSH_HOME = home
    const defaultStore = new MemoryStore()
    assert.equal(defaultStore.dataDir, store.dataDir)
    defaultStore.ensure()
    okWrite(defaultStore, [{ action: 'create', path: 'via-default-env.md', content: 'yes' }])
    assert.equal(defaultStore.recall({ path: 'via-default-env.md' }).content, 'yes')
    assert.equal(isMemoryEnabled(), true)
    assert.equal(setMemoryEnabled(false), false)
    assert.equal(isMemoryEnabled(), false)
    assert.equal(defaultStore.recall({ path: 'via-default-env.md' }).content, 'yes')
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  }
})

// ---------------------------------------------------------------------------
// Empty initialisation, root format and generated index

test('ensure creates nine root templates, archive/journal directories and a description-only index', (t) => {
  const { env, store } = fresh(t)
  assert.equal(isMemoryEnabled(env), true)
  assert.equal(existsSync(memoryStatePath(env)), false)

  const summary = store.ensure()
  assert.deepEqual(summary.roots, ROOTS.map(root => ({ path: root.path, name: root.name, description: root.description })))
  assert.equal(summary.totalChars, 0)
  assert.deepEqual(summary.limits, LIMITS)
  assert.notEqual(summary.limits, LIMITS)
  assert.equal(summary.index, store.readIndex())

  const indexLines = summary.index.split('\n').filter(Boolean)
  assert.equal(indexLines.length, 9)
  for (const root of ROOTS) {
    const line = indexLines.find(entry => entry.includes(`(${root.path})`))
    assert.ok(line, `index line for ${root.path}`)
    assert.ok(line.includes(root.name))
    assert.ok(line.includes(root.description))
  }
  assert.equal([...summary.index].length <= LIMITS.index, true)
  assert.equal([...summary.index].length, 530)

  const memoryDir = path.join(store.dataDir, 'memory')
  assert.deepEqual(
    readdirSync(memoryDir).sort(),
    ['MEMORY.md', '.archive', ...ROOTS.map(root => root.path)].sort(),
  )
  assert.equal(lstatSync(store.archiveRoot).isDirectory(), true)
  assert.equal(lstatSync(store.journalRoot).isDirectory(), true)
  for (const root of ROOTS) {
    const raw = readFileSync(path.join(memoryDir, root.path), 'utf8')
    assert.equal(raw, `---\nname: ${JSON.stringify(root.name)}\ndescription: ${JSON.stringify(root.description)}\n---\n\n`)
    const parsed = rootFrontMatter(raw)
    assert.deepEqual(parsed, { name: root.name, description: root.description, body: '' })
  }
  assert.equal(readFileSync(path.join(memoryDir, 'MEMORY.md'), 'utf8'), summary.index)
  assert.deepEqual(readdirSync(store.archiveRoot), [])
  assert.deepEqual(readdirSync(store.journalRoot), [])
})

test('ensure is idempotent and only recreates missing templates or a missing index', (t) => {
  const { env, store } = fresh(t)
  store.ensure()
  okWrite(store, [
    { action: 'replace', path: 'interests.md', content: 'My body', description: 'Custom description' },
    { action: 'setMeta', path: 'values.md', name: 'Core values' },
    { action: 'create', path: 'notes/a.md', content: 'child' },
  ])
  const before = store.summary()
  const again = store.ensure()
  assert.deepEqual(again, before)
  assert.equal(store.recall({ path: 'interests.md' }).content, 'My body')
  assert.equal(store.recall({ path: 'interests.md' }).description, 'Custom description')
  assert.equal(store.recall({ path: 'values.md' }).name, 'Core values')
  assert.equal(store.recall({ path: 'notes/a.md' }).content, 'child')

  // Missing index is rebuilt from current metadata without touching content.
  rmSync(path.join(store.root, 'MEMORY.md'))
  const rebuilt = store.readIndex()
  assert.equal(rebuilt, before.index)
  assert.equal(readFileSync(path.join(store.root, 'MEMORY.md'), 'utf8'), before.index)

  rmSync(path.join(store.root, 'MEMORY.md'))
  const ensured = store.ensure()
  assert.equal(ensured.index, before.index)

  // Missing root files are recreated as empty templates; existing ones are preserved.
  rmSync(path.join(store.root, 'ability.md'))
  store.ensure()
  const recreated = store.recall({ path: 'ability.md' })
  assert.equal(recreated.ok, true)
  assert.equal(recreated.content, '')
  assert.equal(recreated.name, 'Knowledge and abilities')
  assert.equal(store.recall({ path: 'interests.md' }).content, 'My body')
  assert.equal(store.recall({ path: 'notes/a.md' }).content, 'child')
  assert.equal(isMemoryEnabled(env), true)
})

test('the generated index changes with root metadata, excludes bodies and child files, and round-trips JSON front matter', (t) => {
  const { store } = fresh(t)
  store.ensure()
  const trickyName = 'A "quoted" \\ title\n第二行'
  const trickyDescription = 'Line "one" with a backslash \\ and newline\nLine two'
  okWrite(store, [
    { action: 'replace', path: 'interests.md', content: 'BODY-ONLY-SECRET piano', name: trickyName, description: trickyDescription },
    { action: 'create', path: 'notes/secret-child.md', content: 'CHILD-ONLY-SECRET guitar' },
    { action: 'setMeta', path: 'relations.md', name: 'People around me', description: 'Family and close friends' },
  ])
  const index = store.readIndex()
  assert.equal(store.summary().index, index)
  assert.ok(index.includes('(interests.md)'))
  assert.ok(index.includes('(relations.md)'))
  assert.ok(index.includes('People around me'))
  assert.ok(index.includes('Family and close friends'))
  assert.equal(index.includes('BODY-ONLY-SECRET'), false)
  assert.equal(index.includes('CHILD-ONLY-SECRET'), false)
  assert.equal(index.includes('secret-child.md'), false)

  const root = store.recall({ path: 'interests.md' })
  assert.equal(root.ok, true)
  assert.equal(root.content, 'BODY-ONLY-SECRET piano')
  assert.equal(root.name, trickyName)
  assert.equal(root.description, trickyDescription)
  const raw = readFileSync(path.join(store.root, 'interests.md'), 'utf8')
  assert.equal(raw, `---\nname: ${JSON.stringify(trickyName)}\ndescription: ${JSON.stringify(trickyDescription)}\n---\n\nBODY-ONLY-SECRET piano`)
  assert.deepEqual(rootFrontMatter(raw), { name: trickyName, description: trickyDescription, body: 'BODY-ONLY-SECRET piano' })

  // Delete and rebuild the index from changed metadata.
  okWrite(store, [{ action: 'setMeta', path: 'relations.md', description: 'Updated description' }])
  rmSync(path.join(store.root, 'MEMORY.md'))
  const rebuilt = store.recall()
  assert.equal(rebuilt.ok, true)
  assert.equal(rebuilt.path, 'MEMORY.md')
  assert.equal(rebuilt.content.includes('Updated description'), true)
  assert.equal(rebuilt.content.includes('Family and close friends'), false)
  assert.equal(rebuilt.content, store.readIndex())
})

// ---------------------------------------------------------------------------
// Active reads

test('readActive returns root bodies with metadata, child content in full, and content-based versions', (t) => {
  const { store } = fresh(t)
  store.ensure()
  okWrite(store, [
    { action: 'replace', path: 'history.md', content: '# Timeline\nBorn in a small town.', name: 'History', description: 'Important experiences' },
    { action: 'create', path: 'notes/first.md', content: 'Child content\nsecond line' },
  ])
  const root = store.readActive('history.md')
  assert.equal(root.ok, true)
  assert.equal(root.path, 'history.md')
  assert.equal(root.content, '# Timeline\nBorn in a small town.')
  assert.equal(root.name, 'History')
  assert.equal(root.description, 'Important experiences')
  assert.match(root.version, /^[0-9a-f]{64}$/)
  assert.equal(store.readActive('history.md').version, root.version)
  assert.equal('name' in store.readActive('notes/first.md'), false)
  assert.equal('description' in store.readActive('notes/first.md'), false)

  const child = store.readActive('notes/first.md')
  assert.deepEqual(child, { ok: true, path: 'notes/first.md', content: 'Child content\nsecond line', version: child.version })
  assert.equal(
    store.summary().totalChars,
    [...'# Timeline\nBorn in a small town.'].length + [...'Child content\nsecond line'].length,
  )
  okWrite(store, [{ action: 'append', path: 'notes/first.md', text: '\nthird line' }])
  const changed = store.readActive('notes/first.md')
  assert.equal(changed.content, 'Child content\nsecond line\nthird line')
  assert.notEqual(changed.version, child.version)
  assert.equal(store.readActive('history.md').version, root.version)

  // Root file on disk carries front matter; readActive hides it.
  const raw = readFileSync(path.join(store.root, 'history.md'), 'utf8')
  assert.ok(raw.startsWith('---\nname: "History"\ndescription: "Important experiences"\n---\n\n# Timeline\n'))
  assert.equal(raw.includes('Born in a small town.'), true)

  // Empty roots and empty children read as empty strings.
  const emptyRoot = store.readActive('values.md')
  assert.equal(emptyRoot.ok, true)
  assert.equal(emptyRoot.content, '')
  okWrite(store, [{ action: 'create', path: 'empty.md', content: '' }])
  const emptyChild = store.readActive('empty.md')
  assert.equal(emptyChild.ok, true)
  assert.equal(emptyChild.content, '')
})

test('readActive rejects missing, archived, protected, hidden, escaping and malformed paths', (t) => {
  const { base, store } = fresh(t)
  store.ensure()
  okWrite(store, [{ action: 'create', path: 'notes/a.md', content: 'a' }])
  const outsideBefore = readdirSync(base).sort()

  const expectError = (input, code, reason) => {
    const result = store.readActive(input)
    assert.equal(result.ok, false, `expected failure for ${JSON.stringify(input)}`)
    assert.equal(result.error, code, `${JSON.stringify(input)} -> ${JSON.stringify(result)}`)
    if (reason !== undefined) assert.equal(result.details?.reason, reason)
  }
  expectError('missing.md', 'not_found')
  expectError('notes/missing.md', 'not_found')
  expectError('notes', 'invalid_path', 'not_markdown')
  expectError('notes/', 'invalid_path', 'empty_segment')
  expectError('MEMORY.md', 'invalid_path', 'read_only_index')
  expectError('memory.md', 'invalid_path', 'read_only_index')
  expectError('.archive/notes/a.md', 'archived')
  expectError('.archive', 'archived')
  expectError('.archive/../material.md', 'invalid_path')
  expectError('.archive/.hidden.md', 'invalid_path')
  expectError('.archive/', 'invalid_path')
  expectError('.hidden.md', 'invalid_path', 'hidden_segment')
  expectError('notes/.secret.md', 'invalid_path', 'hidden_segment')
  expectError('../escape.md', 'invalid_path', 'parent_segment')
  expectError('notes/../../escape.md', 'invalid_path', 'parent_segment')
  expectError('/etc/escape.md', 'invalid_path', 'absolute')
  expectError('C:/escape.md', 'invalid_path', 'absolute')
  expectError('C:\\escape.md', 'invalid_path', 'backslash')
  expectError('notes\\a.md', 'invalid_path', 'backslash')
  expectError('notes//a.md', 'invalid_path', 'empty_segment')
  expectError('notes/./a.md', 'invalid_path', 'dot_segment')
  expectError('notes/a.txt', 'invalid_path', 'not_markdown')
  expectError('notes/a.MD', 'invalid_path', 'not_markdown')
  expectError('notes/a\u0000.md', 'invalid_path', 'control_character')
  expectError('notes/a\nb.md', 'invalid_path', 'control_character')
  expectError('notes/a:b.md', 'invalid_path', 'invalid_character')
  expectError('notes/a.md ', 'invalid_path', 'invalid_segment')
  expectError('CON.md', 'invalid_path', 'reserved_name')
  expectError('notes/aux.md', 'invalid_path', 'reserved_name')
  expectError('', 'invalid_path', 'empty')
  expectError(null, 'invalid_path', 'not_string')
  expectError(42, 'invalid_path', 'not_string')
  expectError('notes/escape\u0007.md', 'invalid_path', 'control_character')
  expectError(`${'a'.repeat(318)}.md`, 'invalid_path', 'too_long')
  expectError(`${'a'.repeat(319)}.md`, 'invalid_path', 'too_long')
  expectError('notes/../material.md', 'invalid_path', 'parent_segment')
  expectError('material.md/child.md', 'invalid_path', 'protected_root')

  // A path at exactly the 320-code-point limit with filesystem-valid segments is structurally valid; the file simply does not exist.
  const exact = store.readActive(`${'a'.repeat(150)}/${'b'.repeat(166)}.md`)
  assert.equal(exact.ok, false)
  assert.notEqual(exact.error, 'invalid_path')
  assert.equal(exact.error, 'not_found')
  // A single filename longer than 255 UTF-8 bytes is rejected consistently on every platform.
  expectError(`${'a'.repeat(253)}.md`, 'invalid_path', 'segment_too_long')

  // Archived content is reported as archived, never as active.
  okWrite(store, [{ action: 'delete', path: 'notes/a.md' }])
  expectError('notes/a.md', 'not_found')
  expectError('.archive/notes/a.md', 'archived')
  // Nothing escaped the data directory.
  assert.deepEqual(readdirSync(base).sort(), outsideBefore)
})

// ---------------------------------------------------------------------------
// recall: index, path pagination, cursors

test('recall with no arguments returns the current MEMORY.md index', (t) => {
  const { store } = fresh(t)
  store.ensure()
  const result = store.recall()
  assert.equal(result.ok, true)
  assert.equal(result.path, 'MEMORY.md')
  assert.equal(result.content, store.readIndex())
  assert.deepEqual(store.recall({}), result)
  assert.deepEqual(store.recall(undefined), result)
  okWrite(store, [{ action: 'setMeta', path: 'interests.md', description: 'Fresh index text' }])
  assert.equal(store.recall().content.includes('Fresh index text'), true)
})

test('recall by path paginates by Unicode code points and continues only with a matching fresh cursor', (t) => {
  const { store } = fresh(t)
  store.ensure()
  const full = `${'😀'.repeat(LIMITS.readPage + 5)}${'中'.repeat(10)}`
  okWrite(store, [{ action: 'create', path: 'big.md', content: full }])

  const first = store.recall({ path: 'big.md' })
  assert.equal(first.ok, true)
  assert.equal(first.path, 'big.md')
  assert.equal([...first.content].length, LIMITS.readPage)
  assert.equal(first.content, '😀'.repeat(LIMITS.readPage))
  assert.ok(first.nextCursor)
  assert.equal('name' in first, false)

  const second = store.recall({ path: 'big.md', cursor: first.nextCursor })
  assert.equal(second.ok, true)
  assert.equal(second.content, `${'😀'.repeat(5)}${'中'.repeat(10)}`)
  assert.equal([...second.content].length, 15)
  assert.equal('nextCursor' in second, false)
  assert.equal(first.content + second.content, full)
  assert.equal(first.version, second.version)
  assert.equal(store.readActive('big.md').content, full)

  // Roots paginate their body while carrying name and description on every page.
  const rootBody = `${'汉'.repeat(LIMITS.readPage)}尾`
  okWrite(store, [{ action: 'replace', path: 'activities.md', content: rootBody, name: 'Works', description: 'Long activity notes' }])
  const rootFirst = store.recall({ path: 'activities.md' })
  assert.equal(rootFirst.name, 'Works')
  assert.equal(rootFirst.description, 'Long activity notes')
  assert.equal(rootFirst.content, '汉'.repeat(LIMITS.readPage))
  assert.ok(rootFirst.nextCursor)
  const rootSecond = store.recall({ path: 'activities.md', cursor: rootFirst.nextCursor })
  assert.equal(rootSecond.content, '尾')
  assert.equal(rootSecond.name, 'Works')
  assert.equal(rootSecond.description, 'Long activity notes')
  assert.equal(rootFirst.content + rootSecond.content, rootBody)

  // Empty files return an empty page and no cursor.
  const empty = store.recall({ path: 'values.md' })
  assert.equal(empty.ok, true)
  assert.equal(empty.content, '')
  assert.equal('nextCursor' in empty, false)

  // Cursor misuse and staleness.
  const expectCursorError = (args) => {
    const result = store.recall(args)
    assert.equal(result.ok, false)
    assert.equal(result.error, 'invalid_cursor', JSON.stringify(result))
  }
  expectCursorError({ path: 'big.md', cursor: 'not-a-cursor' })
  expectCursorError({ path: 'big.md', cursor: Buffer.from('{"v":1}').toString('base64url') })
  expectCursorError({ path: 'activities.md', cursor: first.nextCursor })
  expectCursorError({ path: 'big.md', cursor: 123 })
  expectCursorError({ cursor: first.nextCursor })
  expectCursorError({ path: 'big.md', cursor: `${first.nextCursor}x` })

  okWrite(store, [{ action: 'append', path: 'big.md', text: 'changed' }])
  expectCursorError({ path: 'big.md', cursor: first.nextCursor })

  // Argument validation.
  const expectRequestError = (args) => {
    const result = store.recall(args)
    assert.equal(result.ok, false)
    assert.equal(result.error, 'invalid_request', JSON.stringify(result))
  }
  expectRequestError({ path: 'big.md', query: 'piano' })
  expectRequestError({ path: 42 })
  expectRequestError({ query: 42 })
  expectRequestError({ query: '   ' })
  expectRequestError([])
  expectRequestError('piano')
  const longQuery = store.recall({ query: 'a'.repeat(201) })
  assert.equal(longQuery.ok, false)
  assert.equal(longQuery.error, 'query_too_long')

  const pathError = store.recall({ path: 'missing.md' })
  assert.equal(pathError.ok, false)
  assert.equal(pathError.error, 'not_found')
  assert.equal(store.recall({ path: 'MEMORY.md' }).error, 'invalid_path')
  assert.equal(store.recall({ path: '.archive/big.md' }).error, 'archived')
})

// ---------------------------------------------------------------------------
// recall: local lexical search

test('recall search matches whole English words and Chinese characters/bigrams across names, descriptions and bodies', (t) => {
  const { store } = fresh(t)
  store.ensure()
  okWrite(store, [
    { action: 'create', path: 'notes/piano.md', content: 'The piano teacher 钢琴老师 teaches jazz piano.' },
    { action: 'create', path: 'notes/guitar.md', content: 'Acoustic guitar and pianoforte history.' },
    { action: 'create', path: 'notes/bilingual.md', content: 'Python开发 脚本 scripts. 钢琴课。' },
    { action: 'create', path: 'notes/case.md', content: 'ＰＩＡＮＯ ＪＡＺＺ fullwidth uppercase.' },
    { action: 'create', path: '笔记/中文.md', content: '我喜欢弹钢琴和阅读科幻小说。钢琴让我放松。' },
    { action: 'setMeta', path: 'relations.md', name: 'Kinship and bonds', description: 'Close relationships and kinship' },
    { action: 'replace', path: 'relations.md', content: 'Family and friends support me. 家人很重要。', name: 'Kinship and bonds', description: 'Close relationships and kinship' },
    { action: 'replace', path: 'interests.md', content: 'Keeping a piano practice journal and 钢琴笔记.', name: 'Interests and desires', description: 'Things I like' },
  ])
  const paths = result => result.results.map(item => item.path).sort()

  const chinese = store.recall({ query: '钢琴' })
  assert.equal(chinese.ok, true)
  assert.equal(chinese.query, '钢琴')
  assert.deepEqual(paths(chinese), ['interests.md', 'notes/bilingual.md', 'notes/piano.md', '笔记/中文.md'].sort())
  for (const result of chinese.results) {
    assert.equal(typeof result.snippet, 'string')
    assert.ok(result.snippet.length > 0)
    assert.ok(result.snippet.includes('钢琴'), `snippet should contain the matched term: ${result.snippet}`)
    assert.equal('score' in result || '_version' in result, false)
  }
  const rootResult = chinese.results.find(item => item.path === 'interests.md')
  assert.equal(rootResult.name, 'Interests and desires')
  assert.equal(rootResult.description, 'Things I like')
  const childResult = chinese.results.find(item => item.path === 'notes/piano.md')
  assert.equal('name' in childResult, false)
  assert.equal('description' in childResult, false)

  // Whole English words: "piano" does not match "pianoforte"; case and full-width forms normalise.
  assert.deepEqual(paths(store.recall({ query: 'piano' })), ['interests.md', 'notes/case.md', 'notes/piano.md'].sort())
  assert.deepEqual(paths(store.recall({ query: 'PIANO' })), ['interests.md', 'notes/case.md', 'notes/piano.md'].sort())
  assert.deepEqual(paths(store.recall({ query: 'pianoforte' })), ['notes/guitar.md'])
  assert.deepEqual(store.recall({ query: 'pian' }).results, [])
  assert.deepEqual(paths(store.recall({ query: 'jazz' })), ['notes/case.md', 'notes/piano.md'].sort())
  assert.deepEqual(store.recall({ query: 'jaz' }).results, [])

  // Chinese single characters and mixed-script terms.
  assert.deepEqual(paths(store.recall({ query: '琴' })), ['interests.md', 'notes/bilingual.md', 'notes/piano.md', '笔记/中文.md'].sort())
  assert.deepEqual(paths(store.recall({ query: '我' })), ['笔记/中文.md'])
  assert.deepEqual(paths(store.recall({ query: 'Python开发' })), ['notes/bilingual.md'])
  assert.deepEqual(paths(store.recall({ query: 'python' })), ['notes/bilingual.md'])
  assert.deepEqual(paths(store.recall({ query: '家人' })), ['relations.md'])

  // Root name and description are searchable; snippets can come from them.
  const kinship = store.recall({ query: 'kinship' })
  assert.deepEqual(paths(kinship), ['relations.md'])
  assert.equal(kinship.results[0].name, 'Kinship and bonds')
  assert.equal(kinship.results[0].description, 'Close relationships and kinship')
  assert.ok(kinship.results[0].snippet.toLowerCase().includes('kinship'))

  // Path components are not document text.
  assert.deepEqual(store.recall({ query: 'guitar' }).results.length, 1)
  assert.deepEqual(store.recall({ query: 'md' }).results, [])
  assert.deepEqual(store.recall({ query: 'not-there-anywhere' }).results, [])
  assert.deepEqual(store.recall({ query: '!!!' }).results, [])

  // 200 code points accepted, 201 rejected with a recognisable capacity error.
  assert.equal(store.recall({ query: 'a'.repeat(200) }).ok, true)
  const tooLong = store.recall({ query: '中'.repeat(201) })
  assert.equal(tooLong.ok, false)
  assert.equal(tooLong.error, 'query_too_long')
  assert.equal(tooLong.details.length, 201)
  assert.equal(tooLong.details.limit, 200)
})

test('recall search paginates results with nextCursor and binds cursors to query and result set', (t) => {
  const { store } = fresh(t)
  store.ensure()
  const operations = []
  for (let index = 0; index < 25; index++) {
    operations.push({ action: 'create', path: `bulk/item-${String(index).padStart(2, '0')}.md`, content: `sharedtoken entry number ${index}` })
  }
  okWrite(store, operations)

  const first = store.recall({ query: 'sharedtoken' })
  assert.equal(first.ok, true)
  assert.equal(first.results.length, LIMITS.searchPageSize)
  assert.ok(first.nextCursor)
  const second = store.recall({ query: 'sharedtoken', cursor: first.nextCursor })
  assert.equal(second.ok, true)
  assert.equal(second.results.length, 5)
  assert.equal('nextCursor' in second, false)
  const allPaths = [...first.results, ...second.results].map(item => item.path)
  assert.equal(new Set(allPaths).size, 25)
  assert.equal(allPaths.length, 25)

  // Cursor binding errors.
  const invalid = (args) => {
    const result = store.recall(args)
    assert.equal(result.ok, false)
    assert.equal(result.error, 'invalid_cursor', JSON.stringify(result))
  }
  invalid({ query: 'different', cursor: first.nextCursor })
  invalid({ query: 'sharedtoken', cursor: 'garbage' })
  invalid({ path: 'bulk/item-00.md', cursor: first.nextCursor })
  invalid({ query: 'sharedtoken', cursor: 17 })

  // Changing one matching document invalidates the old search cursor.
  okWrite(store, [{ action: 'replace', path: 'bulk/item-00.md', content: 'sharedtoken completely rewritten' }])
  invalid({ query: 'sharedtoken', cursor: first.nextCursor })
  const restarted = store.recall({ query: 'sharedtoken' })
  assert.equal(restarted.ok, true)
  assert.equal(restarted.results.length, 20)
  assert.ok(restarted.nextCursor)

  // An unrelated change outside the matching set keeps the cursor valid.
  okWrite(store, [{ action: 'create', path: 'unrelated.md', content: 'nothing relevant here' }])
  const continued = store.recall({ query: 'sharedtoken', cursor: restarted.nextCursor })
  assert.equal(continued.ok, true)
  assert.equal(continued.results.length, 5)
  assert.equal(new Set(continued.results.map(item => item.path)).size, 5)
})

// ---------------------------------------------------------------------------
// write: every action, sequential batches and validation

test('write supports create, replace, append, patch and setMeta, including root metadata updates', (t) => {
  const { store } = fresh(t)
  store.ensure()

  assert.equal(store.write().error, 'invalid_request')
  assert.equal(store.write({}).error, 'invalid_request')
  assert.equal(store.write({ operations: 'nope' }).error, 'invalid_request')
  assert.equal(store.write({ operations: [] }).error, 'invalid_request')
  assert.equal(store.write({ operations: [null] }).error, 'invalid_request')
  assert.equal(store.write({ operations: [42] }).error, 'invalid_request')
  assert.equal(store.write({ operations: [{ action: 'unknown', path: 'x.md' }] }).error, 'invalid_request')
  failedWrite(store, [{ action: 'create', path: 'x.md' }], 'invalid_request')
  failedWrite(store, [{ action: 'create', path: 42, content: '' }], 'invalid_request')
  failedWrite(store, [{ action: 'append', path: 'x.md', text: 42 }], 'invalid_request')
  failedWrite(store, [{ action: 'patch', path: 'values.md' }], 'invalid_request')
  assert.deepEqual(store.recall().content, store.ensure().index)

  // create
  let result = okWrite(store, [{ action: 'create', path: 'journal/day.md', content: 'first entry' }])
  assert.deepEqual(result.changed, ['journal/day.md'])
  assert.equal(result.indexUpdated, true)
  assert.equal(store.readActive('journal/day.md').content, 'first entry')
  failedWrite(store, [{ action: 'create', path: 'journal/day.md', content: 'again' }], 'conflict')
  failedWrite(store, [{ action: 'create', path: 'journal/day.md/child.md', content: 'under a file' }], 'conflict')

  // protected targets for create
  let failure = failedWrite(store, [{ action: 'create', path: 'interests.md', content: 'x' }], 'invalid_path')
  assert.equal(failure.details.reason, 'protected_root')
  failure = failedWrite(store, [{ action: 'create', path: 'MEMORY.md', content: 'x' }], 'invalid_path')
  assert.equal(failure.details.reason, 'read_only_index')
  failure = failedWrite(store, [{ action: 'create', path: '.archive/x.md', content: 'x' }], 'invalid_path')
  assert.equal(failure.details.reason, 'hidden_segment')
  failure = failedWrite(store, [{ action: 'create', path: '.journal/x.md', content: 'x' }], 'invalid_path')
  assert.equal(failure.details.reason, 'hidden_segment')
  failedWrite(store, [{ action: 'create', path: '../outside.md', content: 'x' }], 'invalid_path')
  assert.equal(existsSync(path.join(store.dataDir, 'outside.md')), false)
  failedWrite(store, [{ action: 'create', path: 'notes/../../outside.md', content: 'x' }], 'invalid_path')
  failedWrite(store, [{ action: 'create', path: '/tmp/outside.md', content: 'x' }], 'invalid_path')
  failedWrite(store, [{ action: 'create', path: 'notes\\outside.md', content: 'x' }], 'invalid_path')
  failedWrite(store, [{ action: 'create', path: 'notes/not-markdown.txt', content: 'x' }], 'invalid_path')

  // replace child
  okWrite(store, [{ action: 'replace', path: 'journal/day.md', content: 'replaced entry' }])
  assert.equal(store.readActive('journal/day.md').content, 'replaced entry')
  failedWrite(store, [{ action: 'replace', path: 'journal/missing.md', content: 'x' }], 'not_found')
  const replaceDir = failedWrite(store, [{ action: 'replace', path: 'journal', content: 'x' }], 'invalid_path')
  assert.equal(replaceDir.details.reason, 'not_markdown')
  failedWrite(store, [{ action: 'replace', path: 'MEMORY.md', content: 'x' }], 'invalid_path')
  failedWrite(store, [{ action: 'replace', path: '.archive/x.md', content: 'x' }], 'invalid_path')

  // replace root: body is content, omitted metadata is preserved
  okWrite(store, [{ action: 'replace', path: 'interests.md', content: 'Interests body', name: 'My interests', description: 'First description' }])
  let root = store.readActive('interests.md')
  assert.equal(root.content, 'Interests body')
  assert.equal(root.name, 'My interests')
  assert.equal(root.description, 'First description')
  okWrite(store, [{ action: 'replace', path: 'interests.md', content: 'Second body' }])
  root = store.readActive('interests.md')
  assert.equal(root.content, 'Second body')
  assert.equal(root.name, 'My interests')
  assert.equal(root.description, 'First description')
  okWrite(store, [{ action: 'replace', path: 'interests.md', content: 'Third body', description: 'Only description changed' }])
  root = store.readActive('interests.md')
  assert.equal(root.name, 'My interests')
  assert.equal(root.description, 'Only description changed')

  // append child and root
  okWrite(store, [{ action: 'append', path: 'journal/day.md', text: ' plus more' }])
  assert.equal(store.readActive('journal/day.md').content, 'replaced entry plus more')
  okWrite(store, [{ action: 'append', path: 'interests.md', text: '\nappended line', name: 'Renamed interests', description: 'Appended description' }])
  root = store.readActive('interests.md')
  assert.equal(root.content, 'Third body\nappended line')
  assert.equal(root.name, 'Renamed interests')
  assert.equal(root.description, 'Appended description')
  failedWrite(store, [{ action: 'append', path: 'journal/missing.md', text: 'x' }], 'not_found')
  failedWrite(store, [{ action: 'append', path: 'MEMORY.md', text: 'x' }], 'invalid_path')
  failedWrite(store, [{ action: 'append', path: '.archive/x.md', text: 'x' }], 'invalid_path')

  // patch child: literal replacement, ambiguity, replaceAll, not found
  okWrite(store, [{ action: 'create', path: 'patch.md', content: 'alpha beta alpha' }])
  let ambiguous = failedWrite(store, [{ action: 'patch', path: 'patch.md', oldText: 'alpha', newText: 'A' }], 'ambiguous_match')
  assert.equal(ambiguous.details.occurrences, 2)
  assert.equal(store.readActive('patch.md').content, 'alpha beta alpha')
  okWrite(store, [{ action: 'patch', path: 'patch.md', oldText: 'alpha', newText: 'A', replaceAll: true }])
  assert.equal(store.readActive('patch.md').content, 'A beta A')
  okWrite(store, [{ action: 'patch', path: 'patch.md', oldText: 'beta', newText: 'B' }])
  assert.equal(store.readActive('patch.md').content, 'A B A')
  let missingText = failedWrite(store, [{ action: 'patch', path: 'patch.md', oldText: 'gamma', newText: 'G' }], 'text_not_found')
  assert.equal(missingText.details.path, 'patch.md')
  assert.equal(store.readActive('patch.md').content, 'A B A')
  failedWrite(store, [{ action: 'patch', path: 'patch.md', oldText: '', newText: 'x' }], 'invalid_request')
  failedWrite(store, [{ action: 'patch', path: 'patch.md', oldText: 'A', newText: 'x', replaceAll: 'yes' }], 'invalid_request')
  failedWrite(store, [{ action: 'patch', path: 'missing.md', oldText: 'a', newText: 'b' }], 'not_found')

  // patch root body and metadata together
  okWrite(store, [{ action: 'patch', path: 'interests.md', oldText: 'Third body', newText: 'Patched body', description: 'Patched description' }])
  root = store.readActive('interests.md')
  assert.equal(root.content, 'Patched body\nappended line')
  assert.equal(root.name, 'Renamed interests')
  assert.equal(root.description, 'Patched description')
  okWrite(store, [{ action: 'patch', path: 'interests.md', oldText: 'line', newText: 'LINE', replaceAll: true, name: 'Patched name' }])
  root = store.readActive('interests.md')
  assert.equal(root.content, 'Patched body\nappended LINE')
  assert.equal(root.name, 'Patched name')
  assert.equal(root.description, 'Patched description')
  failedWrite(store, [{ action: 'patch', path: 'MEMORY.md', oldText: 'a', newText: 'b' }], 'invalid_path')
  failedWrite(store, [{ action: 'patch', path: '.archive/x.md', oldText: 'a', newText: 'b' }], 'invalid_path')

  // setMeta only touches root metadata
  okWrite(store, [{ action: 'setMeta', path: 'values.md', name: 'Core values' }])
  assert.equal(store.readActive('values.md').name, 'Core values')
  assert.equal(store.readActive('values.md').description, DEFAULT_DESCRIPTION)
  assert.equal(store.readActive('values.md').content, '')
  okWrite(store, [{ action: 'setMeta', path: 'values.md', description: 'What matters most' }])
  assert.equal(store.readActive('values.md').name, 'Core values')
  assert.equal(store.readActive('values.md').description, 'What matters most')
  okWrite(store, [{ action: 'setMeta', path: 'values.md', name: 'Values I hold', description: 'Principles' }])
  assert.equal(store.readActive('values.md').name, 'Values I hold')
  assert.equal(store.readActive('values.md').description, 'Principles')
  failedWrite(store, [{ action: 'setMeta', path: 'values.md' }], 'invalid_request')
  failedWrite(store, [{ action: 'setMeta', path: 'values.md', name: 5 }], 'invalid_request')
  failedWrite(store, [{ action: 'setMeta', path: 'values.md', description: null }], 'invalid_request')
  failedWrite(store, [{ action: 'setMeta', path: 'patch.md', name: 'Not a root' }], 'invalid_path')
  failedWrite(store, [{ action: 'setMeta', path: 'missing.md', name: 'Nope' }], 'invalid_path')
  failedWrite(store, [{ action: 'setMeta', path: 'MEMORY.md', name: 'Index' }], 'invalid_path')
  failedWrite(store, [{ action: 'setMeta', path: '.archive/x.md', name: 'Archive' }], 'invalid_path')

  // The generated index reflects the current root metadata after every successful write.
  const index = store.readIndex()
  assert.ok(index.includes('Patched name'))
  assert.equal(index.includes('Renamed interests'), false)
  assert.ok(index.includes('Patched description'))
  assert.ok(index.includes('Values I hold'))
  assert.ok(index.includes('Principles'))
  assert.equal(index.includes('Patched body'), false)
  assert.equal(index.includes('journal/day.md'), false)

  // Empty-string content and text are legal for children and roots.
  okWrite(store, [{ action: 'replace', path: 'patch.md', content: '' }])
  assert.equal(store.readActive('patch.md').content, '')
  okWrite(store, [{ action: 'replace', path: 'ability.md', content: '' }])
  assert.equal(store.readActive('ability.md').content, '')
  // Body line endings round-trip exactly, including CRLF in a root body.
  const crlfBody = 'first line\r\nsecond line\r\n'
  okWrite(store, [{ action: 'replace', path: 'ability.md', content: crlfBody }])
  assert.equal(store.readActive('ability.md').content, crlfBody)
})

test('write executes operations sequentially in one batch and enforces the operations limit', (t) => {
  const { store } = fresh(t)
  store.ensure()
  const result = okWrite(store, [
    { action: 'create', path: 'seq.md', content: 'a' },
    { action: 'append', path: 'seq.md', text: 'b' },
    { action: 'patch', path: 'seq.md', oldText: 'a', newText: 'A' },
    { action: 'create', path: 'temp.md', content: 'temporary' },
    { action: 'move', from: 'temp.md', to: 'moved.md' },
    { action: 'delete', path: 'moved.md' },
    { action: 'setMeta', path: 'values.md', description: 'Sequential meta' },
  ])
  assert.equal(store.readActive('seq.md').content, 'Ab')
  assert.equal(store.readActive('moved.md').error, 'not_found')
  assert.equal(store.readActive('values.md').description, 'Sequential meta')
  assert.ok(result.changed.includes('seq.md'))
  assert.ok(result.changed.includes('temp.md'))
  assert.ok(result.changed.includes('moved.md'))
  assert.ok(result.changed.includes('values.md'))
  assert.ok(result.changed.some(item => item.startsWith('.archive/')))
  assert.equal(new Set(result.changed).size, result.changed.length)

  // Renaming later and then editing the new path works inside the same batch.
  okWrite(store, [
    { action: 'move', from: 'seq.md', to: 'renamed/seq2.md' },
    { action: 'append', path: 'renamed/seq2.md', text: '!' },
    { action: 'setMeta', path: 'interests.md', description: 'After rename' },
  ])
  assert.equal(store.readActive('seq.md').error, 'not_found')
  assert.equal(store.readActive('renamed/seq2.md').content, 'Ab!')

  // Exactly 100 operations succeed; 101 are rejected before touching memory.
  const hundred = Array.from({ length: LIMITS.operations }, (_, index) => ({
    action: 'setMeta',
    path: 'interests.md',
    description: `round ${index}`,
  }))
  const accepted = okWrite(store, hundred)
  assert.deepEqual(accepted.changed, ['interests.md'])
  assert.equal(store.readActive('interests.md').description, `round ${LIMITS.operations - 1}`)
  const beforeIndex = store.readIndex()
  const tooMany = store.write({
    operations: [...hundred, { action: 'setMeta', path: 'interests.md', description: 'must not apply' }],
  })
  assert.equal(tooMany.ok, false)
  assert.equal(tooMany.error, 'too_many_operations')
  assert.equal(tooMany.details.limit, 100)
  assert.equal(tooMany.details.received, 101)
  assert.equal(store.readActive('interests.md').description, `round ${LIMITS.operations - 1}`)
  assert.equal(store.readIndex(), beforeIndex)
})

test('write moves and renames child files and directories, and rejects protected or conflicting moves', (t) => {
  const { store } = fresh(t)
  store.ensure()
  okWrite(store, [
    { action: 'create', path: 'projects/a.md', content: 'A' },
    { action: 'create', path: 'projects/sub/b.md', content: 'B [self](b.md)' },
    { action: 'create', path: 'top.md', content: 'top' },
  ])

  let result = okWrite(store, [{ action: 'move', from: 'top.md', to: 'archive/top2.md' }])
  assert.deepEqual(result.changed, ['top.md', 'archive/top2.md'])
  assert.equal(store.readActive('top.md').error, 'not_found')
  assert.equal(store.readActive('archive/top2.md').content, 'top')

  result = okWrite(store, [{ action: 'move', from: 'projects', to: 'work/renamed' }])
  assert.deepEqual(result.changed, ['projects', 'work/renamed'])
  assert.equal(store.readActive('projects/a.md').error, 'not_found')
  assert.equal(store.readActive('projects/sub/b.md').error, 'not_found')
  assert.equal(store.readActive('work/renamed/a.md').content, 'A')
  assert.equal(store.readActive('work/renamed/sub/b.md').content, 'B [self](b.md)')
  assert.equal(existsSync(path.join(store.root, 'work', 'renamed', 'sub')), true)

  // Conflicts and invalid targets.
  failedWrite(store, [{ action: 'move', from: 'work/renamed/a.md', to: 'work/renamed/sub/b.md' }], 'conflict')
  failedWrite(store, [{ action: 'move', from: 'work/renamed/a.md', to: 'work/renamed/sub' }], 'conflict')
  failedWrite(store, [{ action: 'move', from: 'work/renamed/a.md', to: 'work/renamed/a.md' }], 'conflict')
  failedWrite(store, [{ action: 'move', from: 'missing.md', to: 'elsewhere.md' }], 'not_found')
  failedWrite(store, [{ action: 'move', from: 'work/renamed', to: 'work/renamed/inside' }], 'invalid_path')
  failedWrite(store, [{ action: 'move', from: 'work/renamed', to: 'work/renamed' }], 'conflict')
  failedWrite(store, [{ action: 'move', from: 'work/renamed/a.md', to: 'work/renamed/plain' }], 'invalid_path')
  failedWrite(store, [{ action: 'move', from: 'work/renamed/a.md', to: 'work/renamed/a.txt' }], 'invalid_path')
  failedWrite(store, [{ action: 'move', from: 'work/renamed/a.md', to: 'archive/top2.md/child.md' }], 'conflict')
  failedWrite(store, [{ action: 'move', from: 'work/renamed/a.md', to: 'not/yet/existing' }], 'invalid_path')

  // Protected roots and generated index can be edited but never moved.
  for (const [from, to] of [['interests.md', 'moved.md'], ['work/renamed/a.md', 'interests.md'], ['MEMORY.md', 'moved.md'], ['work/renamed/a.md', 'MEMORY.md']]) {
    const failure = failedWrite(store, [{ action: 'move', from, to }], 'invalid_path')
    assert.ok(['protected_root', 'read_only_index'].includes(failure.details.reason))
  }
  failedWrite(store, [{ action: 'move', from: '.archive/x.md', to: 'x.md' }], 'invalid_path')

  // Moving a file out of a directory keeps the (now empty) parent directory.
  okWrite(store, [{ action: 'move', from: 'work/renamed/a.md', to: 'a-moved.md' }])
  assert.equal(store.readActive('a-moved.md').content, 'A')
  assert.equal(existsSync(path.join(store.root, 'work', 'renamed')), true)

  // Case-insensitive collisions are rejected consistently.
  failedWrite(store, [{ action: 'create', path: 'A-MOVED.md', content: 'x' }], 'conflict')
  failedWrite(store, [{ action: 'move', from: 'a-moved.md', to: 'A-MOVED.md' }], 'conflict')
})

test('write delete archives files and directories as listed leaf files, with timestamped conflict names', (t) => {
  const { store } = fresh(t)
  store.ensure()
  okWrite(store, [
    { action: 'create', path: 'relations/family.md', content: '# 家庭 family notes' },
    { action: 'create', path: 'relations/work.md', content: 'work notes' },
    { action: 'create', path: 'top.md', content: 'one' },
  ])
  let result = okWrite(store, [{ action: 'delete', path: 'relations/family.md' }])
  assert.deepEqual(result.changed, ['relations/family.md', '.archive/relations/family.md'])
  assert.equal(store.readActive('relations/family.md').error, 'not_found')
  assert.equal(store.recall({ query: '家庭' }).results.length, 0)
  assert.equal(store.recall({ query: 'family' }).results.length, 0)
  assert.equal(store.readActive('relations/work.md').content, 'work notes')
  let items = store.listArchive().items
  assert.deepEqual(items, [
    { path: '.archive/relations/family.md', originalPath: 'relations/family.md', kind: 'file', size: Buffer.byteLength('# 家庭 family notes', 'utf8') },
  ])

  // Top-level file conflict: second deletion gets a timestamp before `.md`.
  okWrite(store, [{ action: 'delete', path: 'top.md' }])
  okWrite(store, [{ action: 'create', path: 'top.md', content: 'two' }])
  result = okWrite(store, [{ action: 'delete', path: 'top.md' }])
  const archivedTop = result.changed.find(item => item.startsWith('.archive/'))
  assert.match(archivedTop, /^\.archive\/top-\d{8}-\d{6}-\d{3}\.md$/)
  items = store.listArchive().items
  const tops = items.filter(item => item.originalPath === 'top.md')
  assert.equal(tops.length, 2)
  assert.deepEqual(tops.map(item => item.path).sort(), ['.archive/top.md', archivedTop].sort())

  // Nested file conflict: the top-level archive segment receives the stamp, so originalPath stays exact.
  okWrite(store, [{ action: 'create', path: 'relations/family.md', content: 'second family' }])
  result = okWrite(store, [{ action: 'delete', path: 'relations/family.md' }])
  const archivedNested = result.changed.find(item => item.startsWith('.archive/'))
  assert.match(archivedNested, /^\.archive\/relations-\d{8}-\d{6}-\d{3}\/family\.md$/)
  items = store.listArchive().items
  const families = items.filter(item => item.originalPath === 'relations/family.md')
  assert.equal(families.length, 2)
  assert.deepEqual(families.map(item => item.path).sort(), ['.archive/relations/family.md', archivedNested].sort())

  // Deleting a whole directory archives every leaf file.
  result = okWrite(store, [{ action: 'delete', path: 'relations' }])
  const archivedDir = result.changed.find(item => item.startsWith('.archive/'))
  assert.equal(store.readActive('relations/work.md').error, 'not_found')
  items = store.listArchive().items
  const works = items.filter(item => item.originalPath === 'relations/work.md')
  assert.equal(works.length, 1)
  assert.equal(works[0].kind, 'file')
  assert.equal(works[0].path, `${archivedDir}/work.md`)
  assert.equal(works[0].size, Buffer.byteLength('work notes', 'utf8'))
  assert.equal(items.every(item => item.kind === 'file' && item.path.startsWith('.archive/') && typeof item.size === 'number'), true)

  // Roots, generated index, archives and missing paths cannot be deleted.
  for (const protectedPath of ['interests.md', 'material.md', 'possibilities.md', 'MEMORY.md']) {
    const failure = failedWrite(store, [{ action: 'delete', path: protectedPath }], 'invalid_path')
    assert.ok(['protected_root', 'read_only_index'].includes(failure.details.reason))
  }
  failedWrite(store, [{ action: 'delete', path: '.archive/top.md' }], 'invalid_path')
  failedWrite(store, [{ action: 'delete', path: 'missing.md' }], 'not_found')
  failedWrite(store, [{ action: 'delete', path: 'relations/missing.md' }], 'not_found')
  failedWrite(store, [{ action: 'delete', path: '../outside' }], 'invalid_path')
})

// ---------------------------------------------------------------------------
// Atomic batches, rollback and capacity

test('multi-file writes commit atomically, allow links to new files, and roll back completely on validation failures', (t) => {
  const { store } = fresh(t)
  store.ensure()
  okWrite(store, [
    { action: 'replace', path: 'interests.md', content: 'Base interests' },
    { action: 'create', path: 'notes/a.md', content: 'A note' },
  ])
  const snapshot = () => ({ files: activeDiskFiles(store), index: store.readIndex(), archive: store.listArchive().items })
  const expectUnchanged = (before) => {
    assert.deepEqual(activeDiskFiles(store), before.files)
    assert.equal(store.readIndex(), before.index)
    assert.deepEqual(store.listArchive().items, before.archive)
    assert.deepEqual(journalEntries(store), [])
  }

  // A new child file and a root link to it can arrive in the same batch.
  const beforeLinked = snapshot()
  okWrite(store, [
    { action: 'replace', path: 'interests.md', content: 'See [a note](notes/a.md) and [new](notes/new.md).' },
    { action: 'create', path: 'notes/new.md', content: 'New note' },
  ])
  assert.equal(store.readActive('notes/new.md').content, 'New note')
  assert.equal(store.readActive('interests.md').content.includes('(notes/new.md)'), true)

  // A broken relative link in the final tree rolls back the whole batch.
  let before = snapshot()
  let failure = failedWrite(store, [
    { action: 'replace', path: 'interests.md', content: 'Broken [link](notes/missing.md)' },
    { action: 'create', path: 'should-not-exist.md', content: 'never' },
  ], 'dangling_link')
  assert.equal(failure.details.links.length, 1)
  assert.equal(failure.details.links[0].path, 'interests.md')
  assert.equal(failure.details.links[0].target, 'notes/missing.md')
  assert.equal(failure.details.links[0].resolved, 'notes/missing.md')
  expectUnchanged(before)

  // Same-batch fix: remove a link and delete the linked file together.
  okWrite(store, [
    { action: 'replace', path: 'interests.md', content: 'See [a note](notes/a.md).' },
    { action: 'delete', path: 'notes/new.md' },
  ])
  assert.equal(store.readActive('notes/new.md').error, 'not_found')
  assert.equal(store.readActive('notes/a.md').content, 'A note')

  // Deleting a still-linked file without updating the link fails and keeps the file.
  before = snapshot()
  failure = failedWrite(store, [
    { action: 'create', path: 'other.md', content: 'other' },
    { action: 'delete', path: 'notes/a.md' },
  ], 'dangling_link')
  assert.equal(failure.details.links[0].path, 'interests.md')
  expectUnchanged(before)

  // Full batch: update the linking file and delete/replace several files.
  okWrite(store, [
    { action: 'replace', path: 'interests.md', content: 'Fresh root text' },
    { action: 'delete', path: 'notes/a.md' },
    { action: 'create', path: 'notes/b.md', content: 'B [root](../interests.md) and [b](b.md#fragment)' },
  ])
  assert.equal(store.readActive('interests.md').content, 'Fresh root text')
  assert.equal(store.readActive('notes/b.md').content.includes('(../interests.md)'), true)

  // Later failures always roll back earlier successful operations in the batch.
  before = snapshot()
  failure = failedWrite(store, [
    { action: 'create', path: 'temp-good.md', content: 'good' },
    { action: 'replace', path: 'interests.md', content: 'Changed root' },
    { action: 'create', path: 'material.md', content: 'protected root' },
  ], 'invalid_path')
  assert.equal(failure.details.reason, 'protected_root')
  expectUnchanged(before)

  for (const badPath of ['../outside.md', '/absolute.md', 'notes\\bad.md', 'notes//bad.md', 'notes/./bad.md', '.hidden.md', 'notes/.hidden.md', 'notes/bad.txt', `${'a'.repeat(318)}.md`]) {
    before = snapshot()
    failure = failedWrite(store, [
      { action: 'create', path: 'temp-good.md', content: 'good' },
      { action: 'create', path: badPath, content: 'bad' },
    ], 'invalid_path')
    assert.equal(typeof failure.details.reason, 'string')
    expectUnchanged(before)
  }
  assert.equal(existsSync(path.join(store.dataDir, 'outside.md')), false)
  assert.equal(existsSync(path.join(store.dataDir, '..', 'outside.md')), false)

  before = snapshot()
  failedWrite(store, [
    { action: 'create', path: 'temp-good.md', content: 'good' },
    { action: 'move', from: 'notes/b.md', to: 'interests.md' },
  ], 'invalid_path')
  expectUnchanged(before)

  before = snapshot()
  failedWrite(store, [
    { action: 'create', path: 'temp-good.md', content: 'good' },
    { action: 'move', from: 'notes/b.md', to: 'notes' },
  ], 'conflict')
  expectUnchanged(before)

  before = snapshot()
  failedWrite(store, [
    { action: 'create', path: 'temp-good.md', content: 'good' },
    { action: 'patch', path: 'interests.md', oldText: 'not in the file', newText: 'x' },
  ], 'text_not_found')
  expectUnchanged(before)

  before = snapshot()
  failedWrite(store, [
    { action: 'create', path: 'temp-good.md', content: 'good' },
    { action: 'delete', path: 'interests.md' },
  ], 'invalid_path')
  expectUnchanged(before)
})

test('Markdown link validation ignores code/external/anchor/non-md links and checks relative .md targets', (t) => {
  const { store } = fresh(t)
  store.ensure()
  okWrite(store, [
    { action: 'create', path: 'docs/guide.md', content: 'guide' },
    { action: 'create', path: 'notes/With Space.md', content: 'space' },
  ])
  const validBody = [
    '[guide](docs/guide.md)',
    '[with fragment](docs/guide.md#section)',
    '[space](notes/With%20Space.md)',
    '[root](./interests.md)',
    '[external](https://example.com/missing.md)',
    '[mail](mailto:a@example.com)',
    '[anchor](#local-heading)',
    '[image](images/picture.png)',
    '[text file](notes/missing.txt)',
    '[reference][ref]',
    '`[inline code](missing-inline.md)`',
    '```md',
    '[fenced](missing-fenced.md)',
    '```',
    '',
    '[ref]: docs/guide.md',
    '![image md](notes/missing-image.md) is NOT ignored because it is a relative .md link',
  ].join('\n')
  // The last image is intentionally broken: confirm it is detected.
  let failure = failedWrite(store, [{ action: 'replace', path: 'interests.md', content: validBody }], 'dangling_link')
  assert.equal(failure.details.links.length, 1)
  assert.equal(failure.details.links[0].target, 'notes/missing-image.md')

  const cleanBody = validBody.replace('![image md](notes/missing-image.md) is NOT ignored because it is a relative .md link', '')
  okWrite(store, [{ action: 'replace', path: 'interests.md', content: cleanBody }])
  assert.equal(store.readActive('interests.md').content, cleanBody)

  for (const target of ['../outside.md', 'notes/../../outside.md', '.archive/guide.md', 'MEMORY.md', 'docs/missing.md', 'bad\\target.md']) {
    const before = activeDiskFiles(store)
    const result = failedWrite(store, [{ action: 'create', path: 'check.md', content: `[x](${target})` }], 'dangling_link')
    assert.equal(result.details.links[0].target, target)
    assert.equal(store.readActive('check.md').error, 'not_found')
    assert.deepEqual(activeDiskFiles(store), before)
  }
  // A literal space in a relative target is accepted when it resolves to an existing file.
  okWrite(store, [{ action: 'create', path: 'check.md', content: '[x](notes/With Space.md)' }])
  assert.equal(store.readActive('check.md').content, '[x](notes/With Space.md)')
  okWrite(store, [{ action: 'delete', path: 'check.md' }])

  // Links inside a moved directory still resolve relative to the new location.
  okWrite(store, [
    { action: 'create', path: 'folder/one.md', content: '# One' },
    { action: 'create', path: 'folder/two.md', content: '[one](one.md)' },
    { action: 'move', from: 'folder', to: 'renamed-folder' },
    { action: 'move', from: 'renamed-folder/two.md', to: 'renamed-folder/nested/two.md' },
    { action: 'replace', path: 'renamed-folder/nested/two.md', content: '[one](../one.md)' },
  ])
  assert.equal(store.readActive('renamed-folder/nested/two.md').content, '[one](../one.md)')
})

test('capacity limits count Unicode code points, reject with recognisable errors, and never truncate or partially apply', (t) => {
  const { store } = fresh(t)
  store.ensure()
  const baseSnapshot = () => ({ files: activeDiskFiles(store), index: store.readIndex() })

  // file limit: 32,000 code points (multi-unit surrogate pairs count as one each).
  let result = okWrite(store, [{ action: 'create', path: 'exact-file.md', content: '😀'.repeat(LIMITS.file) }])
  assert.deepEqual(result.changed, ['exact-file.md'])
  assert.equal([...store.readActive('exact-file.md').content].length, LIMITS.file)
  assert.equal(store.summary().totalChars, LIMITS.file)
  let before = baseSnapshot()
  let failure = failedWrite(store, [
    { action: 'create', path: 'good.md', content: 'good' },
    { action: 'create', path: 'huge.md', content: '😀'.repeat(LIMITS.file + 1) },
  ], 'file_too_long')
  assert.equal(failure.details.path, 'huge.md')
  assert.equal(failure.details.length, LIMITS.file + 1)
  assert.equal(failure.details.limit, LIMITS.file)
  assert.deepEqual(baseSnapshot(), before)
  assert.equal(store.readActive('huge.md').error, 'not_found')
  assert.equal(store.readActive('good.md').error, 'not_found')

  // Root body uses the same file limit and keeps its previous version on failure.
  failure = failedWrite(store, [{ action: 'replace', path: 'values.md', content: 'x'.repeat(LIMITS.file + 1) }], 'file_too_long')
  assert.equal(failure.details.path, 'values.md')
  assert.equal(store.readActive('values.md').content, '')

  // name limit: 60 code points.
  okWrite(store, [{ action: 'setMeta', path: 'values.md', name: '😀'.repeat(LIMITS.name) }])
  assert.equal(store.readActive('values.md').name, '😀'.repeat(LIMITS.name))
  before = baseSnapshot()
  failure = failedWrite(store, [
    { action: 'create', path: 'good.md', content: 'good' },
    { action: 'setMeta', path: 'values.md', name: 'x'.repeat(LIMITS.name + 1) },
  ], 'name_too_long')
  assert.equal(failure.details.path, 'values.md')
  assert.equal(failure.details.field, 'name')
  assert.equal(failure.details.length, LIMITS.name + 1)
  assert.equal(failure.details.limit, LIMITS.name)
  assert.deepEqual(baseSnapshot(), before)
  assert.equal(store.readActive('values.md').name, '😀'.repeat(LIMITS.name))

  // description limit: 200 code points, on every root-editing action.
  okWrite(store, [{ action: 'replace', path: 'values.md', content: 'kept', description: '😀'.repeat(LIMITS.description) }])
  assert.equal(store.readActive('values.md').description, '😀'.repeat(LIMITS.description))
  before = baseSnapshot()
  for (const operation of [
    { action: 'setMeta', path: 'values.md', description: 'd'.repeat(LIMITS.description + 1) },
    { action: 'append', path: 'values.md', text: '', description: 'd'.repeat(LIMITS.description + 1) },
    { action: 'patch', path: 'values.md', oldText: 'kept', newText: 'kept', description: 'd'.repeat(LIMITS.description + 1) },
    { action: 'replace', path: 'values.md', content: 'kept', description: 'd'.repeat(LIMITS.description + 1) },
  ]) {
    failure = failedWrite(store, [{ action: 'create', path: 'good.md', content: 'good' }, operation], 'description_too_long')
    assert.equal(failure.details.path, 'values.md')
    assert.equal(failure.details.field, 'description')
    assert.equal(failure.details.length, LIMITS.description + 1)
    assert.equal(failure.details.limit, LIMITS.description)
    assert.deepEqual(baseSnapshot(), before)
  }

  // total limit: 16 files of 32,000 = 512,000 > 500,000, and none of them are written.
  const sixteen = Array.from({ length: 16 }, (_, index) => ({
    action: 'create',
    path: `bulk/big-${index}.md`,
    content: 't'.repeat(LIMITS.file),
  }))
  // Clearing first keeps the arithmetic exact; clearAll also resets the previous 32,000-character file.
  store.clearAll()
  before = baseSnapshot()
  failure = failedWrite(store, sixteen, 'total_too_long')
  assert.equal(failure.details.length, 16 * LIMITS.file)
  assert.equal(failure.details.limit, LIMITS.total)
  assert.ok(Array.isArray(failure.details.largest))
  assert.ok(failure.details.largest.length > 0)
  assert.equal(failure.details.largest[0].length, LIMITS.file)
  assert.deepEqual(baseSnapshot(), before)
  assert.deepEqual(readdirSync(store.root).filter(name => name !== 'bulk').sort(), ['.archive', 'MEMORY.md', ...ROOTS.map(root => root.path)].sort())

  // Exactly 500,000 is accepted: 15 × 32,000 + 20,000.
  const exactTotal = Array.from({ length: 16 }, (_, index) => ({
    action: 'create',
    path: `exact/big-${index}.md`,
    content: 't'.repeat(index === 15 ? 20000 : LIMITS.file),
  }))
  okWrite(store, exactTotal)
  assert.equal(store.summary().totalChars, LIMITS.total)
  // One more character crosses the limit and rolls back.
  before = baseSnapshot()
  failure = failedWrite(store, [
    { action: 'create', path: 'exact/one-more.md', content: 'x' },
    { action: 'append', path: 'exact/big-15.md', text: 'x' },
  ], 'total_too_long')
  assert.equal(failure.details.length, LIMITS.total + 2)
  assert.deepEqual(baseSnapshot(), before)
})

test('the index limit is enforced defensively when externally edited root files would overflow MEMORY.md', (t) => {
  const { env, store } = fresh(t)
  store.ensure()
  // This state cannot be produced through the API because name/description
  // limits already bound a valid index below 3,000; simulate external edits.
  const huge = 'd'.repeat(400)
  for (const root of ROOTS) {
    const raw = `---\nname: ${JSON.stringify('Title')}\ndescription: ${JSON.stringify(huge)}\n---\n\nbody`
    writeFileSync(path.join(store.root, root.path), raw, 'utf8')
  }
  rmSync(path.join(store.root, 'MEMORY.md'))
  assert.throws(
    () => store.ensure(),
    error => error instanceof MemoryError && error.code === 'index_too_long' && Array.isArray(error.details.entries) && error.details.entries.length === 9 && error.details.length > LIMITS.index && error.details.limit === LIMITS.index,
  )
  // The write path surfaces the same stable error in its ordinary result shape and does not touch anything.
  const filesBefore = activeDiskFiles(store)
  const result = store.write({ operations: [{ action: 'create', path: 'notes/x.md', content: 'x' }] })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'index_too_long')
  assert.equal(result.details.entries.length, 9)
  assert.equal(result.details.entries[0].description, huge)
  assert.equal(result.details.entries[0].length >= result.details.entries[8].length, true)
  assert.deepEqual(activeDiskFiles(store), filesBefore)
  // A different env value still resolves the same test data.
  assert.equal(memoryFilesDirectory(env), store.root)
})

// ---------------------------------------------------------------------------
// Archive, restore, remove and clear

test('nested archived files are listed as leaf items and can be restored even when active siblings keep the parent directory', (t) => {
  const { store } = fresh(t)
  store.ensure()
  okWrite(store, [
    { action: 'create', path: 'relations/family.md', content: '# 家庭 family' },
    { action: 'create', path: 'relations/work.md', content: 'work' },
  ])
  okWrite(store, [{ action: 'delete', path: 'relations/family.md' }])
  assert.equal(existsSync(path.join(store.root, 'relations')), true)
  let items = store.listArchive().items
  assert.deepEqual(items, [
    { path: '.archive/relations/family.md', originalPath: 'relations/family.md', kind: 'file', size: Buffer.byteLength('# 家庭 family', 'utf8') },
  ])
  let restored = store.restoreArchive(items[0].path)
  assert.equal(restored.ok, true, JSON.stringify(restored))
  assert.equal(restored.path, 'relations/family.md')
  assert.equal(restored.archivedPath, '.archive/relations/family.md')
  const active = store.readActive('relations/family.md')
  assert.equal(active.ok, true)
  assert.equal(active.content, '# 家庭 family')
  assert.equal(store.readActive('relations/work.md').content, 'work')
  assert.deepEqual(store.listArchive(), { ok: true, items: [] })
  assert.equal(store.recall({ query: '家庭' }).results[0].path, 'relations/family.md')
  assert.equal(existsSync(path.join(store.archiveRoot, 'relations')), false)

  // Restoring an image when the original path already exists conflicts and leaves the archive intact.
  okWrite(store, [{ action: 'delete', path: 'relations/family.md' }])
  okWrite(store, [{ action: 'create', path: 'relations/family.md', content: 'new active family' }])
  let conflict = store.restoreArchive('.archive/relations/family.md')
  assert.equal(conflict.ok, false)
  assert.equal(conflict.error, 'conflict')
  assert.equal(conflict.details.path, 'relations/family.md')
  assert.equal(store.readActive('relations/family.md').content, 'new active family')
  assert.equal(store.listArchive().items.length, 1)

  // Removing a nonexistent or malformed archive path.
  assert.equal(store.restoreArchive('.archive/relations/missing.md').error, 'not_found')
  assert.equal(store.removeArchive('.archive/relations/missing.md').error, 'not_found')
  for (const bad of ['', '.archive', '.archive/', 'relations/family.md', '/.archive/x.md', '.archive\\x.md', '.archive/../x.md', '.archive/.hidden', '.archive/relations//x.md', 42]) {
    assert.equal(store.restoreArchive(bad).error, 'invalid_path', `restore ${JSON.stringify(bad)}`)
    assert.equal(store.removeArchive(bad).error, 'invalid_path', `remove ${JSON.stringify(bad)}`)
  }
})

test('archived directory leaves restore individually, recreate missing parent directories, and report conflicts per file', (t) => {
  const { store } = fresh(t)
  store.ensure()
  okWrite(store, [
    { action: 'create', path: 'work/a.md', content: 'alpha' },
    { action: 'create', path: 'work/sub/b.md', content: 'beta' },
    { action: 'create', path: 'work/sub/c.md', content: 'gamma' },
  ])
  let result = okWrite(store, [{ action: 'delete', path: 'work' }])
  assert.equal(result.changed.includes('work'), true)
  assert.equal(store.recall({ query: 'beta' }).results.length, 0)
  let items = store.listArchive().items
  assert.deepEqual(items.map(item => item.originalPath).sort(), ['work/a.md', 'work/sub/b.md', 'work/sub/c.md'])
  assert.deepEqual(items.map(item => item.path).sort(), ['.archive/work/a.md', '.archive/work/sub/b.md', '.archive/work/sub/c.md'])
  assert.equal(items.every(item => item.kind === 'file' && typeof item.size === 'number'), true)

  // Restore one nested leaf: missing parents are rebuilt, other leaves stay archived.
  const betaItem = items.find(item => item.originalPath === 'work/sub/b.md')
  result = store.restoreArchive(betaItem.path)
  assert.equal(result.ok, true)
  assert.equal(result.path, 'work/sub/b.md')
  assert.equal(store.readActive('work/sub/b.md').content, 'beta')
  assert.equal(store.readActive('work/a.md').error, 'not_found')
  assert.equal(store.listArchive().items.length, 2)

  // Restoring the same leaf again now conflicts, as does restoring an archive for an existing path.
  result = store.restoreArchive(betaItem.path)
  assert.equal(result.error, 'not_found')
  okWrite(store, [{ action: 'create', path: 'work/a.md', content: 'new alpha' }])
  result = store.restoreArchive('.archive/work/a.md')
  assert.equal(result.error, 'conflict')
  assert.equal(store.readActive('work/a.md').content, 'new alpha')

  // A freshly archived directory with a conflicting active parent restores per leaf.
  result = store.restoreArchive('.archive/work/sub/c.md')
  assert.equal(result.ok, true)
  assert.equal(store.readActive('work/sub/c.md').content, 'gamma')
  // The conflicting old archive for work/a.md was untouched by the other restores.
  assert.deepEqual(store.listArchive().items.map(item => item.path), ['.archive/work/a.md'])
  assert.deepEqual(store.removeArchive('.archive/work/a.md'), { ok: true, path: '.archive/work/a.md' })
  assert.equal(store.listArchive().items.length, 0)
  assert.equal(existsSync(path.join(store.archiveRoot, 'work')), false)

  // Removing one archived leaf must not affect other archived items.
  okWrite(store, [{ action: 'delete', path: 'work/sub/c.md' }, { action: 'delete', path: 'work/sub/b.md' }])
  okWrite(store, [{ action: 'create', path: 'work/sub/b.md', content: 'b active' }])
  okWrite(store, [{ action: 'create', path: 'work/other.md', content: 'other' }])
  okWrite(store, [{ action: 'delete', path: 'work/other.md' }])
  items = store.listArchive().items
  assert.equal(items.length, 3)
  const removeC = items.find(item => item.originalPath === 'work/sub/c.md')
  result = store.removeArchive(removeC.path)
  assert.deepEqual(result, { ok: true, path: removeC.path })
  assert.equal(store.listArchive().items.some(item => item.originalPath === 'work/sub/c.md'), false)
  assert.equal(store.listArchive().items.length, 2)
  assert.equal(store.restoreArchive(removeC.path).error, 'not_found')
  // Removing an archive directory path drops its leaves only.
  const directoryResult = store.removeArchive('.archive/work')
  assert.deepEqual(directoryResult, { ok: true, path: '.archive/work' })
  assert.deepEqual(store.listArchive().items, [])
})

test('restoring files revalidates links and capacity atomically', (t) => {
  const { store } = fresh(t)
  store.ensure()
  okWrite(store, [
    { action: 'create', path: 'docs/a.md', content: 'A links [b](b.md)' },
    { action: 'create', path: 'docs/b.md', content: 'B' },
  ])
  okWrite(store, [{ action: 'delete', path: 'docs/a.md' }, { action: 'delete', path: 'docs/b.md' }])
  let items = store.listArchive().items
  assert.equal(items.length, 2)
  const aPath = items.find(item => item.originalPath === 'docs/a.md').path
  const bPath = items.find(item => item.originalPath === 'docs/b.md').path

  const before = { files: activeDiskFiles(store), index: store.readIndex(), archive: store.listArchive().items }
  const failure = store.restoreArchive(aPath)
  assert.equal(failure.ok, false)
  assert.equal(failure.error, 'dangling_link')
  assert.deepEqual(store.listArchive().items, before.archive)
  assert.deepEqual(activeDiskFiles(store), before.files)
  assert.equal(store.readIndex(), before.index)

  assert.equal(store.restoreArchive(bPath).ok, true)
  assert.equal(store.restoreArchive(aPath).ok, true)
  assert.equal(store.readActive('docs/a.md').content, 'A links [b](b.md)')
  assert.equal(store.readActive('docs/b.md').content, 'B')
  assert.deepEqual(store.listArchive().items, [])
})

test('archive listing and restoration keep natural timestamp-shaped file and directory names exact', (t) => {
  const { store } = fresh(t)
  store.ensure()
  const stamp = '20260101-120000-000'
  const fileName = `report-${stamp}.md`
  const dirName = `notes-${stamp}`
  okWrite(store, [
    { action: 'create', path: fileName, content: 'dated report' },
    { action: 'create', path: `${dirName}/diary.md`, content: 'dated diary' },
  ])
  okWrite(store, [
    { action: 'delete', path: fileName },
    { action: 'delete', path: `${dirName}/diary.md` },
  ])
  let items = store.listArchive().items
  assert.deepEqual(items.map(item => item.originalPath).sort(), [fileName, `${dirName}/diary.md`].sort())
  assert.deepEqual(items.map(item => item.path).sort(), [`.archive/${fileName}`, `.archive/${dirName}/diary.md`].sort())

  let restored = store.restoreArchive(`.archive/${fileName}`)
  assert.equal(restored.ok, true, JSON.stringify(restored))
  assert.equal(restored.path, fileName)
  restored = store.restoreArchive(`.archive/${dirName}/diary.md`)
  assert.equal(restored.ok, true, JSON.stringify(restored))
  assert.equal(restored.path, `${dirName}/diary.md`)
  assert.equal(store.readActive(fileName).content, 'dated report')
  assert.equal(store.readActive(`${dirName}/diary.md`).content, 'dated diary')
  assert.deepEqual(store.listArchive().items, [])

  // A timestamp-shaped name that collides still maps back to its exact original.
  okWrite(store, [{ action: 'delete', path: fileName }])
  okWrite(store, [{ action: 'create', path: fileName, content: 'second report' }])
  okWrite(store, [{ action: 'delete', path: fileName }])
  items = store.listArchive().items
  assert.equal(items.length, 2)
  assert.equal(items.every(item => item.originalPath === fileName), true)
  assert.equal(items.some(item => item.path === `.archive/${fileName}`), true)
  assert.equal(items.some(item => item.path !== `.archive/${fileName}` && item.path.startsWith('.archive/report-') && item.path.endsWith('.md')), true)
  assert.equal(items.every(item => item.kind === 'file'), true)
})

test('clearAll removes active content and archives, reinitialises nine empty roots and preserves the memory switch', (t) => {
  const { env, store } = fresh(t)
  store.ensure()
  okWrite(store, [
    { action: 'replace', path: 'interests.md', content: 'REMEMBER-ME-BODY piano', description: 'REMEMBER-ME-DESC' },
    { action: 'create', path: 'notes/secret.md', content: 'REMEMBER-ME-CHILD' },
    { action: 'create', path: 'notes/deleted.md', content: 'REMEMBER-ME-ARCHIVED' },
  ])
  okWrite(store, [{ action: 'delete', path: 'notes/deleted.md' }])
  assert.equal(store.listArchive().items.length, 1)
  assert.equal(setMemoryEnabled(false, env), false)
  assert.equal(isMemoryEnabled(env), false)

  const result = store.clearAll()
  assert.deepEqual(result, { ok: true })
  const summary = store.summary()
  assert.equal(summary.totalChars, 0)
  assert.deepEqual(summary.roots, ROOTS.map(root => ({ path: root.path, name: root.name, description: root.description })))
  assert.deepEqual(store.listArchive(), { ok: true, items: [] })
  assert.equal(store.recall({ query: 'REMEMBER-ME' }).results.length, 0)
  assert.equal(store.recall({ path: 'notes/secret.md' }).error, 'not_found')
  assert.equal(store.recall({ path: 'notes/deleted.md' }).error, 'not_found')
  assert.equal(store.recall().content.includes('REMEMBER-ME'), false)
  assert.equal(isMemoryEnabled(env), false)
  assert.deepEqual(JSON.parse(readFileSync(memoryStatePath(env), 'utf8')), { enabled: false })
  assert.equal(readdirSync(store.archiveRoot).length, 0)
  assert.equal(journalEntries(store).length, 0)
  // No deleted text survives anywhere under the memory directory.
  assert.equal(JSON.stringify(activeDiskFiles(store)).includes('REMEMBER-ME'), false)

  // The store is usable again immediately and the switch is untouched by writes.
  okWrite(store, [{ action: 'create', path: 'fresh.md', content: 'fresh start' }])
  assert.equal(store.readActive('fresh.md').content, 'fresh start')
  assert.equal(isMemoryEnabled(env), false)
  assert.equal(setMemoryEnabled(true, env), true)
  assert.equal(isMemoryEnabled(env), true)
})

// ---------------------------------------------------------------------------
// State switch and change events

test('memory state defaults on, is stored atomically as only { enabled }, and emits change with the raw boolean', (t) => {
  const { env, store } = fresh(t)
  const statePath = memoryStatePath(env)
  const events = []
  const listener = value => events.push(value)
  memoryEvents.on('change', listener)
  t.after(() => memoryEvents.off('change', listener))

  assert.equal(isMemoryEnabled(env), true)
  assert.equal(existsSync(statePath), false)
  assert.equal(setMemoryEnabled(false, env), false)
  assert.deepEqual(events, [false])
  assert.equal(isMemoryEnabled(env), false)
  assert.equal(isMemoryEnabled({ DSH_HOME: env.DSH_HOME }), false)
  assert.equal(existsSync(statePath), true)
  assert.deepEqual(JSON.parse(readFileSync(statePath, 'utf8')), { enabled: false })
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(statePath, 'utf8'))), ['enabled'])
  assert.deepEqual(readdirSync(store.dataDir).filter(name => name.includes('.tmp')), [])
  assert.equal(readFileSync(statePath, 'utf8'), '{\n  "enabled": false\n}\n')

  // Repeated settings still write and emit.
  assert.equal(setMemoryEnabled(false, env), false)
  assert.deepEqual(events, [false, false])
  assert.equal(setMemoryEnabled(true, env), true)
  assert.equal(isMemoryEnabled(env), true)
  assert.deepEqual(events, [false, false, true])
  assert.deepEqual(JSON.parse(readFileSync(statePath, 'utf8')), { enabled: true })

  // Invalid types throw MemoryError and neither write nor emit.
  for (const invalid of ['false', 0, 1, null, undefined, {}]) {
    assert.throws(
      () => setMemoryEnabled(invalid, env),
      error => error instanceof MemoryError && error.name === 'MemoryError' && error.code === 'invalid_request',
    )
  }
  assert.equal(isMemoryEnabled(env), true)
  assert.deepEqual(events, [false, false, true])

  // ensure() and writes never overwrite the switch.
  store.ensure()
  okWrite(store, [{ action: 'create', path: 'note.md', content: 'still here' }])
  assert.equal(isMemoryEnabled(env), true)
  assert.equal(setMemoryEnabled(false, env), false)
  store.ensure()
  assert.equal(store.recall({ path: 'note.md' }).content, 'still here')
  assert.equal(isMemoryEnabled(env), false)
  assert.deepEqual(events, [false, false, true, false])

  // Missing or corrupt state falls back to enabled (the safe default).
  writeFileSync(statePath, '{broken json', 'utf8')
  assert.equal(isMemoryEnabled(env), true)
  writeFileSync(statePath, JSON.stringify({ enabled: 'off' }), 'utf8')
  assert.equal(isMemoryEnabled(env), true)
  writeFileSync(statePath, JSON.stringify({ enabled: 0 }), 'utf8')
  assert.equal(isMemoryEnabled(env), true)
  writeFileSync(statePath, JSON.stringify({ enabled: false, extra: 'ignored' }), 'utf8')
  assert.equal(isMemoryEnabled(env), false)
  rmSync(statePath)
  assert.equal(isMemoryEnabled(env), true)
})

// ---------------------------------------------------------------------------
// Write-ahead journal recovery

test('an interrupted write is recovered from the journal on ensure or the first read/write', (t) => {
  for (const phase of ['prepared', 'applying', 'displaced', 'applied']) {
    const { env, store: base } = fresh(t)
    base.ensure()
    okWrite(base, [
      { action: 'create', path: 'a.md', content: `old-a-${phase}` },
      { action: 'create', path: 'keep.md', content: `keep-${phase}` },
    ])
    const baseIndex = base.readIndex()
    const crashStore = openStore(env, { crashAt: current => current === phase })
    assert.throws(
      () => crashStore.write({
        operations: [
          { action: 'replace', path: 'a.md', content: `new-a-${phase}` },
          { action: 'create', path: 'b.md', content: 'new-b' },
          { action: 'setMeta', path: 'interests.md', description: 'changed metadata' },
        ],
      }),
      error => error && error.name === 'CrashSignal',
      `crash at ${phase}`,
    )
    const pending = journalEntries(crashStore)
    assert.equal(pending.length, 1, `journal should remain after crash at ${phase}`)

    let summary
    if (phase === 'prepared') {
      summary = openStore(env).ensure()
    } else if (phase === 'applying') {
      const reader = openStore(env)
      const a = reader.readActive('a.md')
      assert.equal(a.ok, true)
      assert.equal(a.content, `old-a-${phase}`)
      summary = reader.summary()
    } else if (phase === 'displaced') {
      const reader = openStore(env)
      const a = reader.recall({ path: 'a.md' })
      assert.equal(a.ok, true)
      assert.equal(a.content, `old-a-${phase}`)
      summary = reader.summary()
    } else {
      const reader = openStore(env)
      okWrite(reader, [{ action: 'create', path: 'after-recovery.md', content: 'after' }])
      assert.equal(reader.readActive('after-recovery.md').content, 'after')
      summary = reader.summary()
    }
    assert.equal(summary.roots.length, 9)

    const reader = openStore(env)
    assert.equal(reader.readActive('a.md').content, `old-a-${phase}`, phase)
    assert.equal(reader.readActive('b.md').error, 'not_found', phase)
    assert.equal(reader.readActive('interests.md').description, DEFAULT_DESCRIPTION, phase)
    assert.equal(reader.readActive('keep.md').content, `keep-${phase}`, phase)
    assert.equal(reader.readIndex(), baseIndex, phase)
    assert.deepEqual(journalEntries(reader), [], phase)
  }
})

test('a crash after the committed marker keeps the new tree and only cleans the journal', (t) => {
  const { env, store: base } = fresh(t)
  base.ensure()
  okWrite(base, [{ action: 'create', path: 'a.md', content: 'old' }])
  const crashStore = openStore(env, { crashAt: phase => phase === 'committed' })
  assert.throws(
    () => crashStore.write({
      operations: [
        { action: 'replace', path: 'a.md', content: 'new' },
        { action: 'create', path: 'b.md', content: 'new-b' },
        { action: 'setMeta', path: 'interests.md', description: 'committed metadata' },
      ],
    }),
    error => error && error.name === 'CrashSignal',
  )
  assert.equal(journalEntries(crashStore).length, 1)
  const reader = openStore(env)
  const summary = reader.ensure()
  assert.equal(reader.readActive('a.md').content, 'new')
  assert.equal(reader.readActive('b.md').content, 'new-b')
  assert.equal(reader.readActive('interests.md').description, 'committed metadata')
  assert.ok(summary.index.includes('committed metadata'))
  assert.deepEqual(journalEntries(reader), [])
})

test('storage failures during apply roll back to the previous tree and leave no journal behind', (t) => {
  for (const phase of ['prepared', 'applying', 'displaced', 'applied']) {
    const { env, store: base } = fresh(t)
    base.ensure()
    okWrite(base, [
      { action: 'create', path: 'a.md', content: 'old-a' },
      { action: 'create', path: 'keep.md', content: 'keep' },
    ])
    const beforeFiles = activeDiskFiles(base)
    const beforeIndex = base.readIndex()
    const failingStore = openStore(env, { failAt: current => current === phase })
    const result = failingStore.write({
      operations: [
        { action: 'replace', path: 'a.md', content: 'new-a' },
        { action: 'create', path: 'b.md', content: 'new-b' },
        { action: 'setMeta', path: 'interests.md', description: 'changed metadata' },
      ],
    })
    assert.equal(result.ok, false, phase)
    assert.equal(result.error, 'internal', phase)
    assert.deepEqual(journalEntries(failingStore), [], phase)

    const reader = openStore(env)
    assert.equal(reader.readActive('a.md').content, 'old-a', phase)
    assert.equal(reader.readActive('b.md').error, 'not_found', phase)
    assert.equal(reader.readActive('interests.md').description, DEFAULT_DESCRIPTION, phase)
    assert.equal(reader.readActive('keep.md').content, 'keep', phase)
    assert.deepEqual(activeDiskFiles(reader), beforeFiles, phase)
    assert.equal(reader.readIndex(), beforeIndex, phase)
  }
})

test('orphaned partial journal entries without a manifest are cleaned without touching active memory', (t) => {
  const { store } = fresh(t)
  store.ensure()
  okWrite(store, [{ action: 'create', path: 'a.md', content: 'intact' }])
  const before = activeDiskFiles(store)
  const orphan = path.join(store.journalRoot, 'orphan-partial')
  mkdirSync(path.join(orphan, 'stage', 'partial'), { recursive: true })
  writeFileSync(path.join(orphan, 'stage', 'partial', 'file.md'), 'half-written')
  writeFileSync(path.join(orphan, 'manifest.json'), '{not valid json')

  const reader = openStore(store.env)
  const summary = reader.ensure()
  assert.equal(summary.roots.length, 9)
  assert.equal(reader.readActive('a.md').content, 'intact')
  assert.deepEqual(activeDiskFiles(reader), before)
  assert.deepEqual(journalEntries(reader), [])
})

// ---------------------------------------------------------------------------
// Symlinks and Windows junctions

test('junctions and symbolic links are rejected, never followed, and never leak or modify outside content', (t) => {
  const { base, env, store } = fresh(t)
  store.ensure()
  okWrite(store, [{ action: 'create', path: 'notes/a.md', content: 'active piano notes' }])
  const outside = path.join(base, 'outside')
  mkdirSync(path.join(outside, 'nested'), { recursive: true })
  writeFileSync(path.join(outside, 'secret.md'), 'OUTSIDE_SECRET_PHRASE')
  writeFileSync(path.join(outside, 'victim.md'), 'DO-NOT-DELETE')
  const linkKind = process.platform === 'win32' ? 'junction' : 'dir'
  const link = path.join(store.root, 'escape')
  const linkError = tryLink(outside, link, linkKind)
  if (linkError) {
    t.skip(`directory links are not available on this host: ${linkError}`)
    return
  }
  const stat = lstatSync(link)
  assert.equal(stat.isSymbolicLink(), true)
  const dirent = readdirSync(store.root, { withFileTypes: true }).find(entry => entry.name === 'escape')
  assert.ok(dirent)
  assert.equal(dirent.isSymbolicLink(), true)
  const activeBefore = activeDiskFiles(store)

  // Reads report the link instead of following it.
  for (const input of ['escape/secret.md', 'escape/victim.md', 'escape/nested/secret.md']) {
    const direct = store.readActive(input)
    assert.equal(direct.ok, false, input)
    assert.equal(direct.error, 'invalid_path', input)
    assert.equal(direct.details.reason, 'symlink', input)
    const recalled = store.recall({ path: input })
    assert.equal(recalled.ok, false, input)
    assert.equal(recalled.error, 'invalid_path', input)
  }

  // Search and summary skip the link; no outside content leaks.
  const secretSearch = store.recall({ query: 'OUTSIDE_SECRET_PHRASE' })
  assert.equal(secretSearch.ok, true)
  assert.deepEqual(secretSearch.results, [])
  assert.deepEqual(store.recall({ query: 'DO-NOT-DELETE' }).results, [])
  const piano = store.recall({ query: 'piano' })
  assert.equal(piano.ok, true)
  assert.deepEqual(piano.results.map(item => item.path), ['notes/a.md'])
  assert.equal(store.summary().roots.length, 9)
  assert.equal(store.readIndex().includes('OUTSIDE_SECRET'), false)

  // Any write sees the link and refuses the whole batch; nothing outside is touched.
  const writeFailure = store.write({
    operations: [
      { action: 'create', path: 'escape/pwn.md', content: 'pwn' },
      { action: 'create', path: 'unrelated-ok.md', content: 'x' },
    ],
  })
  assert.equal(writeFailure.ok, false)
  assert.equal(writeFailure.error, 'invalid_path')
  assert.equal(writeFailure.details.reason, 'symlink')
  assert.equal(existsSync(path.join(outside, 'pwn.md')), false)
  assert.equal(store.readActive('unrelated-ok.md').error, 'not_found')
  assert.deepEqual(activeDiskFiles(store), activeBefore)

  for (const operations of [
    [{ action: 'delete', path: 'escape' }],
    [{ action: 'delete', path: 'escape/secret.md' }],
    [{ action: 'move', from: 'escape', to: 'renamed-escape' }],
    [{ action: 'move', from: 'escape/secret.md', to: 'stolen.md' }],
    [{ action: 'replace', path: 'escape/secret.md', content: 'overwrite' }],
    [{ action: 'patch', path: 'escape/secret.md', oldText: 'OUTSIDE', newText: 'X' }],
    [{ action: 'append', path: 'escape/secret.md', text: 'X' }],
    [{ action: 'setMeta', path: 'escape/secret.md', name: 'meta' }],
  ]) {
    const failure = store.write({ operations })
    assert.equal(failure.ok, false, JSON.stringify(operations))
    assert.equal(failure.error, 'invalid_path', JSON.stringify(operations))
    assert.equal(failure.details.reason, 'symlink', JSON.stringify(operations))
  }
  assert.equal(readFileSync(path.join(outside, 'secret.md'), 'utf8'), 'OUTSIDE_SECRET_PHRASE')
  assert.equal(readFileSync(path.join(outside, 'victim.md'), 'utf8'), 'DO-NOT-DELETE')
  assert.deepEqual(readdirSync(outside).sort(), ['nested', 'secret.md', 'victim.md'])
  assert.deepEqual(journalEntries(store), [])

  // Once the link is removed the store works normally again.
  rmSync(link, { recursive: true, force: true })
  assert.equal(store.readActive('notes/a.md').content, 'active piano notes')
  okWrite(store, [{ action: 'create', path: 'after-link.md', content: 'works' }])
  assert.equal(store.readActive('after-link.md').content, 'works')

  // A link nested inside an active child directory is rejected too.
  const nestedLink = path.join(store.root, 'notes', 'escape2')
  const nestedError = tryLink(outside, nestedLink, linkKind)
  if (!nestedError) {
    assert.equal(store.readActive('notes/escape2/secret.md').error, 'invalid_path')
    const nestedWrite = store.write({ operations: [{ action: 'create', path: 'notes/escape2/pwn.md', content: 'pwn' }] })
    assert.equal(nestedWrite.ok, false)
    assert.equal(nestedWrite.error, 'invalid_path')
    assert.equal(existsSync(path.join(outside, 'pwn.md')), false)
    rmSync(nestedLink, { recursive: true, force: true })
  }

  // A junction whose own name ends with .md is also treated as a link, not content.
  const mdLink = path.join(store.root, 'linked.md')
  const mdLinkError = tryLink(outside, mdLink, linkKind)
  if (!mdLinkError) {
    const direct = store.readActive('linked.md')
    assert.equal(direct.ok, false)
    assert.equal(direct.error, 'invalid_path')
    assert.equal(direct.details.reason, 'symlink')
    assert.deepEqual(store.recall({ query: 'OUTSIDE_SECRET_PHRASE' }).results, [])
    assert.equal(store.write({ operations: [{ action: 'replace', path: 'linked.md', content: 'x' }] }).error, 'invalid_path')
    assert.equal(store.write({ operations: [{ action: 'create', path: 'fine.md', content: 'fine' }] }).error, 'invalid_path')
    rmSync(mdLink, { recursive: true, force: true })
    okWrite(store, [{ action: 'create', path: 'fine.md', content: 'fine' }])
    assert.equal(store.readActive('fine.md').content, 'fine')
  } else {
    t.diagnostic(`could not create a .md junction: ${mdLinkError}`)
  }

  // File symlinks need extra privileges on Windows; exercise them whenever the host allows it.
  const fileLink = path.join(store.root, 'file-link.md')
  const fileLinkError = tryLink(path.join(outside, 'secret.md'), fileLink, 'file')
  if (!fileLinkError) {
    const direct = store.readActive('file-link.md')
    assert.equal(direct.ok, false)
    assert.equal(direct.error, 'invalid_path')
    assert.equal(direct.details.reason, 'symlink')
    assert.deepEqual(store.recall({ query: 'OUTSIDE_SECRET_PHRASE' }).results, [])
    const writeFailure = store.write({ operations: [{ action: 'delete', path: 'file-link.md' }] })
    assert.equal(writeFailure.error, 'invalid_path')
    assert.equal(readFileSync(path.join(outside, 'secret.md'), 'utf8'), 'OUTSIDE_SECRET_PHRASE')
    assert.equal(existsSync(fileLink), true)
    rmSync(fileLink, { force: true })
  } else {
    t.diagnostic(`file symlinks unavailable on this host: ${fileLinkError}`)
  }
  assert.equal(memoryFilesDirectory(env), store.root)
})

test('clearAll removes a junction itself without deleting the outside target', (t) => {
  const { base, store } = fresh(t)
  store.ensure()
  okWrite(store, [{ action: 'create', path: 'keep.md', content: 'x' }])
  const outside = path.join(base, 'outside-clear')
  mkdirSync(outside)
  writeFileSync(path.join(outside, 'precious.md'), 'PRECIOUS-OUTSIDE-DATA')
  const link = path.join(store.root, 'escape')
  const linkError = tryLink(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
  if (linkError) {
    t.skip(`directory links are not available on this host: ${linkError}`)
    return
  }
  const result = store.clearAll()
  assert.deepEqual(result, { ok: true })
  assert.equal(existsSync(path.join(outside, 'precious.md')), true)
  assert.equal(readFileSync(path.join(outside, 'precious.md'), 'utf8'), 'PRECIOUS-OUTSIDE-DATA')
  assert.equal(existsSync(link), false)
  assert.equal(store.recall({ path: 'escape/precious.md' }).ok, false)
  assert.equal(store.summary().totalChars, 0)
  assert.deepEqual(journalEntries(store), [])
})
