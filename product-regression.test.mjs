import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { memorySwitch, setMemoryEnabled } from './memory-store.mjs'
import { library } from './tests/product/library.mjs'
import { mount, text } from './tests/product/page.mjs'

const topic = 'identity.md'
const child = 'identity/排班.md'
const historical = '# 旧安排\n\n> 旧摘要\n\n旧正文'
const current = '# 新安排\n\n> 新摘要\n\n新正文'
const note = '# 排班表\n\n> 早班\n\n旧班次'
const restoreCalls = ui => ui.calls.filter(call => call.action === 'snapshot-restore')
const clearCalls = ui => ui.calls.filter(call => call.action === 'clear')
const rows = ui => ui.all('Button').filter(node => node.props['data-focus-key']?.startsWith('row:'))
const failWrite = async () => { throw Object.assign(Error('private disk diagnostic'), { code: 'ENOSPC' }) }

async function versions(t) {
  const db = await library(t)
  await db.put(topic, historical)
  await db.put(child, note)
  const old = db.inventory()
  const id = await db.capture()
  await db.put(topic, current)
  await db.put(child, '新班次')
  await db.put('extra.md', '后来新增')
  return { ...db, id, old, before: db.inventory() }
}

async function history(ui, id) {
  ui.tab('history')
  await ui.settle()
  ui.keyed('snapshot:' + id).click()
  await ui.settle()
}

test('MT-P01 failed blob write pauses only the affected turn and preserves sibling grants', async t => {
  const db = await library(t)
  await db.put(topic, historical)
  const host = await db.start()
  const a = host.agent('a'), b = host.agent('b'), reader = host.agent('reader', 'read-only')
  for (const agent of [a, b, reader]) assert.match((await host.assemble(agent))[0], /旧摘要/)
  const root = realpathSync.native(db.store.root)
  assert.deepEqual(host.grants, new Map([[a.session, root], [b.session, root]]))
  const history = await db.snapshots.list()
  await db.put(topic, current)
  const before = db.inventory()
  host.begin(a)
  let failures = 0
  db.ops.writeFileAtomic = (target, ...args) => {
    if (basename(dirname(target)) === 'files') { failures++; return failWrite() }
    return fs.writeFile(target, ...args)
  }
  assert.deepEqual(await Promise.all([host.assemble(a), host.assemble(a)]), [[], []])
  assert.equal(failures, 1)
  db.ops.writeFileAtomic = fs.writeFile
  assert.deepEqual(await host.assemble(a), [])
  assert.deepEqual(host.grants, new Map([[b.session, root]]))
  assert.match((await host.assemble(b))[0], /旧摘要/)
  assert.deepEqual(await db.snapshots.list(), history)
  assert.deepEqual(db.inventory(), before)
  host.begin(a)
  const [text] = await host.assemble(a)
  assert.match(text, /新摘要/)
  assert.doesNotMatch(text, /旧摘要|新正文|private disk diagnostic/)
  assert.equal(host.grants.get(a.session), root)
  const { items } = await db.snapshots.list()
  assert.equal(items.length, 2)
  assert.equal((await db.snapshots.read(items[1].id, topic)).content, current)
})

for (const reason of ['disable', 'dispose']) {
  test('MT-P02 successful capture finishing after ' + reason + ' cannot regrant or inject', async t => {
    const db = await library(t)
    await db.put(topic, current)
    const host = await db.start()
    const a = host.agent('same-id')
    const arrived = Promise.withResolvers(), resume = Promise.withResolvers()
    db.ops.writeFileAtomic = async (...args) => {
      arrived.resolve()
      await resume.promise
      return fs.writeFile(...args)
    }
    const pending = host.assemble(a)
    await arrived.promise
    if (reason === 'disable') setMemoryEnabled(false)
    else host.events['session/disposed'](a.session)
    resume.resolve()
    assert.deepEqual(await pending, [])
    assert.equal(host.grants.size, 0)
    assert.equal((await db.snapshots.list()).items.length, 1)
    if (reason === 'disable') setMemoryEnabled(true)
    const b = host.agent('same-id')
    assert.match((await host.assemble(b))[0], /新摘要/)
    host.events['session/disposed'](a.session)
    assert.deepEqual([...host.grants.keys()], [b.session])
  })
}

for (const change of ['add', 'delete']) {
  test('MT-P03 late ' + change + ' during disabled restore preserves the changed library and preimage', async t => {
    const db = await versions(t)
    setMemoryEnabled(false)
    const path = change === 'add' ? child : undefined
    let changed = false
    db.ops.writeFileAtomic = async (target, ...args) => {
      await fs.writeFile(target, ...args)
      if (basename(dirname(target)) !== 'manifests') return
      changed = true
      if (change === 'add') await db.put('late.md', '迟到新增')
      else await fs.unlink(db.file('extra.md'))
    }
    const revision = db.snapshots.gate.revision
    const result = await db.snapshots.restore(db.id, { path })
    assert.equal(changed, true)
    assert.equal(result.error, 'busy')
    assert.equal(db.snapshots.gate.revision, revision)
    const expected = { ...db.before }
    if (change === 'add') expected['late.md'] = '迟到新增'
    else delete expected['extra.md']
    assert.deepEqual(db.inventory(), expected)
    const { items } = await db.snapshots.list()
    assert.equal(items.length, 2)
    assert.equal((await db.snapshots.read(items[1].id, 'extra.md')).content, '后来新增')
    assert.equal((await db.snapshots.read(items[1].id, child)).content, '新班次')
    assert.deepEqual(memorySwitch(), { enabled: false })
  })
}

for (const action of ['clear', 'restore-file', 'restore-all']) {
  test('MT-P04 ' + action + ' rejects a live writer while off and blocks stale intents after restart of memory', async t => {
    const db = await versions(t)
    const host = await db.start()
    const writer = host.agent('writer'), other = host.agent('other')
    await host.assemble(writer)
    await host.assemble(other)
    const history = await db.snapshots.list()
    const mutate = () => action === 'clear' ? db.snapshots.clearAll() :
      db.snapshots.restore(db.id, action === 'restore-file' ? { path: child } : {})
    await host.intent(writer, 'edit', async () => {
      setMemoryEnabled(false)
      assert.equal(host.grants.size, 0)
      assert.equal((await mutate()).error, 'busy')
      assert.deepEqual(db.inventory(), db.before)
      assert.deepEqual(await db.snapshots.list(), history)
      await db.put(child, '执行中的操作完成')
    }, child)
    assert.equal((await mutate()).ok, true)
    assert.deepEqual(memorySwitch(), { enabled: false })
    const expected = action === 'clear' ? Object.fromEntries(Object.keys(db.old)
      .filter(path => path !== child).map(path => [path, ''])) :
      action === 'restore-all' ? db.old : { ...db.before, [child]: note }
    assert.deepEqual(db.inventory(), expected)
    const { items } = await db.snapshots.list()
    if (action === 'clear') assert.deepEqual(items, [])
    else assert.equal((await db.snapshots.read(items.at(-1).id, child)).content, '执行中的操作完成')
    setMemoryEnabled(true)
    for (const agent of [writer, other]) {
      for (const kind of ['write', 'edit', 'delete']) {
        await assert.rejects(host.intent(agent, kind, () => assert.fail('stale operation ran'), child),
          { code: 'MEMORY_TOGETHER_BUSY' })
      }
      assert.deepEqual(await host.assemble(agent), [])
    }
    assert.deepEqual(db.inventory(), expected)
    host.begin(other)
    const [prompt] = await host.assemble(other)
    assert.ok(prompt.includes(topic))
    assert.equal(prompt.includes('新摘要'), action === 'restore-file')
    assert.equal(prompt.includes('旧摘要'), action === 'restore-all')
    await host.intent(other, 'write', () => db.put(child, '新轮次'), child)
    assert.equal(db.inventory()[child], '新轮次')
  })
}

test('MT-P05 bilingual topic names, composition, keyboard drill-down and return preserve source and query', async t => {
  const db = await library(t)
  await db.put(topic, '# Identity and social context\n\n> 班车时刻\n\n班车正文 ![示意](https://example.invalid/a.png)')
  await db.put(child, note)
  await db.put('values.md', '> 多行\n> 引用\n\n原文')
  await db.put('material/desk.md', '桌子')
  await db.put('ability.md', '> 仅有摘要')
  const before = db.inventory()
  setMemoryEnabled(false)
  const ui = await mount(db.send)
  const names = () => ui.all('strong').slice(1).map(text)
  assert.deepEqual(names(), ['生活条件', '社会关系', 'Identity and social context', '个人经历', '知识与能力',
    '兴趣与愿望', '价值观与信念', '活动与作品', '未来的可能性'])
  assert.doesNotMatch(ui.content(), /班车正文|多行|引用/)
  assert.equal(text(ui.keyed('row:material.md')), '生活条件')
  assert.equal(text(ui.keyed('row:ability.md')), '知识与能力仅有摘要')
  assert.equal(text(ui.keyed('row:values.md')), '价值观与信念')
  assert.equal(text(ui.keyed('row:history.md')), '个人经历暂无记忆')
  for(const [lang,topic] of Object.entries({ja:'生活環境',fr:'Conditions de vie',es:'Condiciones de vida',de:'Lebensumstände',ru:'Условия жизни',pt:'Condições de vida'})){
    ui.language(lang)
    assert.equal(names()[0],topic)
    assert.equal(names()[2],'Identity and social context')
    assert.deepEqual(db.inventory(),before)
  }
  ui.language('en')
  assert.deepEqual(names(), ['Living conditions', 'Relationships', 'Identity and social context', 'Personal history',
    'Knowledge and skills', 'Interests and aspirations', 'Values and beliefs', 'Activities and work', 'Future possibilities'])
  assert.equal(ui.one('Switch').props.checked, false)
  assert.equal(ui.one('Input').props['aria-label'], 'Search memories')
  await ui.keyed('row:values.md').click()
  await ui.settle()
  assert.equal(ui.one('MarkdownText').props.text, before['values.md'])
  ui.key('Escape')
  await ui.settle()
  ui.one('Input').focus()
  ui.one('Input').props.onCompositionStart()
  ui.input('ban')
  await ui.settle()
  ui.key('Enter')
  ui.key('Escape')
  assert.equal(ui.one('Input').props.value, 'ban')
  assert.equal(ui.calls.filter(call => call.action === 'search').length, 0)
  ui.one('Input').props.onCompositionEnd({ target: { value: ' 班车 ' } })
  await ui.settle()
  assert.deepEqual(ui.calls.at(-1), { action: 'search', query: '班车' })
  assert.equal(rows(ui).length, 1)
  assert.ok(ui.all('mark').some(node => text(node) === '班车'))
  assert.doesNotMatch(ui.content(), /Clear all memories/)
  ui.key('ArrowDown')
  assert.equal(ui.focused(), 'row:' + topic)
  ui.key('ArrowUp')
  assert.equal(ui.focused(), 'input')
  ui.scroll.scrollTop = 172
  ui.key('Enter')
  await ui.settle()
  assert.equal(ui.focused(), 'back')
  assert.equal(ui.scroll.scrollTop, 0)
  assert.equal(text(ui.one('h2')), 'Identity and social context')
  assert.equal(text(ui.one('mark')), '班车')
  const markdown = ui.one('MarkdownText').props
  assert.equal(markdown.text, '班车正文 示意')
  assert.equal(markdown.omitHtml, true)
  assert.equal(ui.one('details').props.open ?? false, false)
  assert.equal(text(ui.one('summary')), 'How do I correct a memory?')
  ui.language('zh')
  assert.equal(text(ui.one('h2')), 'Identity and social context')
  assert.equal(ui.one('MarkdownText').props.text, markdown.text)
  assert.equal(text(ui.one('summary')), '如何更正这份记忆？')
  assert.doesNotMatch(ui.content(), /清空全部记忆|恢复这份记忆/)
  await ui.keyed('link:' + child).click()
  await ui.settle()
  assert.equal(text(ui.one('h2')), '排班表')
  assert.equal(ui.one('MarkdownText').props.text, '旧班次')
  assert.match(ui.content(), /早班/)
  ui.key('Escape')
  await ui.settle()
  assert.equal(ui.focused(), 'link:' + child)
  assert.equal(text(ui.keyed('back')), '搜索结果')
  ui.key('Escape')
  await ui.settle()
  assert.equal(ui.focused(), 'row:' + topic)
  assert.equal(ui.scroll.scrollTop, 172)
  assert.equal(ui.one('Input').props.value, ' 班车 ')
  ui.key('Escape')
  await ui.settle()
  assert.equal(ui.focused(), 'input')
  assert.equal(rows(ui).length, 9)
  assert.deepEqual(db.inventory(), before)
  assert.ok(ui.calls.every(call => ['file-read', 'search', 'snapshot-list', 'space'].includes(call.action)))
})

test('settings search uses visible topic names while recall retains its index',async t=>{
  const db=await library(t)
  const query='Material living conditions'
  assert.ok(db.store.recall({query}).results.some(r=>r.path==='material.md'))
  const ui=await mount(db.send)
  ui.language('ja')
  ui.input(query)
  await ui.settle()
  assert.equal(rows(ui).length,0)
  ui.input('生活環境')
  await ui.settle()
  assert.equal(rows(ui).length,1)
  ui.language('fr')
  assert.equal(rows(ui).length,0)
  await db.put('material.md','# '+query)
  const custom=await mount(db.send)
  custom.language('ja')
  custom.input(query)
  await custom.settle()
  assert.equal(rows(custom).length,1)
})

test('MT-P06 partial search never claims absence, retries repaired files and separates missing topics', async t => {
  const db = await library(t)
  await db.put(topic, Buffer.from([255]))
  await fs.unlink(db.file('values.md'))
  await db.put('loose.md', '散落资料')
  const ui = await mount(db.send)
  assert.match(ui.content(), /暂时无法读取/)
  assert.match(ui.content(), /文件缺失/)
  assert.equal(rows(ui).length, 7)
  ui.input('散落')
  await ui.settle()
  assert.match(ui.content(), /部分记忆未能搜索/)
  assert.equal(rows(ui).length, 1)
  assert.doesNotMatch(text(rows(ui)[0]), /身份与处境|生活条件/)
  ui.input('修复完成')
  await ui.settle()
  assert.match(ui.content(), /部分记忆未能搜索/)
  assert.doesNotMatch(ui.content(), /没有找到相关记忆/)
  await db.put(topic, '修复完成')
  ui.click('重试')
  await ui.settle()
  assert.equal(rows(ui)[0].props['data-focus-key'], 'row:' + topic)
  assert.match(ui.content(), /部分记忆未能搜索/)
  ui.input('')
  await ui.settle()
  assert.equal(rows(ui).length, 8)
  assert.match(ui.content(), /文件缺失/)
  await db.put('values.md', '> 重新出现')
  ui.click('重试')
  await ui.settle()
  assert.equal(rows(ui).length, 9)
  assert.match(ui.content(), /重新出现/)
  assert.doesNotMatch(ui.content(), /文件缺失|暂时无法读取/)
  ui.input('从未出现')
  await ui.settle()
  assert.doesNotMatch(ui.content(), /部分记忆未能搜索/)
  assert.match(ui.content(), /没有找到相关记忆/)
  ui.click('清空搜索')
  await ui.settle()
  assert.equal(rows(ui).length, 9)
})

test('MT-P07 disabled history follows archived links and retries the same single target after capture failure', async t => {
  const db = await versions(t)
  setMemoryEnabled(false)
  const ui = await mount(db.send)
  ui.input('新正文')
  await ui.settle()
  assert.equal(rows(ui).length, 1)
  ui.tab('history')
  await ui.settle()
  assert.equal(ui.all('Input').length, 0)
  assert.match(ui.content(), /最早保留的快照/)
  ui.tab('current')
  await ui.settle()
  assert.equal(ui.one('Input').props.value, '新正文')
  await history(ui, db.id)
  assert.equal(rows(ui).length, 10)
  assert.equal(text(ui.keyed('row:' + topic)), '旧安排')
  await ui.keyed('row:' + topic).click()
  await ui.settle()
  assert.match(ui.content(), /旧摘要/)
  assert.doesNotMatch(ui.content(), /新摘要|如何更正|清空全部/)
  assert.equal(ui.one('MarkdownText').props.text, '旧正文')
  await ui.keyed('link:' + child).click()
  await ui.settle()
  assert.equal(ui.one('MarkdownText').props.text, '旧班次')
  assert.equal(text(ui.keyed('back')), '旧安排')
  assert.equal(ui.calls.at(-1).id, db.id)
  const stamp = new Date((await db.snapshots.list()).items[0].createdAt)
  ui.click('恢复这份记忆')
  ui.render()
  assert.equal(ui.one('Button', '取消').props['data-modal-autofocus'], true)
  ui.click('取消')
  ui.render()
  assert.deepEqual(restoreCalls(ui), [])
  assert.deepEqual(db.inventory(), db.before)
  ui.click('恢复这份记忆')
  for(const [lang,title] of Object.entries({ja:'この記憶を復元しますか？',fr:'Restaurer ce souvenir ?',es:'¿Restaurar este recuerdo?',de:'Diese Erinnerung wiederherstellen?',ru:'Восстановить эту запись?',pt:'Restaurar esta memória?'})){
    ui.language(lang)
    assert.equal(ui.one('Modal').props.title,title)
    assert.ok(text(ui.one('Modal')).includes('排班表'))
    assert.deepEqual(restoreCalls(ui),[])
  }
  ui.language('en')
  assert.equal(ui.one('Modal').props.title, 'Restore this memory?')
  assert.ok(text(ui.one('Modal')).includes(stamp.toLocaleString('en', { dateStyle: 'long', timeStyle: 'medium' })))
  assert.match(text(ui.one('Modal')), /排班表.*Other memories will stay the same/)
  db.ops.writeFileAtomic = failWrite
  const submit = ui.one('Button', 'Restore').props.onClick
  const first = submit()
  ui.render()
  assert.equal(ui.one('Button', 'Cancel').props.disabled, true)
  await submit()
  await first
  await ui.settle()
  assert.equal(restoreCalls(ui).length, 1)
  assert.match(ui.content(), /Could not save a snapshot/)
  assert.doesNotMatch(ui.content(), /private disk diagnostic/)
  assert.equal(ui.all('Toast').length, 0)
  assert.deepEqual(db.inventory(), db.before)
  assert.equal((await db.snapshots.list()).items.length, 1)
  db.ops.writeFileAtomic = fs.writeFile
  ui.language('zh')
  assert.match(ui.content(), /未能保存当前快照，记忆未更改/)
  await ui.click('重试')
  await ui.settle()
  assert.deepEqual(restoreCalls(ui), Array(2).fill({ action: 'snapshot-restore', id: db.id, path: child }))
  assert.deepEqual(db.inventory(), { ...db.before, [child]: note })
  const backup = (await db.snapshots.list()).items.at(-1)
  assert.equal((await db.snapshots.read(backup.id, child)).content, '新班次')
  assert.equal(ui.one('Toast').props.text, '已恢复『排班表』')
  assert.equal(ui.one('MarkdownText').props.text, '旧班次')
  assert.equal(text(ui.keyed('back')), '当前记忆')
  assert.equal(ui.all('details').length, 1)
  assert.doesNotMatch(ui.content(), /恢复这份记忆|保存当前快照/)
  ui.keyed('back').click()
  await ui.settle()
  assert.equal(ui.one('Input').props.value, '')
  assert.equal(ui.one('Switch').props.checked, false)
  assert.match(ui.content(), /新摘要/)
})

test('MT-P08 blank topic restore clears only that root and retains the current child', async t => {
  const db = await library(t)
  const id = await db.capture()
  await db.put(topic, current)
  await db.put(child, note)
  const before = db.inventory()
  const ui = await mount(db.send)
  await history(ui, id)
  await ui.keyed('row:' + topic).click()
  await ui.settle()
  assert.match(ui.content(), /这份快照中没有相关内容/)
  assert.equal(ui.all('MarkdownText').length, 0)
  assert.equal(ui.keyed('link:' + child), undefined)
  ui.click('恢复这份记忆')
  ui.render()
  assert.match(text(ui.one('Modal')), /身份与处境.*清除这个主题的当前正文，其他文件不变/)
  ui.one('Modal').props.onClose()
  ui.render()
  assert.deepEqual(restoreCalls(ui), [])
  assert.deepEqual(db.inventory(), before)
  ui.click('恢复这份记忆')
  ui.render()
  await ui.click('恢复')
  await ui.settle()
  assert.deepEqual(restoreCalls(ui), [{ action: 'snapshot-restore', id, path: topic }])
  assert.deepEqual(db.inventory(), { ...before, [topic]: '' })
  assert.doesNotMatch(ui.content(), /新摘要|新正文|这个主题还没有记忆/)
  assert.equal(ui.one('Toast').props.text, '已恢复『身份与处境』')
  await ui.keyed('link:' + child).click()
  await ui.settle()
  assert.equal(ui.one('MarkdownText').props.text, '旧班次')
  assert.deepEqual(memorySwitch(), { enabled: true })
})

test('MT-P09 disabled whole restore keeps the selected older snapshot through busy and removes later additions', async t => {
  const db = await versions(t)
  const latest = await db.capture()
  await db.put('extra.md', '关闭前最后修改')
  const before = db.inventory()
  setMemoryEnabled(false)
  const ui = await mount(db.send)
  ui.tab('history')
  await ui.settle()
  const entries = ui.all('Button').filter(node => node.props['data-focus-key']?.startsWith('snapshot:'))
  assert.deepEqual(entries.map(node => node.props['data-focus-key']), ['snapshot:' + latest, 'snapshot:' + db.id])
  assert.match(text(entries[0]), /等 3 项/)
  entries[1].click()
  await ui.settle()
  ui.click('恢复全部记忆')
  ui.render()
  assert.match(text(ui.one('Modal')), /全部主题和笔记.*之后新增的记忆会从当前库移除/)
  ui.click('取消')
  ui.render()
  assert.deepEqual(restoreCalls(ui), [])
  assert.deepEqual(db.inventory(), before)
  ui.click('恢复全部记忆')
  ui.render()
  const actor = Symbol()
  assert.ok(db.snapshots.gate.beginNativeWrite(actor))
  try { await ui.click('全部恢复') }
  finally { db.snapshots.gate.endNativeWrite(actor) }
  await ui.settle()
  assert.match(text(ui.one('Modal')), /有会话正在写入记忆，请稍后重试/)
  assert.deepEqual(db.inventory(), before)
  assert.equal((await db.snapshots.list()).items.length, 2)
  assert.equal(ui.all('Toast').length, 0)
  await ui.click('重试')
  await ui.settle()
  assert.deepEqual(restoreCalls(ui), Array(2).fill({ action: 'snapshot-restore', id: db.id }))
  assert.deepEqual(db.inventory(), db.old)
  const { items } = await db.snapshots.list()
  assert.equal(items.length, 3)
  assert.equal((await db.snapshots.read(items[2].id, 'extra.md')).content, before['extra.md'])
  assert.equal(ui.one('SegmentedTabs').props.value, 'current')
  assert.equal(ui.one('Switch').props.checked, false)
  assert.equal(ui.one('Toast').props.text, '已恢复全部记忆')
  assert.equal(rows(ui).length, 9)
  assert.match(ui.content(), /旧摘要/)
  assert.doesNotMatch(ui.content(), /新摘要|稍后重试/)
  ui.input('最后修改')
  await ui.settle()
  assert.match(ui.content(), /没有找到相关记忆/)
})

for (const enabled of [true, false]) {
  test('MT-P10 permanent clear from history requires fresh consent and preserves enabled=' + enabled, async t => {
    const db = await versions(t)
    setMemoryEnabled(enabled)
    const ui = await mount(db.send)
    ui.tab('history')
    await ui.settle()
    const risk = () => ui.one('RiskConfirmation').props
    ui.click('清空全部记忆')
    ui.render()
    assert.equal(risk().acknowledged, false)
    assert.match(risk().description, /永久删除全部记忆和历史快照，长期记忆开关保持不变/)
    risk().onAcknowledgedChange(true)
    ui.render()
    risk().onCancel()
    ui.render()
    ui.click('清空全部记忆')
    for(const [lang,label] of Object.entries({ja:'完全に削除',fr:'Supprimer définitivement',es:'Eliminar definitivamente',de:'Endgültig löschen',ru:'Удалить навсегда',pt:'Excluir permanentemente'})){
      ui.language(lang)
      assert.equal(risk().confirmLabel,label)
      assert.equal(risk().acknowledged,false)
      assert.deepEqual(clearCalls(ui),[])
    }
    ui.language('en')
    assert.equal(risk().acknowledged, false)
    assert.equal(risk().acknowledgeLabel, 'I understand this cannot be undone')
    assert.equal(risk().confirmLabel, 'Delete permanently')
    risk().onAcknowledgedChange(true)
    ui.render()
    risk().onAcknowledgedChange(false)
    ui.render()
    await risk().onConfirm()
    assert.deepEqual(clearCalls(ui), [])
    assert.deepEqual(db.inventory(), db.before)
    risk().onAcknowledgedChange(true)
    ui.render()
    const actor = Symbol()
    assert.ok(db.snapshots.gate.beginNativeWrite(actor))
    try { await risk().onConfirm() }
    finally { db.snapshots.gate.endNativeWrite(actor) }
    await ui.settle()
    assert.match(risk().description, /A conversation is writing to memory/)
    assert.equal(risk().confirmLabel, 'Retry')
    assert.deepEqual(db.inventory(), db.before)
    assert.equal((await db.snapshots.list()).items.length, 1)
    assert.equal(ui.all('Toast').length, 0)
    const submit = risk().onConfirm
    const pending = submit()
    ui.render()
    assert.equal(risk().disabled, true)
    assert.ok(ui.keyed('snapshot:' + db.id))
    await submit()
    await pending
    await ui.settle()
    assert.deepEqual(clearCalls(ui), [{ action: 'clear' }, { action: 'clear' }])
    assert.equal(ui.one('Toast').props.text, 'All memories cleared')
    assert.equal(ui.one('SegmentedTabs').props.value, 'current')
    assert.equal(ui.one('Switch').props.checked, enabled)
    assert.deepEqual(memorySwitch(), { enabled })
    assert.equal(rows(ui).length, 9)
    assert.ok(rows(ui).every(row => text(row).endsWith('No memories yet')))
    assert.equal(ui.one('Button', 'Clear all memories').props.disabled, true)
    assert.deepEqual(db.inventory(), Object.fromEntries(rows(ui).map(row => [row.props['data-focus-key'].slice(4), ''])))
    assert.deepEqual((await db.snapshots.list()).items, [])
    assert.equal((await db.snapshots.read(db.id, child)).error, 'snapshot_not_found')
    assert.deepEqual((await fs.readdir(db.store.dataDir)).filter(name => name.startsWith('snapshots')), [])
    ui.tab('history')
    await ui.settle()
    assert.match(ui.content(), /No snapshots yet/)
  })
}

test('MT-P11 unknown switch, failed save and exact retry leave memories and history available', async t => {
  const db = await versions(t)
  await fs.writeFile(join(db.store.dataDir, 'state.json'), '{')
  let fail = true
  const ui = await mount(async (url, options, body) => {
    if (body.action === 'off' && fail) {
      fail = false
      throw Error('network unavailable')
    }
    return db.send(url, options)
  })
  assert.equal(ui.all('Switch').length, 0)
  assert.match(ui.content(), /暂时无法读取长期记忆状态/)
  assert.equal(rows(ui).length, 9)
  setMemoryEnabled(true)
  ui.click('重试')
  await ui.settle()
  assert.equal(ui.one('Switch').props.checked, true)
  const change = ui.one('Switch').props.onChange
  const pending = change(false)
  ui.render()
  assert.equal(ui.one('Switch').props.disabled, true)
  await change(false)
  await pending
  await ui.settle()
  assert.equal(ui.one('Switch').props.checked, true)
  assert.equal(ui.content().split('未能保存更改。').length, 2)
  ui.language('en')
  assert.match(ui.content(), /Could not save changes/)
  await ui.click('Retry')
  await ui.settle()
  assert.equal(ui.one('Switch').props.checked, false)
  assert.deepEqual(ui.calls.filter(call => ['on', 'off'].includes(call.action)), [{ action: 'off' }, { action: 'off' }])
  assert.doesNotMatch(ui.content(), /Could not save changes|Retry/)
  assert.deepEqual(memorySwitch(), { enabled: false })
  assert.deepEqual(db.inventory(), db.before)
  assert.equal((await db.snapshots.list()).items[0].id, db.id)
})

const switchWrites = ui => ui.calls.filter(({ action }) => action === 'on' || action === 'off')
function checkSwitch(ui, enabled) {
  assert.equal(ui.one('Switch').props.checked, enabled)
  assert.match(ui.content(), enabled ? /让 AI 记住你的偏好和经历/ : /已有记忆和快照会保留/)
  assert.doesNotMatch(ui.content(), /未能保存更改|暂时无法读取长期记忆状态/)
  assert.deepEqual(memorySwitch(), { enabled })
}

for (const next of [true, false]) {
  const action = next ? 'on' : 'off'
  for (const timing of ['during save', 'after save', 'after save on history']) {
    test('MT-P11 M1 late space keeps fresh lists and switch ' + action + ' ' + timing, async t => {
      const db = await versions(t)
      setMemoryEnabled(!next)
      const held = new Map()
      const ui = await mount(async (url, options, body) => {
        const wait = held.get(body.action)
        const response = await db.send(url, options)
        if (!wait) return response
        held.delete(body.action)
        const payload = await response.json()
        return { ...response, json: () => wait.promise.then(() => payload) }
      })
      const historyTab = timing.endsWith('history')
      if (!historyTab) {
        ui.tab('history')
        await ui.settle()
      }
      await db.put(topic, '# 刷新后的主题')
      const id = await db.capture()
      const old = Promise.withResolvers(), list = Promise.withResolvers(), saved = Promise.withResolvers()
      held.set('space', old)
      held.set('snapshot-list', list)
      held.set(action, saved)
      ui.tab(historyTab ? 'history' : 'current')
      await ui.settle()
      const change = ui.one('Switch').props.onChange
      const pending = change(next)
      await ui.settle()
      assert.equal(held.size, 0)
      assert.equal(ui.one('Switch').props.disabled, true)
      await change(next)
      if (next) { list.resolve(); await ui.settle() }
      if (timing === 'during save') {
        old.resolve()
        await ui.settle()
        assert.equal(ui.one('Switch').props.disabled, true)
      }
      saved.resolve()
      await pending
      await ui.settle()
      checkSwitch(ui, next)
      if (timing !== 'during save') { old.resolve(); await ui.settle() }
      if (!next) { list.resolve(); await ui.settle() }
      checkSwitch(ui, next)
      if (historyTab) assert.ok(ui.keyed('snapshot:' + id))
      else assert.match(text(ui.keyed('row:' + topic)), /刷新后的主题/)
      assert.deepEqual(switchWrites(ui), [{ action }])

      // A subsequent valid refresh must still reflect a new persisted value.
      setMemoryEnabled(!next)
      ui.tab(historyTab ? 'current' : 'history')
      await ui.settle()
      checkSwitch(ui, !next)
    })
  }

  for (const failure of ['lost', 'stateError']) {
    test('MT-P11 M2 unknown after ' + action + ' and ' + failure + ' readback retries without writing', async t => {
      const db = await versions(t)
      setMemoryEnabled(!next)
      const old = Promise.withResolvers()
      let hold = false, unreadable = false
      const ui = await mount(async (url, options, body) => {
        const response = await db.send(url, options)
        if (body.action === action) throw Error('lost save response')
        if (body.action !== 'space') return response
        const payload = await response.json()
        if (hold) return { ...response, json: () => old.promise.then(() => payload) }
        if (!unreadable) return response
        if (failure === 'lost') throw Error('lost state response')
        return { ...response, json: async () => ({ ...payload, enabled: false, stateError: true }) }
      })
      const unknown = () => {
        assert.equal(ui.all('Switch').length, 0)
        assert.equal(ui.content().split('暂时无法读取长期记忆状态。').length, 2)
        assert.doesNotMatch(ui.content(), /未能保存更改/)
        ui.one('Button', '重试')
        if (failure === 'lost') assert.equal(rows(ui).length, 9)
        else assert.ok(ui.keyed('snapshot:' + db.id))
      }
      if (failure === 'lost') {
        ui.tab('history')
        await ui.settle()
      }
      hold = true
      ui.tab(failure === 'lost' ? 'current' : 'history')
      await ui.settle()
      hold = false
      unreadable = true
      await ui.one('Switch').props.onChange(next)
      await ui.settle()
      assert.deepEqual(memorySwitch(), { enabled: next })
      unknown()
      if (failure === 'lost') { old.resolve(); await ui.settle(); unknown() }
      await ui.click('重试')
      await ui.settle()
      unknown()
      unreadable = false
      await ui.click('重试')
      await ui.settle()
      checkSwitch(ui, next)
      if (failure === 'stateError') { old.resolve(); await ui.settle(); checkSwitch(ui, next) }
      assert.deepEqual(switchWrites(ui), [{ action }])
      assert.deepEqual(db.inventory(), db.before)
      assert.equal((await db.snapshots.list()).items[0].id, db.id)
    })
  }

  for (const tab of ['history', 'current']) {
    test('MT-P11 M2 confirmed ' + action + ' failure then unreadable state on ' + tab + ' retries only reads', async t => {
      const db = await versions(t)
      setMemoryEnabled(!next)
      let blocked = true
      const ui = await mount(async (url, options, body) => {
        if (body.action === action && blocked) {
          blocked = false
          throw Error('save not delivered')
        }
        return db.send(url, options)
      })
      await ui.one('Switch').props.onChange(next)
      await ui.settle()
      assert.equal(ui.one('Switch').props.checked, !next)
      assert.equal(ui.content().split('未能保存更改。').length, 2)
      if (tab === 'current') {
        ui.tab('history')
        await ui.settle()
        assert.match(ui.content(), /未能保存更改/)
      }

      await fs.writeFile(join(db.store.dataDir, 'state.json'), '{')
      ui.tab(tab)
      await ui.settle()
      const unknown = () => {
        assert.equal(ui.all('Switch').length, 0)
        assert.equal(ui.content().split('暂时无法读取长期记忆状态。').length, 2)
        assert.doesNotMatch(ui.content(), /未能保存更改/)
        ui.one('Button', '重试')
        if (tab === 'history') assert.ok(ui.keyed('snapshot:' + db.id))
        else assert.equal(rows(ui).length, 9)
      }
      unknown()
      const start = ui.calls.length
      await ui.click('重试')
      await ui.settle()
      assert.ok(ui.calls.slice(start).some(call => call.action === 'space'))
      assert.deepEqual(memorySwitch(), { enabled: false, stateError: true })
      unknown()
      setMemoryEnabled(!next)
      await ui.click('重试')
      await ui.settle()
      checkSwitch(ui, !next)
      assert.deepEqual(switchWrites(ui), [{ action }])
      assert.deepEqual(db.inventory(), db.before)
      assert.equal((await db.snapshots.list()).items[0].id, db.id)
    })
  }

  for (const tab of ['current', 'history']) {
    test('MT-P11 M2 lost ' + tab + ' refresh after failed ' + action + ' cannot retry the write', async t => {
      const db = await versions(t)
      setMemoryEnabled(!next)
      const stale = Promise.withResolvers()
      let phase = 'initial'
      const ui = await mount(async (url, options, body) => {
        if (body.action === action && phase === 'initial') throw Error('save not delivered')
        const response = await db.send(url, options)
        if (phase === 'hold') {
          const payload = await response.json()
          return { ...response, json: () => stale.promise.then(() => payload) }
        }
        if (phase === 'lost' && body.action === 'space') throw Error('lost refresh')
        return response
      })
      if (tab === 'history') { ui.tab(tab); await ui.settle() }
      await ui.one('Switch').props.onChange(next)
      await ui.settle()
      assert.equal(ui.one('Switch').props.checked, !next)
      assert.equal(ui.content().split('未能保存更改。').length, 2)
      phase = 'hold'
      ui.tab(tab === 'current' ? 'history' : 'current')
      await ui.settle()
      phase = 'lost'
      ui.tab(tab)
      await ui.settle()
      const unknown = () => {
        assert.equal(ui.all('Switch').length, 0)
        assert.equal(ui.content().split('暂时无法读取长期记忆状态。').length, 2)
        assert.doesNotMatch(ui.content(), /未能保存更改/)
        ui.one('Button', '重试')
        if (tab === 'history') assert.ok(ui.keyed('snapshot:' + db.id))
        else assert.equal(rows(ui).length, 9)
      }
      unknown()
      stale.resolve()
      await ui.settle()
      unknown()
      const start = ui.calls.length
      phase = 'recovered'
      await ui.click('重试')
      await ui.settle()
      assert.ok(ui.calls.slice(start).some(call => call.action === 'space'))
      assert.deepEqual(switchWrites(ui), [{ action }])
      checkSwitch(ui, !next)
      assert.deepEqual(db.inventory(), db.before)
      assert.equal((await db.snapshots.list()).items[0].id, db.id)
    })
  }
}

test('MT-P11 M2 lost initial read has no topics but a lost refresh keeps the last usable topics', async t => {
  const db = await versions(t)
  let lost = true
  const ui = await mount(async (url, options, body) => {
    const response = await db.send(url, options)
    if (lost && body.action === 'space') throw Error('lost read')
    return response
  })
  assert.equal(rows(ui).length, 0)
  assert.equal(ui.all('Switch').length, 0)
  assert.match(ui.content(), /暂时无法读取长期记忆状态/)
  assert.doesNotMatch(ui.content(), /暂无记忆/)
  lost = false
  await ui.click('重试')
  await ui.settle()
  checkSwitch(ui, true)
  ui.tab('history')
  await ui.settle()
  await db.put(topic, '# 后续更新')
  lost = true
  ui.tab('current')
  await ui.settle()
  assert.equal(ui.all('Switch').length, 0)
  assert.equal(rows(ui).length, 9)
  assert.match(text(ui.keyed('row:' + topic)), /新摘要/)
  await ui.click('重试')
  await ui.settle()
  assert.match(text(ui.keyed('row:' + topic)), /新摘要/)
  lost = false
  await ui.click('重试')
  await ui.settle()
  checkSwitch(ui, true)
  assert.match(text(ui.keyed('row:' + topic)), /后续更新/)
  assert.deepEqual(switchWrites(ui), [])
})

test('MT-P12 out-of-order search and file responses cannot reopen stale details or replace a cleared query', async t => {
  const db = await versions(t)
  const oldSearch = Promise.withResolvers(), oldFile = Promise.withResolvers(), cleared = Promise.withResolvers()
  const ui = await mount(async (url, options, body) => {
    const response = await db.send(url, options)
    const hold = body.query === '新正文' ? oldSearch : body.query === '后来新增' ? cleared :
      body.action === 'file-read' ? oldFile : null
    if (!hold) return response
    const payload = await response.json()
    hold.payload = payload
    return { ...response, json: () => hold.promise }
  })
  ui.input('新正文')
  await ui.settle()
  assert.equal(oldSearch.payload.results[0].path, topic)
  ui.input('新班次')
  await ui.settle()
  assert.equal(rows(ui).length, 1)
  oldSearch.resolve(oldSearch.payload)
  await ui.settle()
  assert.equal(rows(ui)[0].props['data-focus-key'], 'row:' + child)
  const delayed = rows(ui)[0].click()
  await ui.settle()
  assert.equal(rows(ui)[0].props['aria-busy'], true)
  assert.equal(oldFile.payload.file.content, '新班次')
  ui.input('后来新增')
  await ui.settle()
  assert.equal(cleared.payload.results[0].path, 'extra.md')
  ui.one('Input').focus()
  ui.key('Escape')
  await ui.settle()
  oldFile.resolve(oldFile.payload)
  cleared.resolve(cleared.payload)
  await delayed
  await ui.settle()
  assert.equal(ui.one('Input').props.value, '')
  assert.equal(rows(ui).length, 9)
  assert.equal(ui.all('article').length, 0)
  assert.equal(ui.focused(), 'input')
  assert.deepEqual(db.inventory(), db.before)
})

test('MT-P13 changed search cursor keeps the first page and retries from the latest library without duplicates', async t => {
  const db = await library(t)
  const count = db.store.summary().limits.searchPageSize + 2
  for (let n = 0; n < count; n++) await db.put('book/' + n + '.md', 'catalogue')
  const ui = await mount(db.send)
  ui.input('catalogue')
  await ui.settle()
  const paths = () => rows(ui).map(node => node.props['data-focus-key'])
  const first = paths()
  assert.equal(first.length, count - 2)
  await db.put('book/extra.md', 'catalogue')
  await ui.click('加载更多')
  await ui.settle()
  assert.ok(ui.calls.at(-1).cursor)
  assert.deepEqual(paths(), first)
  assert.match(ui.content(), /搜索结果已变化，请重试/)
  ui.click('重试')
  await ui.settle()
  assert.deepEqual(ui.calls.at(-1), { action: 'search', query: 'catalogue' })
  await ui.click('加载更多')
  await ui.settle()
  assert.doesNotMatch(ui.content(), /加载更多|搜索结果已变化/)
  assert.equal(paths().length, count + 1)
  assert.deepEqual(paths().sort(), Object.keys(db.inventory()).filter(path => path.startsWith('book/'))
    .map(path => 'row:' + path).sort())
  assert.doesNotMatch(ui.content(), /清空全部记忆/)
})

test('MT-P14 damaged historical file cannot fall through to current data or partially restore the library', async t => {
  const db = await versions(t)
  const { items } = await db.snapshots.list()
  const target = items[0].files.find(file => file.path === child)
  const blob = join(db.snapshots.dir, 'files', target.sha256)
  await fs.writeFile(blob, 'broken')
  const ui = await mount(db.send)
  await history(ui, db.id)
  assert.match(text(ui.keyed('row:' + child)), /暂时无法读取/)
  await ui.keyed('row:' + child).click()
  await ui.settle()
  assert.match(ui.content(), /部分快照数据已损坏/)
  assert.equal(ui.all('article').length, 0)
  assert.equal(ui.calls.some(call => call.action === 'file-read'), false)
  assert.doesNotMatch(ui.content(), /新班次|恢复这份记忆/)
  ui.click('恢复全部记忆')
  ui.render()
  await ui.click('全部恢复')
  await ui.settle()
  assert.match(text(ui.one('Modal')), /部分快照数据已损坏/)
  assert.deepEqual(db.inventory(), db.before)
  assert.deepEqual((await db.snapshots.list()).items, items)
  assert.equal(ui.all('Toast').length, 0)
  ui.click('取消')
  ui.render()
  await fs.writeFile(blob, note)
  await ui.click('重试')
  await ui.settle()
  assert.equal(ui.one('MarkdownText').props.text, '旧班次')
  assert.deepEqual(db.inventory(), db.before)
})

test('MT-P15 identically titled archived notes remain distinguishable across locale changes and restore by exact path', async t => {
  const db = await library(t)
  const other = 'activities/排班.md'
  await db.put(child, note)
  await db.put(other, '# 排班表\n\n另一个班次')
  const id = await db.capture()
  await db.put(child, '当前班次')
  await db.put(other, '另一个当前班次')
  const before = db.inventory()
  const ui = await mount(db.send)
  await history(ui, id)
  for (const path of [child, other]) {
    const label = text(ui.keyed('row:' + path))
    assert.ok(label.includes(path))
    assert.ok(label.includes('排班表'))
  }
  await ui.keyed('row:' + child).click()
  await ui.settle()
  ui.click('恢复这份记忆')
  ui.render()
  assert.ok(text(ui.one('Modal')).includes(child))
  ui.language('en')
  assert.ok(text(ui.one('Modal')).includes(child))
  assert.ok(!text(ui.one('Modal')).includes(other))
  await ui.click('Restore')
  await ui.settle()
  assert.deepEqual(restoreCalls(ui), [{ action: 'snapshot-restore', id, path: child }])
  assert.deepEqual(db.inventory(), { ...before, [child]: note })
  assert.equal(ui.one('Toast').props.text, 'Restored “排班表”')
})

for (const action of ['clear', 'restore']) {
  test('MT-P16 in-flight ' + action + ' blocks memory intents but allows unrelated workspace edits', async t => {
    const db = await versions(t)
    const host = await db.start()
    const agent = host.agent('active')
    await host.assemble(agent)
    const workspace = '../../workspace.md'
    const blocked = []
    let writes = 0
    db.ops.withFileLock = async (_, commit) => {
      for (const kind of ['write', 'edit', 'delete']) {
        try { await host.intent(agent, kind, () => { writes++ }, child) }
        catch (error) { blocked.push(error.code) }
      }
      await host.intent(agent, 'edit', () => db.put(workspace, '工作区保留'), workspace)
      return commit()
    }
    const result = action === 'clear' ? await db.snapshots.clearAll() : await db.snapshots.restore(db.id)
    assert.equal(result.ok, true, result.message)
    assert.deepEqual(blocked, Array(3).fill('MEMORY_TOGETHER_BUSY'))
    assert.equal(writes, 0)
    assert.equal(await fs.readFile(db.file(workspace), 'utf8'), '工作区保留')
    assert.deepEqual(await host.assemble(agent), [])
    assert.equal(host.grants.size, 0)
    if (action === 'clear') {
      assert.equal(Object.keys(db.inventory()).length, 9)
      assert.ok(Object.values(db.inventory()).every(value => value === ''))
    } else assert.deepEqual(db.inventory(), db.old)
  })
}

test('MT-P17 plain Markdown restore survives fresh runtime and settings reads without reviving an old summary', async t => {
  const db = await library(t)
  await db.put(topic, historical)
  await db.capture()
  const raw = '\uFEFF目前每个工作日都到公司。\r\n周五可申请居家办公。\r\n'
  await db.put(topic, raw)
  await db.put('values.md', '> 其他摘要\n\n其他正文')
  const expected = db.inventory()
  const id = await db.capture()
  await db.put(topic, current)
  const ui = await mount(db.send)
  await history(ui, id)
  await ui.keyed('row:' + topic).click()
  await ui.settle()
  assert.equal(ui.one('MarkdownText').props.text, raw.slice(1))
  ui.click('恢复这份记忆')
  ui.render()
  await ui.click('恢复')
  await ui.settle()
  assert.deepEqual(db.inventory(), expected)
  const host = await db.start()
  const agent = host.agent('fresh')
  const [prompt] = await host.assemble(agent)
  assert.match(prompt, /identity\.md\) \[Has notes\]/)
  assert.match(prompt, /其他摘要/)
  assert.doesNotMatch(prompt, /旧摘要|新摘要|居家办公|其他正文/)
  assert.equal(host.grants.size, 1)
  const reopened = await mount(db.send)
  assert.equal(text(reopened.keyed('row:' + topic)), '身份与处境')
  reopened.input('居家办公')
  await reopened.settle()
  assert.equal(rows(reopened).length, 1)
  await reopened.keyed('row:' + topic).click()
  await reopened.settle()
  assert.equal(reopened.one('MarkdownText').props.text, raw.slice(1))
  assert.deepEqual(db.inventory(), expected)
  assert.deepEqual(await fs.readFile(db.file(topic)), Buffer.from(raw))
  assert.equal((await db.snapshots.read(id, topic)).content, raw)
})

test('MT-P18 unknown occupancy and oversized summaries stay distinct from empty topics in settings', async t => {
  const db = await library(t)
  const summary = '星'.repeat(3100) + '末尾线索'
  await db.put('material.md', '> ' + summary + '\n\n专属正文')
  await db.put('notes/unreadable.md', Buffer.from([255]))
  const ui = await mount(db.send)
  assert.equal(rows(ui).length, 9)
  assert.doesNotMatch(ui.content(), /暂无记忆/)
  await ui.keyed('row:' + topic).click()
  await ui.settle()
  assert.doesNotMatch(ui.content(), /这个主题还没有记忆/)
  await fs.unlink(db.file('notes/unreadable.md'))
  ui.keyed('back').click()
  await ui.settle()
  assert.equal(text(ui.keyed('row:' + topic)), '身份与处境暂无记忆')
  const index = db.store.readIndex()
  assert.match(index, /material\.md\) \[Has notes\]/)
  assert.doesNotMatch(index, /星|末尾线索|专属正文/)
  assert.equal(text(ui.keyed('row:material.md')), '生活条件' + summary)
  ui.input('末尾线索')
  await ui.settle()
  assert.equal(rows(ui).length, 1)
  await ui.keyed('row:material.md').click()
  await ui.settle()
  assert.equal(text(ui.one('mark')), '末尾线索')
  assert.equal(text(ui.one('article')).split(summary).length, 2)
  assert.equal(ui.one('MarkdownText').props.text, '专属正文')
})
