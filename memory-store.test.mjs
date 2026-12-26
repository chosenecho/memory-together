import test from 'node:test'
import assert from 'node:assert/strict'
import {
  existsSync,
  lstatSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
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
  indexFromFiles,
  unknownIndex,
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
      const rel = relativeDir ? `${relativeDir}/${entry.name}` : entry.name
      const absolute = path.join(absoluteDir, entry.name)
      if (entry.isDirectory()) walk(absolute, rel)
      else if (entry.isFile()) files[rel] = readFileSync(absolute, 'utf8')
    }
  }
  walk(store.root, '')
  return files
}

function removeDirectoryLink(link) {
  if (process.platform === 'win32') rmdirSync(link)
  else unlinkSync(link)
}

function tryLink(target, link, kind) {
  try {
    symlinkSync(target, link, kind)
    return null
  } catch (error) {
    if (!['EPERM','EACCES','ENOSYS','ENOTSUP'].includes(error.code)) throw error
    return error.code
  }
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
    assert.equal(root.description, '')
    assert.equal(Object.isFrozen(root), true)
  }
  assert.equal(Object.isFrozen(ROOTS), true)
  assert.equal(DEFAULT_DESCRIPTION, '')
  assert.deepEqual({ ...LIMITS }, {
    name: 60,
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

test('ensure creates nine root templates and a dynamic description-only index', (t) => {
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
  assert.ok(!summary.index.includes(' — '))

  const memoryDir = path.join(store.dataDir, 'memory')
  assert.deepEqual(
    readdirSync(memoryDir).sort(),
    ROOTS.map(root => root.path).sort(),
  )
  assert.equal(lstatSync(store.journalRoot).isDirectory(), true)
  for (const root of ROOTS) {
    const raw = readFileSync(path.join(memoryDir, root.path), 'utf8')
    assert.equal(raw, '')
  }
  assert.deepEqual(readdirSync(store.journalRoot), [])
})

test('ensure is idempotent and keeps missing topics missing', (t) => {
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

  // The dynamic index still matches the current metadata without touching content.
  const rebuilt = store.readIndex()
  assert.equal(rebuilt, before.index)

  const ensured = store.ensure()
  assert.equal(ensured.index, before.index)

  // Existing libraries retain the missing state.
  rmSync(path.join(store.root, 'ability.md'))
  store.ensure()
  const recreated = store.recall({ path: 'ability.md' })
  assert.equal(recreated.ok, false)
  assert.equal(store.summary().roots.find(r => r.path === 'ability.md').issue, 'missing')
  assert.match(store.readIndex(), /Knowledge and abilities/)
  assert.equal(store.snapshotFiles().files.some(f => f.path === 'ability.md'), false)
  assert.equal(store.recall({ path: 'interests.md' }).content, 'My body')
  assert.equal(store.recall({ path: 'notes/a.md' }).content, 'child')
  assert.equal(isMemoryEnabled(env), true)
})

test('the generated index changes with root metadata, excludes bodies and child files, and round-trips single-line Markdown', (t) => {
  const { store } = fresh(t)
  store.ensure()
  const trickyName = 'A "quoted" \\ title 第二行'
  const trickyDescription = 'Line "one" with a backslash \\ and quotes'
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
  assert.equal(raw, '# ' + trickyName + '\n\n> ' + trickyDescription + '\n\nBODY-ONLY-SECRET piano')

  // Delete and rebuild the index from changed metadata.
  okWrite(store, [{ action: 'setMeta', path: 'relations.md', description: 'Updated description' }])
  const rebuilt = store.recall()
  assert.equal(rebuilt.ok, true)
  assert.equal(rebuilt.content.includes('Updated description'), true)
  assert.equal(rebuilt.content.includes('Family and close friends'), false)
  assert.equal(rebuilt.content, store.readIndex())
})

test('expanding root bodies and child files leaves the fixed nine-topic index text and size unchanged', (t) => {
  const { store } = fresh(t)
  store.ensure()
  const fixedRoots = ROOTS.map((root, index) => ({
    path: root.path,
    name: root.name,
    description: `Fixed summary ${index + 1}.`,
  }))
  okWrite(store, fixedRoots.map(root => ({ action: 'setMeta', ...root })))

  okWrite(store, ROOTS.slice(0, 6).map(root => ({
    action: 'create', path: root.path.slice(0, -3) + '/seed.md', content: 'seed',
  })))
  const beforeIndex = store.readIndex()
  const beforeCodePoints = [...beforeIndex].length
  const beforeBytes = Buffer.byteLength(beforeIndex, 'utf8')
  assert.equal(store.summary().index, beforeIndex)
  for (const root of fixedRoots) {
    assert.ok(beforeIndex.replaceAll(" [Linked notes]", "").includes(`[${root.name}](${root.path}) — ${root.description}`))
  }

  const childFiles = ROOTS.slice(0, 6).flatMap((root, index) => (
    ['a', 'b'].map(suffix => ({
      path: `${root.path.slice(0, -3)}/detail/${String(index).padStart(2, '0')}-${suffix}.md`,
      content: `CHILD_BODY_SENTINEL_${index}_${suffix} ${LONG('子', 400)}`,
    }))
  ))
  okWrite(store, [
    ...fixedRoots.map((root, index) => ({
      action: 'replace',
      path: root.path,
      content: `ROOT_BODY_SENTINEL_${index} ${LONG('记', 2000)}`,
    })),
    ...childFiles.map(file => ({ action: 'create', ...file })),
  ])

  const afterIndex = store.readIndex()
  assert.equal(afterIndex, beforeIndex)
  assert.equal(store.summary().index, beforeIndex)
  assert.equal([...afterIndex].length, beforeCodePoints)
  assert.equal(Buffer.byteLength(afterIndex, 'utf8'), beforeBytes)
  assert.equal(afterIndex.includes('ROOT_BODY_SENTINEL_'), false)
  assert.equal(afterIndex.includes('CHILD_BODY_SENTINEL_'), false)
  for (const file of childFiles) assert.equal(afterIndex.includes(file.path), false)
  assert.deepEqual(store.summary().roots, fixedRoots)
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
    root.description.length + [...'# Timeline\nBorn in a small town.'].length + [...'Child content\nsecond line'].length,
  )
  okWrite(store, [{ action: 'append', path: 'notes/first.md', text: '\nthird line' }])
  const changed = store.readActive('notes/first.md')
  assert.equal(changed.content, 'Child content\nsecond line\nthird line')
  assert.notEqual(changed.version, child.version)
  assert.equal(store.readActive('history.md').version, root.version)

  // Title and summary are displayed separately.
  const raw = readFileSync(path.join(store.root, 'history.md'), 'utf8')
  assert.ok(raw.startsWith('# History\n\n> Important experiences\n\n# Timeline\n'))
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

test('readActive rejects missing, reserved, protected, hidden, escaping and malformed paths', (t) => {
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
  expectError('notes/missing.MD', 'not_found')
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

  okWrite(store, [{ action: 'delete', path: 'notes/a.md' }])
  expectError('notes/a.md', 'not_found')
  // Nothing escaped the data directory.
  assert.deepEqual(readdirSync(base).sort(), outsideBefore)
})

// ---------------------------------------------------------------------------
// recall: index, path pagination, cursors

test('recall with no arguments returns a dynamic index', (t) => {
  const { store } = fresh(t)
  store.ensure()
  const result = store.recall()
  assert.equal(result.ok, true)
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
  assert.equal(store.readActive('journal/day.md').content, 'first entry')
  failedWrite(store, [{ action: 'create', path: 'journal/day.md', content: 'again' }], 'conflict')
  failedWrite(store, [{ action: 'create', path: 'journal/day.md/child.md', content: 'under a file' }], 'conflict')

  // protected targets for create
  let failure = failedWrite(store, [{ action: 'create', path: 'interests.md', content: 'x' }], 'invalid_path')
  assert.equal(failure.details.reason, 'protected_root')
  failure = failedWrite(store, [{ action: 'create', path: 'MEMORY.md', content: 'x' }], 'invalid_path')
  assert.equal(failure.details.reason, 'read_only_index')
  assert.equal(failure.details.reason, 'read_only_index')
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

  // Moving a file out of a directory keeps the (now empty) parent directory.
  okWrite(store, [{ action: 'move', from: 'work/renamed/a.md', to: 'a-moved.md' }])
  assert.equal(store.readActive('a-moved.md').content, 'A')
  assert.equal(existsSync(path.join(store.root, 'work', 'renamed')), true)

  // Case-insensitive collisions are rejected consistently.
  failedWrite(store, [{ action: 'create', path: 'A-MOVED.md', content: 'x' }], 'conflict')
  failedWrite(store, [{ action: 'move', from: 'a-moved.md', to: 'A-MOVED.md' }], 'conflict')
})

test('write delete permanently removes files and directories', (t) => {
  const { store } = fresh(t)
  store.ensure()
  okWrite(store, [{ action: 'create', path: 'notes/a.md', content: 'gone' }, { action: 'create', path: 'notes/b.md', content: 'gone too' }])
  const result = store.write({ operations: [{ action: 'delete', path: 'notes' }] })
  assert.equal(result.ok, true)
  assert.equal(store.readActive('notes/a.md').ok, false)
})

test('multi-file writes commit atomically, allow links to new files, and roll back completely on validation failures', (t) => {
  const { store } = fresh(t)
  store.ensure()
  okWrite(store, [
    { action: 'replace', path: 'interests.md', content: 'Base interests' },
    { action: 'create', path: 'notes/a.md', content: 'A note' },
  ])
  const snapshot = () => ({ files: activeDiskFiles(store), index: store.readIndex() })
  const expectUnchanged = (before) => {
    assert.deepEqual(activeDiskFiles(store), before.files)
    assert.equal(store.readIndex(), before.index)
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

    for (const target of ['../outside.md', 'notes/../../outside.md', 'MEMORY.md', 'docs/missing.md', 'bad\\target.md']) {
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

  // Summaries share the existing content limits with the body.
  for (const length of [200, 201, 900]) {
    const description = '😀'.repeat(length)
    okWrite(store, [{ action: 'replace', path: 'values.md', content: 'kept', description }])
    assert.equal(store.readActive('values.md').description, description)
    assert.ok(store.readIndex().includes(description))
  }
  before = baseSnapshot()
  failure = failedWrite(store, [
    { action: 'create', path: 'good.md', content: 'good' },
    { action: 'setMeta', path: 'values.md', description: 'd'.repeat(LIMITS.file - 3) },
  ], 'file_too_long')
  assert.equal(failure.details.length, LIMITS.file + 1)
  assert.deepEqual(baseSnapshot(), before)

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

  // Exactly 500,000 is accepted: 15 × 32,000 + 20,000.
  const exactTotal = Array.from({ length: 16 }, (_, index) => ({
    action: 'create',
    path: `exact/big-${index}.md`,
    content: 't'.repeat(index === 15 ? 20000 : LIMITS.file),
  }))
  okWrite(store, exactTotal)
  assert.equal(store.summary().totalChars, LIMITS.total)
  failedWrite(store, [{ action: 'setMeta', path: 'values.md', description: 'x' }], 'total_too_long')
  // One more character crosses the limit and rolls back.
  before = baseSnapshot()
  failure = failedWrite(store, [
    { action: 'create', path: 'exact/one-more.md', content: 'x' },
    { action: 'append', path: 'exact/big-15.md', text: 'x' },
  ], 'total_too_long')
  assert.equal(failure.details.length, LIMITS.total + 2)
  assert.deepEqual(baseSnapshot(), before)
})

test('maximum-length titles and summaries fit without exposing bodies', (t) => {
  const {env, store} = fresh(t)
  store.ensure()
  for (const root of ROOTS) {
    writeFileSync(path.join(store.root, root.path), '# ' + '🌍'.repeat(60) + '\n\n> ' + '文'.repeat(200) + '\n\nhidden')
  }
  const index = store.readIndex()
  assert.ok([...index].length <= LIMITS.index)
  assert.equal(index.match(/文{200}/g).length, 9)
  assert.doesNotMatch(index, /hidden/)
  assert.equal(memoryFilesDirectory(env), store.root)
})

// ---------------------------------------------------------------------------
// Archive, restore, remove and clear





test('clearAll removes active content, reinitialises nine empty roots and preserves the memory switch', (t) => {
  const { env, store } = fresh(t)
  store.ensure()
  okWrite(store, [
    { action: 'replace', path: 'interests.md', content: 'REMEMBER-ME-BODY piano', description: 'REMEMBER-ME-DESC' },
    { action: 'create', path: 'notes/secret.md', content: 'REMEMBER-ME-CHILD' },
    { action: 'create', path: 'notes/deleted.md', content: 'REMEMBER-ME-ARCHIVED' },
  ])
  okWrite(store, [{ action: 'delete', path: 'notes/deleted.md' }])
  assert.equal(setMemoryEnabled(false, env), false)
  assert.equal(isMemoryEnabled(env), false)

  const result = store.clearAll()
  assert.deepEqual(result, { ok: true })
  const summary = store.summary()
  assert.equal(summary.totalChars, 0)
  assert.deepEqual(summary.roots, ROOTS.map(root => ({ path: root.path, name: root.name, description: root.description })))
  assert.equal(store.recall({ query: 'REMEMBER-ME' }).results.length, 0)
  assert.equal(store.recall({ path: 'notes/secret.md' }).error, 'not_found')
  assert.equal(store.recall({ path: 'notes/deleted.md' }).error, 'not_found')
  assert.equal(store.recall().content.includes('REMEMBER-ME'), false)
  assert.equal(isMemoryEnabled(env), false)
  assert.deepEqual(JSON.parse(readFileSync(memoryStatePath(env), 'utf8')), { enabled: false })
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

  // Invalid settings must never re-enable memory.
  writeFileSync(statePath, '{broken json', 'utf8')
  assert.equal(isMemoryEnabled(env), false)
  writeFileSync(statePath, JSON.stringify({ enabled: 'off' }), 'utf8')
  assert.equal(isMemoryEnabled(env), false)
  writeFileSync(statePath, JSON.stringify({ enabled: 0 }), 'utf8')
  assert.equal(isMemoryEnabled(env), false)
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

function assertLinkRejected(result) {
  assert.equal(result.ok, false)
  assert.equal(result.error, 'invalid_path')
  assert.equal(result.details.reason, 'symlink')
}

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
  // Check the fixture independently of lstat, which can report a Windows
  // junction as its target on the Node release bundled with DSH alpha.2.
  assert.equal(realpathSync.native(link), realpathSync.native(outside))
  const dirent = readdirSync(store.root, { withFileTypes: true }).find(entry => entry.name === 'escape')
  assert.ok(dirent)
  assert.equal(dirent.isSymbolicLink(), true)
  const activeBefore = activeDiskFiles(store)

  // Reads report the link instead of following it.
  for (const input of ['escape/secret.md', 'escape/victim.md', 'escape/nested/secret.md']) {
    const direct = store.readActive(input)
    assert.equal(direct.ok, false, input)
    assertLinkRejected(direct)
    const recalled = store.recall({ path: input })
    assert.equal(recalled.ok, false, input)
    assertLinkRejected(recalled)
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
  assertLinkRejected(writeFailure)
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
    assertLinkRejected(failure)
  }
  assert.equal(readFileSync(path.join(outside, 'secret.md'), 'utf8'), 'OUTSIDE_SECRET_PHRASE')
  assert.equal(readFileSync(path.join(outside, 'victim.md'), 'utf8'), 'DO-NOT-DELETE')
  assert.deepEqual(readdirSync(outside).sort(), ['nested', 'secret.md', 'victim.md'])
  assert.deepEqual(journalEntries(store), [])

  // Once the link is removed the store works normally again.
  removeDirectoryLink(link)
  assert.equal(store.readActive('notes/a.md').content, 'active piano notes')
  okWrite(store, [{ action: 'create', path: 'after-link.md', content: 'works' }])
  assert.equal(store.readActive('after-link.md').content, 'works')

  // A link nested inside an active child directory is rejected too.
  const nestedLink = path.join(store.root, 'notes', 'escape2')
  const nestedError = tryLink(outside, nestedLink, linkKind)
  if (!nestedError) {
    assertLinkRejected(store.readActive('notes/escape2/secret.md'))
    const nestedWrite = store.write({ operations: [{ action: 'create', path: 'notes/escape2/pwn.md', content: 'pwn' }] })
    assert.equal(nestedWrite.ok, false)
    assertLinkRejected(nestedWrite)
    assert.equal(existsSync(path.join(outside, 'pwn.md')), false)
    removeDirectoryLink(nestedLink)
  }

  // A junction whose own name ends with .md is also treated as a link, not content.
  const mdLink = path.join(store.root, 'linked.md')
  const mdLinkError = tryLink(outside, mdLink, linkKind)
  if (!mdLinkError) {
    const direct = store.readActive('linked.md')
    assert.equal(direct.ok, false)
    assertLinkRejected(direct)
    assert.deepEqual(store.recall({ query: 'OUTSIDE_SECRET_PHRASE' }).results, [])
    assertLinkRejected(store.write({ operations: [{ action: 'replace', path: 'linked.md', content: 'x' }] }))
    assertLinkRejected(store.write({ operations: [{ action: 'create', path: 'fine.md', content: 'fine' }] }))
    removeDirectoryLink(mdLink)
    okWrite(store, [{ action: 'create', path: 'fine.md', content: 'fine' }])
    assert.equal(store.readActive('fine.md').content, 'fine')
  } else {
    assert.fail(`could not create a .md junction: ${mdLinkError}`)
  }

  assert.equal(memoryFilesDirectory(env), store.root)
})

test('file symlink cannot be read, indexed, captured or overwritten', t => {
  const { base, env, store } = fresh(t)
  store.ensure()
  const outside = path.join(base, 'outside')
  mkdirSync(outside)
  writeFileSync(path.join(outside, 'secret.md'), 'OUTSIDE_SECRET_PHRASE')
  // File symlinks need extra privileges on Windows; exercise them whenever the host allows it.
  const fileLink = path.join(store.root, 'file-link.md')
  const fileLinkError = tryLink(path.join(outside, 'secret.md'), fileLink, 'file')
  if (!fileLinkError) {
    for (const recovery of [false, true]) assertLinkRejected(store.snapshotFiles({ recovery }))
    const direct = store.readActive('file-link.md')
    assert.equal(direct.ok, false)
    assertLinkRejected(direct)
    assert.deepEqual(store.recall({ query: 'OUTSIDE_SECRET_PHRASE' }).results, [])
    assertLinkRejected(store.recall({ path: 'file-link.md' }))
    for (const operation of [
      { action: 'delete', path: 'file-link.md' },
      { action: 'replace', path: 'file-link.md', content: 'overwrite' },
    ]) assertLinkRejected(store.write({ operations: [operation] }))
    assert.equal(readFileSync(path.join(outside, 'secret.md'), 'utf8'), 'OUTSIDE_SECRET_PHRASE')
    assert.equal(lstatSync(fileLink).isSymbolicLink(), true)
    rmSync(fileLink, { force: true })
    assert.equal(store.snapshotFiles().ok, true)
  } else {
    t.skip(`file symlinks unavailable on this host: ${fileLinkError}`)
  }
  assert.equal(memoryFilesDirectory(env), store.root)
})

test('a linked memory root cannot be used to seed, read or clear another directory', t => {
  const { base, store } = fresh(t)
  mkdirSync(store.dataDir, { recursive: true })
  const outside = path.join(base, 'outside-root')
  mkdirSync(outside)
  writeFileSync(path.join(outside, 'notes.md'), 'untouched')
  const error = tryLink(outside, store.root, process.platform === 'win32' ? 'junction' : 'dir')
  assert.equal(error, null)
  try {
    assert.throws(() => store.ensure(), { code: 'invalid_path' })
    assert.equal(store.readActive('notes.md').ok, false)
    assert.equal(store.clearAll().ok, true)
    assert.notEqual(realpathSync.native(store.root), realpathSync.native(outside))
    assert.equal(store.readActive('notes.md').ok, false)
    assert.deepEqual(readdirSync(outside), ['notes.md'])
    assert.equal(readFileSync(path.join(outside, 'notes.md'), 'utf8'), 'untouched')
  } finally {
    const root = readdirSync(store.dataDir, { withFileTypes: true })
      .find(entry => entry.name === path.basename(store.root))
    if (root?.isSymbolicLink()) removeDirectoryLink(store.root)
  }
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


test('new dynamic index is never persisted and external root edits are immediately visible', (t) => {
  const { env, store } = fresh(t)
  store.ensure()
  const memory = memoryFilesDirectory(env)
  assert.equal(existsSync(path.join(memory, 'MEMORY.md')), false)
  const root = path.join(memory, 'values.md')
  writeFileSync(root, '> Edited outside')
  assert.match(store.readIndex(), /Edited outside/)
})

test('two stores share one DSH_HOME and different DSH_HOME values stay isolated', (t) => {
  const base = mkdtempSync(path.join(tmpdir(), 'memory-together-shared-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const envA = { DSH_HOME: path.join(base, 'a') }
  const envB = { DSH_HOME: path.join(base, 'b') }
  const first = new MemoryStore({ env: envA })
  const second = new MemoryStore({ env: envA })
  const isolated = new MemoryStore({ env: envB })
  first.ensure(); second.ensure(); isolated.ensure()
  okWrite(first, [{ action: 'create', path: 'shared.md', content: 'visible' }])
  assert.equal(second.recall({ path: 'shared.md' }).content, 'visible')
  assert.equal(isolated.recall({ path: 'shared.md' }).ok, false)
})

test('snapshotFiles and restoreFiles round-trip roots and remove absent child files atomically', (t) => {
  const { store } = fresh(t)
  store.ensure()
  okWrite(store, [
    { action: 'setMeta', path: 'values.md', name: 'Custom values', description: 'Kept metadata' },
    { action: 'replace', path: 'values.md', content: 'body' },
    { action: 'create', path: 'notes/keep.md', content: 'keep' },
    { action: 'create', path: 'notes/remove.md', content: 'remove' },
  ])
  const snapshot = store.snapshotFiles()
  assert.equal(snapshot.ok, true)
  assert.deepEqual(snapshot.files.map(file => file.path), [...snapshot.files].map(file => file.path).sort())
  assert.equal(snapshot.files.some(file => file.path === 'MEMORY.md'), false)
  assert.equal(store.restoreFiles(snapshot.files.filter(file => file.path !== 'notes/remove.md')).ok, true)
  assert.equal(store.readActive('notes/remove.md').ok, false)
  assert.equal(store.readActive('notes/keep.md').content, 'keep')
  assert.equal(store.readActive('values.md').name, 'Custom values')
  assert.equal(store.readActive('values.md').description, 'Kept metadata')
})

test('restoreFile changes only its target and accepts plain text', (t) => {
  const { store } = fresh(t)
  store.ensure()
  okWrite(store, [{ action: 'setMeta', path: 'identity.md', name: 'Original', description: 'Description' }, { action: 'create', path: 'a.md', content: 'A' }])
  const before = store.snapshotFiles().files
  assert.deepEqual(store.restoreFile('a.md', 'B'), { ok: true, path: 'a.md' })
  assert.equal(store.readActive('a.md').content, 'B')
  assert.equal(store.restoreFile('identity.md', 'plain body').ok, true)
  assert.equal(store.readActive('identity.md').content, 'plain body')
  assert.equal(store.readActive('identity.md').description, '')
  assert.equal(store.readActive('a.md').content, 'B')
  assert.equal(before.find(file => file.path === 'a.md').content, 'A')
})

test('restore APIs reject unsafe paths, links, capacity and broken links without changing the library', (t) => {
  const { store } = fresh(t)
  store.ensure()
  okWrite(store, [{ action: 'create', path: 'target.md', content: 'target' }])
  const before = store.snapshotFiles().files
  assert.equal(store.restoreFile('../escape.md', 'x').ok, false)
  assert.equal(store.restoreFile('too.md', 'x'.repeat(LIMITS.file + 1)).ok, false)
  assert.equal(store.restoreFile('broken.md', '[missing](missing.md)').ok, false)
  assert.deepEqual(store.snapshotFiles().files, before)
  assert.deepEqual(journalEntries(store), [])
})

test('snapshotFiles excludes hidden files, journal data and MEMORY.md', (t) => {
  const { store } = fresh(t)
  store.ensure()
  writeFileSync(path.join(store.root, '.hidden.md'), 'hidden', 'utf8')
  mkdirSync(path.join(store.root, '.hidden-dir'), { recursive: true })
  writeFileSync(path.join(store.root, '.hidden-dir', 'x.md'), 'hidden', 'utf8')
  mkdirSync(path.join(store.journalRoot, 'leftover'), { recursive: true })
  writeFileSync(path.join(store.journalRoot, 'leftover', 'x'), 'journal', 'utf8')
  const result = store.snapshotFiles()
  assert.equal(result.ok, true)
  assert.equal(result.files.some(file => file.path.startsWith('.')), false)
  assert.equal(result.files.some(file => file.path === 'MEMORY.md'), false)
})

test('MT-09: broken delimiter and plain Markdown never block other topics, reads or snapshots', t => {
  const {store, env} = fresh(t)
  store.ensure()
  const target = path.join(store.root, 'identity.md')
  writeFileSync(path.join(store.root, 'values.md'), '# Values\n\n> Keep old books\n\nprivate detail')
  for (const raw of ['---\nname: "Test"\ndescription: "work"\n\n到公司坐班', '到公司坐班']) {
    writeFileSync(target, raw)
    const next = openStore(env)
    const index = next.readIndex()
    assert.match(index, /Keep old books/)
    assert.doesNotMatch(index, /坐班|private detail|description:/)
    assert.equal(next.readActive('identity.md').content, raw)
    assert.equal(next.recall({query:'坐班'}).results[0].path, 'identity.md')
    const backup = next.snapshotFiles()
    assert.equal(backup.files.length, 9)
    assert.equal(backup.files.find(f => f.path === 'identity.md').content, raw)
    assert.equal(readFileSync(target, 'utf8'), raw)
  }
})

test('MT-10 classifies only verified blanks and never exposes unowned or linked bodies', t => {
  const { store } = fresh(t)
  store.ensure()
  const put = (file, text) => {
    mkdirSync(path.dirname(path.join(store.root, file)), { recursive: true })
    writeFileSync(path.join(store.root, file), text)
  }
  put('material.md', '\uFEFF# Title\r\n\r\n')
  put('relations.md', '> Summary\n\n')
  put('identity.md', '# ' + 'x'.repeat(61))
  put('history.md', '[ref](shared/a.md)')
  put('ability.md', '[ref](shared/a.md#test)')
  put('shared/a.md', '[next](./b.md)')
  put('shared/b.md', '[cycle](a.md) SECRET')
  put('activities/nested/item.md', 'SECRET')
  put('interests.md', '[lost](missing.md)')
  put('values/blank.md', '  \n')
  put('other.md', 'SECRET')
  rmSync(path.join(store.root, 'possibilities.md'))
  put('possibilities/a.md', 'SECRET')
  const summary = store.summary({ includeOccupancy: true })
  const index = indexFromFiles(store.snapshotFiles().files)
  assert.equal(index, summary.index)
  assert.equal(index, store.readIndex())
  assert.match(index, /material.md\) \[Empty\]/)
  assert.match(index, /relations.md\) — Summary/)
  assert.match(index, /identity.md\) \[Has notes\]/)
  assert.match(index, /interests.md\) \[Unknown\]/)
  assert.match(index, /possibilities.md\) \[Missing, Linked notes\]/)
  assert.equal(index.match(/Linked notes/g).length, 4)
  assert.equal(index.match(/Other notes/g).length, 1)
  assert.deepEqual(summary.roots.filter(r=>!r.hasContent).map(r=>r.path), ['material.md','values.md'])
  assert.doesNotMatch(index, /SECRET|other.md|shared|xxxx/)
  assert.equal(unknownIndex().match(/Unknown/g).length, 9)
})

test('MT-10 retains all paths under the code point limit and omits only whole summaries', () => {
  const files = ROOTS.map(({path}) => ({ path, content: '# ' + '题'.repeat(60) + '\n\n> ' + '🌍'.repeat(200) + '\n\nSECRET' }))
  const index = indexFromFiles(files)
  for (const {path} of ROOTS) assert.ok(index.includes('](' + path + ')'))
  assert.ok([...index].length <= LIMITS.index)
  assert.doesNotMatch(index, /SECRET|Empty/)
  assert.equal((index.match(/🌍/gu) ?? []).length % 200, 0)
})

test('shared index fits exactly, skips whole summaries and keeps topic order on overflow', () => {
  const render = (...summaries) => indexFromFiles(ROOTS.map(({ path }, i) => ({
    path, content: summaries[i] ? '> ' + summaries[i] : '',
  })))
  const short = 'Later topic'
  const size = LIMITS.index - [...render('x', short)].length + 1
  const long = '🌍'.repeat(size)
  const exact = render(long, short)
  assert.equal([...exact].length, LIMITS.index)
  assert.ok(exact.includes(long) && exact.indexOf(long) < exact.indexOf(short))
  const over = render(long + 'x', short)
  assert.doesNotMatch(over, /🌍/)
  assert.match(over, /material\.md\) \[Has notes\]/)
  assert.ok(over.includes(short))
  const tied = render('a'.repeat(1500), 'b'.repeat(1500), short)
  assert.ok(tied.includes('a'.repeat(1500)) && !tied.includes('bb') && tied.includes(short))
  for (const { path } of ROOTS) assert.ok(tied.includes('](' + path + ')'))
})

test('settings projection identifies explicit titles and shared notes without changing model data', t => {
  const { store } = fresh(t)
  store.ensure()
  const original = '# Material living conditions\n\n[link](free.md)'
  writeFileSync(path.join(store.root,'material.md'), original)
  writeFileSync(path.join(store.root,'history.md'), '[ref](free.md)')
  writeFileSync(path.join(store.root,'free.md'), '# Note\n\n> Summary\n\nSECRET')
  const before = store.summary()
  const view = store.summary({includeOccupancy:true,presentation:true})
  assert.equal(view.roots[0].customTitle,true)
  assert.equal(view.roots[1].customTitle,false)
  assert.deepEqual(view.notes,[{path:'free.md',name:'Note',owners:['material.md','history.md'],hasContent:true}])
  assert.equal(store.readActive('free.md',true).view.body,'SECRET')
  assert.equal(store.readActive('material.md',true).customTitle,true)
  assert.doesNotMatch(JSON.stringify(view),/SECRET/)
  assert.deepEqual(store.summary(),before)
  assert.equal(readFileSync(path.join(store.root,'material.md'),'utf8'),original)
})
