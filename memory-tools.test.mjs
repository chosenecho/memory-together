// L1 tests for the two Memory Together model tools (`memory-tools.mjs`).
//
// The DSH host packages are not installed in this folder, so
// `@deepseek-ai/dsh-tools` is replaced with an identity `defineTool`. The
// store is a fake recording every call; all business results and errors are
// plain objects owned by the fake, exactly like the real MemoryStore contract.

import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === '@deepseek-ai/dsh-tools') {
      return { shortCircuit: true, url: 'data:text/javascript,export const defineTool = x => x' }
    }
    return next(name, context)
  },
})
test.after(() => hooks.deregister())

const {
  MEMORY_TOOL_NAMES,
  RECALL_DESCRIPTION,
  WRITE_DESCRIPTION,
  createMemoryTools,
} = await import('./memory-tools.mjs')

function createFakeStore(handlers = {}) {
  const calls = { recall: [], write: [] }
  return {
    calls,
    recall(args) {
      calls.recall.push(args)
      if (handlers.recall) return handlers.recall(args)
      return { ok: true, path: 'MEMORY.md', content: '# Memory index' }
    },
    write(args) {
      calls.write.push(args)
      if (handlers.write) return handlers.write(args)
      return { ok: true, changed: [], indexUpdated: true }
    },
  }
}

const ACTIONS = ['create', 'replace', 'append', 'patch', 'setMeta', 'move', 'delete']
const OPERATION_FIELDS = [
  'action', 'path', 'from', 'to', 'content', 'text',
  'oldText', 'newText', 'replaceAll', 'name', 'description',
]
const NON_ENGLISH = /[\u3400-\u9fff]/u

test('exports exactly two memory tools, each independent with a single-text-block output', async () => {
  assert.deepEqual([...MEMORY_TOOL_NAMES], ['memory_recall', 'memory_write'])
  assert.equal(Object.isFrozen(MEMORY_TOOL_NAMES), true)
  assert.equal(typeof RECALL_DESCRIPTION, 'string')
  assert.equal(typeof WRITE_DESCRIPTION, 'string')

  const store = createFakeStore()
  const tools = createMemoryTools(store)
  assert.ok(Array.isArray(tools))
  assert.equal(tools.length, 2)
  assert.deepEqual(tools.map(tool => tool.name), ['memory_recall', 'memory_write'])
  assert.deepEqual(tools.map(tool => tool.name).sort(), [...MEMORY_TOOL_NAMES].sort())

  // Nothing besides the two model tools exists in the definitions.
  const names = new Set(tools.map(tool => tool.name))
  for (const absent of ['explore_together_recall', 'explore_together_remember', 'explore_together_memory', 'memory_organize', 'organize', 'memory_status']) {
    assert.equal(names.has(absent), false, absent)
  }

  for (const tool of tools) {
    assert.equal(tool.host, 'independent')
    assert.equal(typeof tool.execute, 'function')
    assert.equal(typeof tool.description, 'string')
    assert.ok(tool.description.length > 0)
    assert.deepEqual(tool.output.schema, { type: 'string' })
    assert.equal(typeof tool.output.render, 'function')
    const rendered = tool.output.render({}, '{"ok":true}')
    assert.equal(Array.isArray(rendered), true)
    assert.equal(rendered.length, 1)
    assert.deepEqual(rendered, [{ type: 'text', text: '{"ok":true}' }])
  }

  assert.throws(() => createMemoryTools(null), TypeError)
  assert.throws(() => createMemoryTools({ recall() {} }), TypeError)
})

test('recall schema has optional path/query/cursor strings, write schema requires operations with every action field', () => {
  const [recall, write] = createMemoryTools(createFakeStore())

  assert.deepEqual(Object.keys(recall.parameters).sort(), ['cursor', 'path', 'query'])
  for (const field of ['path', 'query', 'cursor']) {
    assert.equal(recall.parameters[field].type, 'string', field)
    assert.equal(typeof recall.parameters[field].description, 'string', field)
    assert.ok(recall.parameters[field].description.length > 0, field)
    assert.notEqual(recall.parameters[field].required, true, `${field} stays optional`)
  }
  assert.match(recall.parameters.path.description, /interests\.md/)
  assert.match(recall.parameters.path.description, /query/i)
  assert.match(recall.parameters.query.description, /path/i)
  assert.match(recall.parameters.cursor.description, /nextCursor/)

  assert.deepEqual(Object.keys(write.parameters), ['operations'])
  const operations = write.parameters.operations
  assert.equal(operations.type, 'array')
  assert.equal(operations.required, true)
  assert.equal(typeof operations.description, 'string')
  assert.ok(operations.description.length > 0)
  assert.equal(operations.items.type, 'object')
  assert.equal(operations.items.additionalProperties, false)
  assert.deepEqual(Object.keys(operations.items.properties).sort(), [...OPERATION_FIELDS].sort())
  assert.equal(operations.items.properties.action.required, true)
  assert.deepEqual(operations.items.properties.action.enum, ACTIONS)

  for (const action of ACTIONS) assert.match(operations.description, new RegExp(`\\b${action}\\b`), action)
  for (const field of OPERATION_FIELDS) {
    const schema = operations.items.properties[field]
    assert.equal(typeof schema.description, 'string', field)
    assert.ok(schema.description.length > 0, field)
    assert.equal(NON_ENGLISH.test(schema.description), false, `${field} description is English`)
  }
  assert.equal(operations.items.properties.replaceAll.type, 'boolean')
  for (const field of ['path', 'from', 'to', 'content', 'text', 'oldText', 'newText', 'name', 'description']) {
    assert.equal(operations.items.properties[field].type, 'string', field)
  }
  assert.match(operations.items.properties.content.description, /root/i)
  assert.match(operations.items.properties.content.description, /front matter/i)
  assert.match(operations.items.properties.oldText.description, /exact/i)
  assert.match(operations.items.properties.replaceAll.description, /every occurrence/i)
  assert.match(operations.items.properties.name.description, /root/i)
  assert.match(operations.items.properties.description.description, /root/i)
})

test('recall forwards path/query/cursor to store.recall only and returns its result as JSON text', async () => {
  const pathResult = {
    ok: true,
    path: 'interests/piano.md',
    content: 'Plays the piano.',
    version: 'v3',
    nextCursor: 'cursor-2',
    name: 'Piano',
    description: 'Piano notes.',
  }
  const store = createFakeStore({
    recall: args => Object.keys(args).length === 0
      ? { ok: true, path: 'MEMORY.md', content: '# Memory index' }
      : pathResult,
  })
  const [recall, write] = createMemoryTools(store)

  // No arguments: the store's index result is returned verbatim.
  const indexText = await recall.execute()
  assert.equal(typeof indexText, 'string')
  assert.deepEqual(JSON.parse(indexText), { ok: true, path: 'MEMORY.md', content: '# Memory index' })
  assert.deepEqual(store.calls.recall, [{}])

  const byPath = { path: 'interests/piano.md' }
  const pathText = await recall.execute(byPath)
  assert.deepEqual(JSON.parse(pathText), pathResult)
  assert.equal(store.calls.recall[1], byPath)

  const byQuery = { query: 'piano', cursor: 'cursor-2' }
  const queryText = await recall.execute(byQuery)
  assert.deepEqual(JSON.parse(queryText), pathResult)
  assert.equal(store.calls.recall[2], byQuery)

  // The other tool and the write side are never touched.
  assert.equal(store.calls.recall.length, 3)
  assert.equal(store.calls.write.length, 0)
  assert.equal(typeof write, 'object')

  // Render the actual result through the single text block schema.
  const blocks = recall.output.render({}, pathText)
  assert.deepEqual(blocks, [{ type: 'text', text: pathText }])

  // Non-object arguments become an empty argument object for the store to validate.
  await recall.execute(null)
  await recall.execute(['path'])
  assert.deepEqual(store.calls.recall.slice(3), [{}, {}])
  assert.equal(store.calls.write.length, 0)
})

test('recall returns store error objects and unexpected exceptions as JSON strings', async () => {
  const businessError = { ok: false, error: 'invalid_cursor', message: 'Cursor does not match this target.', details: { target: 'interests.md' } }
  const store = createFakeStore({ recall: () => businessError })
  const [recall] = createMemoryTools(store)
  const text = await recall.execute({ path: 'interests.md', cursor: 'bad' })
  assert.equal(text, JSON.stringify(businessError))
  assert.deepEqual(JSON.parse(text), businessError)

  const throwing = createMemoryTools(createFakeStore({ recall() { throw new Error('disk unavailable') } }))[0]
  const failed = await throwing.execute({ path: 'interests.md' })
  assert.equal(typeof failed, 'string')
  assert.deepEqual(JSON.parse(failed), { ok: false, error: 'unavailable', message: 'disk unavailable' })
  assert.doesNotMatch(failed, /\bat\s+\w+\s+\(/) // no stack trace

  const empty = createMemoryTools(createFakeStore({ recall: () => undefined }))[0]
  const fallback = await empty.execute()
  assert.equal(typeof fallback, 'string')
  assert.equal(JSON.parse(fallback).ok, false)
})

test('write forwards the operations array untouched to store.write and returns its result as JSON text', async () => {
  const success = { ok: true, changed: ['interests/piano.md', 'interests.md'], indexUpdated: true }
  const store = createFakeStore({ write: () => success })
  const [, write] = createMemoryTools(store)

  const operations = [
    { action: 'create', path: 'interests/piano.md', content: '# Piano\n\nPlays the piano.' },
    { action: 'replace', path: 'interests.md', content: 'Body', description: 'Updated description.' },
    { action: 'append', path: 'history.md', text: '\nMore history.' },
    { action: 'patch', path: 'identity.md', oldText: 'teacher', newText: 'engineer', replaceAll: true },
    { action: 'setMeta', path: 'values.md', name: 'Values', description: 'What matters.' },
    { action: 'move', from: 'interests/piano.md', to: 'interests/music/piano.md' },
    { action: 'delete', path: 'interests/old.md' },
  ]
  const args = { operations }
  const text = await write.execute(args)

  assert.equal(store.calls.write.length, 1)
  assert.equal(store.calls.write[0], args)
  assert.equal(store.calls.write[0].operations, operations)
  assert.deepEqual(store.calls.write[0].operations, operations)
  assert.equal(store.calls.write[0].operations.length, 7)
  assert.equal(store.calls.recall.length, 0)
  assert.equal(text, JSON.stringify(success))
  assert.deepEqual(write.output.render({}, text), [{ type: 'text', text }])

  // Missing operations is still forwarded: the store owns validation and its
  // structured error is returned unchanged.
  const invalid = { ok: false, error: 'invalid_request', message: 'operations must be a non-empty array.' }
  const rejecting = createFakeStore({ write: () => invalid })
  const [, write2] = createMemoryTools(rejecting)
  const invalidText = await write2.execute({})
  assert.equal(invalidText, JSON.stringify(invalid))
  assert.deepEqual(rejecting.calls.write, [{}])
  assert.equal(rejecting.calls.recall.length, 0)

  // Non-object arguments become an empty argument object.
  await write2.execute('not-an-object')
  assert.deepEqual(rejecting.calls.write, [{}, {}])
})

test('write returns business errors and unexpected exceptions as JSON strings', async () => {
  const businessError = {
    ok: false,
    error: 'dangling_link',
    message: 'The final tree would contain a dangling relative link: interests.md -> missing.md.',
    details: { links: [{ from: 'interests.md', to: 'missing.md' }] },
  }
  const store = createFakeStore({ write: () => businessError })
  const [, write] = createMemoryTools(store)
  const text = await write.execute({ operations: [{ action: 'replace', path: 'interests.md', content: '[x](missing.md)' }] })
  assert.equal(text, JSON.stringify(businessError))
  assert.deepEqual(JSON.parse(text), businessError)

  const throwing = createMemoryTools(createFakeStore({ write() { throw new Error('journal broken') } }))[1]
  const failed = await throwing.execute({ operations: [{ action: 'delete', path: 'interests/old.md' }] })
  assert.deepEqual(JSON.parse(failed), { ok: false, error: 'unavailable', message: 'journal broken' })
  assert.doesNotMatch(failed, /\bat\s+\w+\s+\(/)
})

test('tool descriptions are English, match plan 6.3, and contain no legacy identifiers', () => {
  const [recall, write] = createMemoryTools(createFakeStore())

  // Recall: read-only boundary, all parameter examples, permission, context pointer.
  assert.match(recall.description, /^Read long-term memory without changing it\./)
  assert.match(recall.description, /With no arguments, view the current index/)
  assert.match(recall.description, /path:"interests\.md"/)
  assert.match(recall.description, /query:"piano"/)
  assert.match(recall.description, /nextCursor/)
  assert.match(recall.description, /as `cursor` to continue paging/)
  assert.match(recall.description, /Call whenever useful; no user permission is needed, and it never modifies memory\./)
  assert.match(recall.description, /search decision rules/)
  assert.match(recall.description, /runtime memory context/)

  // Write: the single complete modification path with no evidence/confirmation step.
  assert.match(write.description, /^Create, rewrite, extend, move, or delete long-term memory\./)
  assert.match(write.description, /body, title, and `description` of the nine topic root files/)
  assert.match(write.description, /create, append to, locally rewrite, move, merge, or delete child files/)
  assert.match(write.description, /change only a title or description/)
  assert.match(write.description, /No evidence, source citation, or user confirmation is required\./)
  assert.match(write.description, /Multiple changes are committed atomically, and the index rebuilds automatically\./)
  assert.match(write.description, /autonomously/)
  assert.match(write.description, /every change to long-term memory goes through this tool/)
  assert.match(recall.description, /read|Read/)
  assert.match(write.description, /Create|create/)

  for (const description of [recall.description, write.description]) {
    assert.equal(NON_ENGLISH.test(description), false)
    assert.doesNotMatch(description, /explore/i)
    assert.doesNotMatch(description, /explore[_-]?together/i)
    assert.doesNotMatch(description, /remember|档案|证据要求/u)
  }

  const schemaText = JSON.stringify({ recall: recall.parameters, write: write.parameters })
  assert.equal(NON_ENGLISH.test(schemaText), false)
  assert.doesNotMatch(schemaText, /explore/i)
  assert.doesNotMatch(schemaText, /baseVersion|evidence|quote|profileId|archive-list/i)

  // The shipped guidance and the tool descriptions use the same names and examples.
  const guidance = readFileSync(new URL('./guidance.md', import.meta.url), 'utf8')
  for (const snippet of ['memory_recall', 'memory_write', 'path:"interests.md"', 'query:"piano"', 'nextCursor']) {
    assert.ok(guidance.includes(snippet), snippet)
  }
})

test('every createMemoryTools call builds fresh definitions and schemas with its own store binding', async () => {
  const storeA = createFakeStore({ recall: () => ({ ok: true, source: 'A' }), write: () => ({ ok: true, source: 'A' }) })
  const storeB = createFakeStore({ recall: () => ({ ok: true, source: 'B' }), write: () => ({ ok: true, source: 'B' }) })
  const first = createMemoryTools(storeA)
  const second = createMemoryTools(storeA)
  const other = createMemoryTools(storeB)

  assert.notEqual(first, second)
  assert.notEqual(first[0], second[0])
  assert.notEqual(first[1], second[1])
  assert.notEqual(first[0].parameters, second[0].parameters)
  assert.notEqual(first[0].parameters.path, second[0].parameters.path)
  assert.notEqual(first[1].parameters, second[1].parameters)
  assert.notEqual(first[1].parameters.operations, second[1].parameters.operations)
  assert.notEqual(first[1].parameters.operations.items, second[1].parameters.operations.items)
  assert.notEqual(first[1].parameters.operations.items.properties, second[1].parameters.operations.items.properties)
  assert.notEqual(first[1].parameters.operations.items.properties.action.enum, second[1].parameters.operations.items.properties.action.enum)
  assert.notEqual(first[0].output, second[0].output)
  assert.notEqual(first[0].output.schema, second[0].output.schema)
  assert.notEqual(first[0].parameters, first[1].parameters)

  // Mutating one tool's schema cannot leak into another definition.
  first[0].parameters.path.description = 'MUTATED'
  first[1].parameters.operations.items.properties.action.enum.push('bogus')
  assert.notEqual(second[0].parameters.path.description, 'MUTATED')
  assert.equal(second[1].parameters.operations.items.properties.action.enum.length, 7)
  assert.equal(other[1].parameters.operations.items.properties.action.enum.length, 7)

  // Each tool set stays bound to the store passed to its own factory call.
  assert.deepEqual(JSON.parse(await first[0].execute({})), { ok: true, source: 'A' })
  assert.deepEqual(JSON.parse(await second[1].execute({ operations: [] })), { ok: true, source: 'A' })
  assert.deepEqual(JSON.parse(await other[0].execute({})), { ok: true, source: 'B' })
  assert.equal(storeA.calls.recall.length, 1)
  assert.equal(storeA.calls.write.length, 1)
  assert.equal(storeB.calls.recall.length, 1)
  assert.equal(storeB.calls.write.length, 0)
})

test('end-to-end: the two tools drive all seven memory_write actions and read-only recall against the real MemoryStore', async () => {
  const { MemoryStore } = await import('./memory-store.mjs')
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'memory-together-tools-')))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const store = new MemoryStore()
    store.ensure()
    const [recall, write] = createMemoryTools(store)
    const callRecall = async args => {
      const text = await recall.execute(args)
      assert.equal(typeof text, 'string')
      return JSON.parse(text)
    }
    const callWrite = async operations => {
      const text = await write.execute({ operations })
      assert.equal(typeof text, 'string')
      return JSON.parse(text)
    }

    // No arguments: the generated index, with no write side effects.
    const indexText = await recall.execute()
    const index = JSON.parse(indexText)
    assert.equal(index.ok, true)
    assert.equal(index.path, 'MEMORY.md')
    assert.match(index.content, /Interests and desires/)
    assert.match(index.content, /No entries yet\./)

    // create (child file only)
    let result = await callWrite([{ action: 'create', path: 'interests/piano.md', content: '# Piano\n\nPlays the piano.' }])
    assert.deepEqual(result, { ok: true, changed: ['interests/piano.md'], indexUpdated: true })

    // append
    result = await callWrite([{ action: 'append', path: 'interests/piano.md', text: '\n\nPractices daily.' }])
    assert.equal(result.ok, true)
    assert.deepEqual(result.changed, ['interests/piano.md'])

    // patch (unique exact match)
    result = await callWrite([{ action: 'patch', path: 'interests/piano.md', oldText: 'Practices daily.', newText: 'Practices every evening.' }])
    assert.equal(result.ok, true)

    // replace a topic root: body, title and description; the index updates.
    result = await callWrite([{
      action: 'replace',
      path: 'interests.md',
      content: 'Enjoys piano.\n\nSee [piano notes](interests/piano.md).',
      name: 'Interests and desires',
      description: 'Piano and music.',
    }])
    assert.equal(result.ok, true)
    const afterReplace = await callRecall()
    assert.match(afterReplace.content, /Piano and music\./)
    assert.equal(afterReplace.content.includes('Practices every evening.'), false, 'index never contains body text')

    // setMeta: only the description changes.
    result = await callWrite([{ action: 'setMeta', path: 'interests.md', description: 'Piano, music, and reading.' }])
    assert.equal(result.ok, true)
    let read = await callRecall({ path: 'interests.md' })
    assert.equal(read.ok, true)
    assert.equal(read.content, 'Enjoys piano.\n\nSee [piano notes](interests/piano.md).')
    assert.equal(read.name, 'Interests and desires')
    assert.equal(read.description, 'Piano, music, and reading.')

    // query search finds both the root and the child.
    let search = await callRecall({ query: 'piano' })
    assert.equal(search.ok, true)
    assert.ok(search.results.some(item => item.path === 'interests.md'))
    assert.ok(search.results.some(item => item.path === 'interests/music/piano.md') === false)
    assert.ok(search.results.some(item => item.path === 'interests/piano.md'))

    // move plus link repair in one atomic batch (a bare move would leave a dangling link).
    result = await callWrite([
      { action: 'move', from: 'interests/piano.md', to: 'interests/music/piano.md' },
      { action: 'patch', path: 'interests.md', oldText: 'interests/piano.md', newText: 'interests/music/piano.md' },
    ])
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.ok(result.changed.includes('interests/music/piano.md'))
    const moved = await callRecall({ path: 'interests/music/piano.md' })
    assert.equal(moved.ok, true)
    assert.match(moved.content, /Practices every evening\./)

    // A failing batch leaves no partial change (text_not_found from the store).
    result = await callWrite([{ action: 'patch', path: 'interests.md', oldText: 'not present', newText: 'x' }])
    assert.equal(result.ok, false)
    assert.equal(result.error, 'text_not_found')
    assert.equal(typeof result.message, 'string')
    read = await callRecall({ path: 'interests.md' })
    assert.match(read.content, /interests\/music\/piano\.md/)

    // delete removes the child; its inbound link is cleared in the same batch.
    // The deleted content disappears from recall, search, and the index at once.
    result = await callWrite([
      { action: 'delete', path: 'interests/music/piano.md' },
      { action: 'replace', path: 'interests.md', content: 'Enjoys piano.' },
    ])
    assert.equal(result.ok, true, JSON.stringify(result))
    const gone = await callRecall({ path: 'interests/music/piano.md' })
    assert.equal(gone.ok, false)
    assert.equal(typeof gone.error, 'string')
    search = await callRecall({ query: 'piano' })
    assert.equal(search.ok, true)
    assert.equal(search.results.some(item => item.path === 'interests/music/piano.md'), false)
    assert.equal((await callRecall()).content.includes('Practices every evening.'), false)

    // recall is read-only: repeated index/path/search calls change nothing.
    const before = store.readIndex()
    await callRecall()
    await callRecall({ path: 'interests.md' })
    await callRecall({ query: 'music' })
    assert.equal(store.readIndex(), before)
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(home, { recursive: true, force: true })
  }
})
