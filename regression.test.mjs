import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createHash} from 'node:crypto'
import {MemoryStore,ROOTS,setMemoryEnabled,isMemoryEnabled} from './memory-store.mjs'
import {SnapshotStore} from './snapshots.mjs'
import {assertSingleRawCollection,trackFileAccess} from './tests/helpers/file-access.mjs'

async function treeFiles(root) {
  const rows=new Map()
  const walk=async(dir,prefix)=>{
    for(const entry of await fs.readdir(dir,{withFileTypes:true})){
      const rel=prefix?`${prefix}/${entry.name}`:entry.name
      if(entry.isDirectory()) await walk(join(dir,entry.name),rel)
      else if(entry.isFile()) rows.set(rel,await fs.readFile(join(dir,entry.name)))
    }
  }
  await walk(root,'')
  return rows
}

async function fixture(t, options={}) {
  const env={DSH_HOME:await fs.mkdtemp(join(tmpdir(),'memory-review-'))}
  t.after(()=>fs.rm(env.DSH_HOME,{recursive:true,force:true}))
  const store=new MemoryStore({env})
  store.ensure()
  const ops={...fs,writeFileAtomic:fs.writeFile,withFileLock:(_,fn)=>fn()}
  const s=new SnapshotStore({env,store,fileOps:ops,...options})
  const file=name=>join(store.root,name)
  async function capture(){
    const result=await s.capture()
    assert.ok(result.ok,result.message)
    return result.id
  }
  return {env,store,s,file,ops,capture}
}

test('M-A transient prune failure preserves exclusive blobs and recoverable manifests',async t=>{
  const {s,ops,file,capture}=await fixture(t)
  await fs.writeFile(file('one.md'),'exclusive')
  const id=await capture()
  await fs.unlink(file('one.md'))
  await capture()
  let fail=true
  ops.readFile=async(p,...args)=>{
    if(fail && p.endsWith(id+'.json')){fail=false;throw Error('EIO')}
    return fs.readFile(p,...args)
  }
  await s.prune(ops)
  assert.equal(fail,false)
  assert.equal((await s.list()).items.length,2)
  assert.ok((await s.restore(id)).ok)
  assert.equal(await fs.readFile(file('one.md'),'utf8'),'exclusive')
})

test('M-A unreadable latest cannot silently duplicate a capture or present empty history',async t=>{
  const {s,ops,capture}=await fixture(t)
  const id=await capture()
  ops.readFile=async(p,...args)=>{if(p.endsWith('.json')) throw Error('EIO');return fs.readFile(p,...args)}
  const list=await s.list(), result=await s.capture()
  ops.readFile=fs.readFile
  assert.equal(list.ok,false)
  assert.equal(result.ok,false)
  assert.equal(await capture(),id)
  assert.equal((await s.list()).items.length,1)
})

test('M-C single restore preserves every unrelated byte and file identity, whole restore preserves original encoding',async t=>{
  const {file,capture,s,store}=await fixture(t)
  const root=file('interests.md')
  const original='\uFEFF'+(await fs.readFile(root,'utf8')).replace(/\r?\n/g,'\r\n')
  await fs.writeFile(root,original)
  await fs.writeFile(file('test.md'),'old')
  await fs.writeFile(file('other.md'),'\uFEFFuntouched\r\n')
  const id=await capture()
  await fs.writeFile(file('.hidden'),'local')
  await fs.writeFile(file('test.md'),'new')
  async function others(){
    const rows=[]
    for(const name of (await fs.readdir(store.root)).sort()) if(name!=='test.md'){
      rows.push([name,(await fs.stat(file(name),{bigint:true})).ino,await fs.readFile(file(name))])
    }
    return rows
  }
  const before=await others()
  assert.ok((await s.restore(id,{path:'test.md'})).ok)
  assert.equal(await fs.readFile(file('test.md'),'utf8'),'old')
  assert.deepEqual(await others(),before)
  await fs.writeFile(root,original.slice(1))
  assert.ok((await s.restore(id)).ok)
  assert.equal(await fs.readFile(root,'utf8'),original)
})

for(const path of ['long.md',undefined]) test('M-D native long Markdown roundtrip '+(path||'all'),async t=>{
  const {file,capture,s}=await fixture(t)
  const text='a'.repeat(32001)+'[old](missing.md)'
  await fs.writeFile(file('long.md'),text)
  const id=await capture()
  await fs.writeFile(file('long.md'),'short')
  const result=await s.restore(id,{path})
  assert.ok(result.ok,result.error)
  assert.equal(await fs.readFile(file('long.md'),'utf8'),text)
})

for(const enabled of [true,false]) for(const path of [undefined,'identity.md']) test('failed backup leaves missing root absent '+enabled+' '+path, async t=>{
  const {s,env,ops,capture,file}=await fixture(t)
  setMemoryEnabled(enabled,env)
  const id=await capture()
  await fs.unlink(file('identity.md'))
  ops.writeFileAtomic=async()=>{throw Error('full')}
  assert.equal((await s.restore(id,{path})).error,'capture_failed')
  await assert.rejects(fs.stat(file('identity.md')),{code:'ENOENT'})
  assert.equal(isMemoryEnabled(env),enabled)
})

test('same millisecond commits, deletions, isolated history and homes',async t=>{
  const ids=['z','y','x','w','v']
  const {capture,s,file,store,env}=await fixture(t,{now:()=>1000,random:()=>ids.shift()})
  const other=await fixture(t)
  setMemoryEnabled(false,env)
  assert.equal(isMemoryEnabled(other.env),true)
  const base=await capture()
  await fs.writeFile(file('extra.md'),'exclusivephrase')
  const first=await capture()
  await fs.writeFile(file('extra.md'),'replacement')
  const second=await capture()
  await fs.unlink(file('extra.md'))
  const last=await capture()
  assert.notEqual(last,base)
  assert.equal(await capture(),last)
  assert.deepEqual(store.recall({query:'exclusivephrase'}).results,[])
  assert.deepEqual((await other.s.list()).items,[])
  const items=(await s.list()).items
  assert.equal(items.length,4)
  const roots=items.find(m=>m.id===base).files
  assert.equal(roots.length,9)
  assert.deepEqual(items.find(m=>m.id===last).files,roots)
  for(const [id,content] of [[first,'exclusivephrase'],[second,'replacement']]){
    const files=items.find(m=>m.id===id).files
    assert.deepEqual(files.filter(f=>f.path!=='extra.md'),roots)
    assert.equal(files.length,10)
    assert.equal((await s.read(id,'extra.md')).content,content)
  }
})

test('precise retention boundaries, distinct buckets and shared blob ownership',async t=>{
  const day=86400000,hour=day/24,now=Date.UTC(2026,5,18,17,45)
  const {s,ops}=await fixture(t,{now:()=>now})
  await s.ensure(ops)
  const sha=x=>createHash('sha256').update(x).digest('hex')
  const keep=[]
  for(const [days,gap,next] of [[1,hour/2,hour],[7,2*hour,day],[30,day,7*day],[365,8*day,31*day]]){
    const at=now-days*day
    for(const [suffix,time] of [['before',at+1],['exact',at],['same',at-gap],['next',at-next]]){
      const id=days+suffix
      if(suffix!=='same') keep.push(id)
      const files=[]
      for(const content of [id,'shared']){
        await fs.writeFile(join(s.dir,'files',sha(content)),content)
        files.push({path:files.length?'b.md':'a.md',sha256:sha(content),size:content.length})
      }
      await fs.writeFile(join(s.dir,'manifests',id+'.json'),JSON.stringify({id,version:1,createdAt:time,files,filesDigest:sha(JSON.stringify(files))}))
    }
  }
  await s.prune(ops)
  assert.deepEqual((await s.list()).items.map(m=>m.id).sort(),keep.sort())
  assert.deepEqual((await fs.readdir(join(s.dir,'files'))).sort(),[...keep,'shared'].map(sha).sort())
})

for(const path of [undefined,'note.md']) test('late disk edit during backup prevents stale restore '+path,async t=>{
  const {s,file,ops,capture}=await fixture(t)
  await fs.writeFile(file('note.md'),'first')
  const id=await capture()
  await fs.writeFile(file('note.md'),'second')
  ops.writeFileAtomic=async(target,...args)=>{
    await fs.writeFile(target,...args)
    if(target.endsWith('.json')) await fs.writeFile(file('note.md'),'third')
  }
  const result=await s.restore(id,{path})
  assert.equal(result.ok,false)
  assert.equal(await fs.readFile(file('note.md'),'utf8'),'third')
})

test('old history remains usable when a different manifest is malformed',async t=>{
  const {s,file,capture}=await fixture(t)
  const id=await capture()
  await fs.writeFile(file('note.md'),'other')
  const bad=await capture()
  await fs.writeFile(join(s.dir,'manifests',bad+'.json'),'{')
  const list=await s.list()
  assert.ok(list.ok)
  assert.equal(list.partial,true)
  assert.deepEqual(list.items.map(m=>m.id),[id])
  assert.equal((await s.read(id,'identity.md')).ok,true)
})

test('search locates a child by its filename even when the body lacks the term',async t=>{
  const {file,store}=await fixture(t)
  await fs.writeFile(file('pianist.md'),'other text')
  const result=store.recall({query:'pianist'})
  assert.deepEqual(result.results.map(item=>item.path),['pianist.md'])
  assert.match(result.results[0].snippet,/pianist/)
})

for (const phase of ['prepared','applying','displaced','committed']) test('interrupted clear recovers history and memory together at '+phase,async t=>{
  const {store,env,ops,capture,file}=await fixture(t)
  await fs.writeFile(file('experience.md'),'example')
  const id=await capture()
  const crashing=new MemoryStore({env,hooks:{crashAt:step=>step===phase}})
  const snapshots=new SnapshotStore({env,store:crashing,fileOps:ops})
  const result=await snapshots.clearAll()
  assert.equal(result.ok,false)
  assert.match(result.message,new RegExp('Simulated crash at phase '+phase))
  store.ensure()
  const committed=phase==='committed'
  assert.equal(store.readActive('experience.md').ok,!committed)
  assert.deepEqual((await snapshots.list()).items.map(m=>m.id),committed?[]:[id])
  assert.deepEqual((await fs.readdir(store.dataDir)).filter(n=>n.startsWith('snapshots.deleting-')),[])
})

test('failed clear rolls back current memory and history at every write phase', async t => {
  for (const phase of ['prepared', 'applying', 'displaced', 'applied']) {
    const { env, store, file, capture, ops } = await fixture(t)
    await fs.writeFile(file('note.md'), 'keep current memory')
    const id = await capture()
    const before = store.snapshotFiles()
    setMemoryEnabled(false, env)
    const failing = new MemoryStore({ env, hooks: { failAt: step => step === phase } })
    const snapshots = new SnapshotStore({ env, store: failing, fileOps: ops })
    const result = await snapshots.clearAll()
    assert.equal(result.ok, false, phase)
    assert.match(result.message, new RegExp('Injected storage failure at phase ' + phase))
    const reader = new MemoryStore({ env })
    assert.deepEqual(reader.snapshotFiles(), before, phase)
    assert.equal(reader.readActive('note.md').content, 'keep current memory', phase)
    assert.deepEqual((await snapshots.list()).items.map(m => m.id), [id], phase)
    assert.equal(await fs.readFile(file('note.md'), 'utf8'), 'keep current memory', phase)
    assert.equal(isMemoryEnabled(env), false, phase)
  }
})

test('clear all removes damaged history with the memory and keeps the switch', async t => {
  const { env, store, s, file, capture } = await fixture(t)
  await fs.writeFile(file('note.md'), 'current memory')
  await capture()
  setMemoryEnabled(false, env)
  await fs.writeFile(join(s.dir, 'manifests', 'damaged.json'), '{broken')
  await fs.writeFile(join(s.dir, 'files', 'orphan-blob'), 'orphan')
  assert.equal((await s.list()).partial, true)
  const result = await s.clearAll()
  assert.equal(result.ok, true, result.message)
  assert.deepEqual((await fs.readdir(store.root)).sort(), ROOTS.map(root => root.path).sort())
  for (const root of ROOTS) assert.equal(await fs.readFile(file(root.path), 'utf8'), '')
  await assert.rejects(fs.stat(s.dir), { code: 'ENOENT' })
  assert.equal(isMemoryEnabled(env), false)
  assert.deepEqual((await s.list()).items, [])
})

test('whole restore mirrors the manifest and removes roots absent from the snapshot', async t => {
  const { store, s, file, capture } = await fixture(t)
  await fs.writeFile(file('notes.md'), 'old note')
  await fs.unlink(file('identity.md'))
  const id = await capture()
  const manifest = (await s.list()).items.find(item => item.id === id)
  await fs.writeFile(file('identity.md'), 'later identity')
  await fs.writeFile(file('extra.md'), 'later extra')
  await fs.writeFile(file('values.md'), '> Later summary\n\nlater values')
  const beforeCurrent = store.snapshotFiles()
  assert.equal(beforeCurrent.files.some(file => file.path === 'extra.md'), true)
  const result = await s.restore(id)
  assert.equal(result.ok, true, result.message)
  const afterRestore = store.snapshotFiles()
  assert.equal(afterRestore.ok, true)
  assert.deepEqual(afterRestore.files.map(entry => entry.path), manifest.files.map(entry => entry.path))
  assert.equal(afterRestore.files.some(entry => entry.path === 'identity.md'), false)
  assert.equal(afterRestore.files.some(entry => entry.path === 'extra.md'), false)
  assert.equal(afterRestore.files.find(entry => entry.path === 'notes.md').content, 'old note')
  assert.equal(afterRestore.files.find(entry => entry.path === 'values.md').content, '')
  await assert.rejects(fs.stat(file('identity.md')), { code: 'ENOENT' })
  assert.equal(store.readActive('identity.md').error, 'not_found')
  assert.equal(store.summary().roots.find(root => root.path === 'identity.md').issue, 'missing')
})

test('a syntactically valid but truncated manifest cannot clear the library or lose blobs',async t=>{
  const {store,s,ops,capture}=await fixture(t)
  const id=await capture()
  const before=store.snapshotFiles()
  const manifest=join(s.dir,'manifests',id+'.json')
  const original=JSON.parse(await fs.readFile(manifest))
  await fs.writeFile(manifest,JSON.stringify({...original,files:[]}))
  await s.prune(ops)
  assert.equal((await fs.readdir(join(s.dir,'files'))).length,new Set(original.files.map(f=>f.sha256)).size)
  assert.equal((await s.restore(id)).ok,false)
  assert.deepEqual(store.snapshotFiles(),before)
})

test('explicit empty file target never selects whole library',async t=>{
  const {capture,file,s}=await fixture(t)
  const id=await capture()
  await fs.writeFile(file('new.md'),'new')
  assert.equal((await s.restore(id,{path:''})).ok,false)
  assert.equal(await fs.readFile(file('new.md'),'utf8'),'new')
})

test('nested child named MEMORY.md can be captured, read and restored',async t=>{
  const {file,s,capture}=await fixture(t)
  await fs.mkdir(file('journal'))
  const path='journal/MEMORY.md'
  await fs.writeFile(file(path),'content')
  const id=await capture()
  await fs.unlink(file(path))
  assert.equal((await s.read(id,path)).content,'content')
  assert.ok((await s.restore(id,{path})).ok)
  assert.equal(await fs.readFile(file(path),'utf8'),'content')
})

test('native mixed-case Markdown extension stays visible and recoverable',async t=>{
  const {s,file,capture,store}=await fixture(t)
  const id=await capture()
  await fs.writeFile(file('EXTRA.MD'),'native note')
  assert.equal(store.readActive('EXTRA.MD').content,'native note')
  assert.ok((await s.restore(id)).ok)
  const backup=(await s.list()).items.find(m=>m.id!==id)
  assert.ok(backup)
  assert.equal((await s.read(backup.id,'EXTRA.MD')).content,'native note')
  assert.ok((await s.restore(backup.id)).ok)
  assert.equal(await fs.readFile(file('EXTRA.MD'),'utf8'),'native note')
})

test('unreadable committed journal cannot resurrect cleared personal data',async t=>{
  const {store,env,ops,capture,file}=await fixture(t)
  await fs.writeFile(file('private.md'),'old')
  await capture()
  const crashing=new MemoryStore({env,hooks:{crashAt:phase=>phase==='committed'}})
  const snapshots=new SnapshotStore({env,store:crashing,fileOps:ops})
  assert.equal((await snapshots.clearAll()).ok,false)
  const entries=await fs.readdir(store.journalRoot)
  assert.equal(entries.length,1)
  const marker=join(store.journalRoot,entries[0],'manifest.json')
  const committed=await fs.readFile(marker)
  await fs.writeFile(marker,'{')
  assert.throws(()=>store.ensure(),{code:'recovery_failed'})
  await assert.rejects(fs.stat(file('private.md')),{code:'ENOENT'})
  await fs.writeFile(marker,committed)
  store.ensure()
  assert.equal(store.summary().totalChars,0)
  assert.deepEqual((await snapshots.list()).items,[])
})

for (const shape of ['empty', 'truncated']) {
  for (const action of ['prune', 'restore']) test('digestless '+shape+' manifest blocks '+action, async t => {
    const { store, s, ops, file, capture } = await fixture(t)
    await fs.writeFile(file('zzz.md'), 'only in the first snapshot')
    const id = await capture()
    await fs.writeFile(file('zzz.md'), 'current')
    await capture()
    const before = store.snapshotFiles()
    const manifest = join(s.dir, 'manifests', id+'.json')
    const row = JSON.parse(await fs.readFile(manifest))
    const blob = row.files.find(f => f.path === 'zzz.md').sha256
    delete row.filesDigest
    row.files = shape === 'empty' ? [] : row.files.filter(f => f.path !== 'zzz.md')
    await fs.writeFile(manifest, JSON.stringify(row))
    if (action === 'prune') {
      await s.prune(ops)
      assert.equal(await fs.readFile(join(s.dir, 'files', blob), 'utf8'), 'only in the first snapshot')
    } else {
      const result = await s.restore(id)
      assert.equal(result.error, 'snapshot_corrupt')
      assert.deepEqual(store.snapshotFiles(), before)
    }
    assert.equal((await s.list()).partial, true)
  })
}

test('MT-09: independently derive optional title and summary without leaking body lines', async t => {
  const {store,file}=await fixture(t)
  const fallback='Identity and social context'
  const tooLong='🌍'.repeat(61)
  const cases=[
    ['',fallback,'',''],
    ['Only text',fallback,'','Only text'],
    ['# Title','Title','',''],
    ['> Short',fallback,'Short',''],
    ['\uFEFF\r\n# Title\r\n\r\n> Short\r\n\r\nA\r\nB','Title','Short','A\r\nB'],
    ['# '+tooLong+'\n> Short\n\nBody',fallback,'Short','# '+tooLong+'\n\nBody'],
    ['# Title\n> '+'字'.repeat(201),'Title','字'.repeat(201),''],
    ['> line 1\n> line 2',fallback,'','> line 1\n> line 2'],
    ['> quote\nmore',fallback,'','> quote\nmore'],
    ['Body\n\n> private',fallback,'','Body\n\n> private'],
  ]
  for (const [raw,name,description,content] of cases) {
    await fs.writeFile(file('identity.md'),raw)
    const actual=store.readActive('identity.md')
    assert.deepEqual([actual.name,actual.description,actual.content],[name,description,content])
    const index=store.readIndex()
    assert.ok(index.includes('['+name+'](identity.md)'))
    if (description) assert.ok(index.includes(description))
    assert.doesNotMatch(index,/private|Body|Only text|line 1|quote|🌍/)
    assert.equal(store.snapshotFiles().files.find(x=>x.path==='identity.md').content,raw)
  }
})

test('over-budget summary stays readable, searchable and recoverable without leaking into the index', async t => {
  const {store, s, file, capture} = await fixture(t)
  const description = '🌍'.repeat(3000) + 'FIND_ME'
  const raw = '> ' + description + '\n\nPrivate body'
  await fs.writeFile(file('identity.md'), raw)
  const id = await capture()
  const index = store.readIndex()
  assert.match(index, /identity\.md\) \[Has notes\]/)
  assert.doesNotMatch(index, /🌍|FIND_ME|Private body/)
  assert.equal(store.readActive('identity.md').description, description)
  assert.equal(store.recall({query: 'FIND_ME'}).results[0].path, 'identity.md')
  await fs.writeFile(file('identity.md'), '> Updated')
  assert.match(store.readIndex(), /Updated/)
  assert.equal((await s.restore(id, {path: 'identity.md'})).ok, true)
  assert.equal(await fs.readFile(file('identity.md'), 'utf8'), raw)
  assert.equal(store.readIndex(), index)
})

test('MT-09: raw backup bypasses index, preserves BOM and restores original bytes after restart', async t=>{
  const {env,store,s,file,capture}=await fixture(t)
  const original='\uFEFF---\r\nname: "Identity"\r\ndescription: "Office"\r\n\r\n现在到公司上班。\r\n'
  await fs.writeFile(file('identity.md'),original)
  await fs.mkdir(file('notes/deep'),{recursive:true})
  await fs.writeFile(file('notes/a.md'),'child note')
  await fs.writeFile(file('notes/deep/b.md'),'deep note')
  const forbidden=name=>()=>{throw new Error('snapshot capture must not build presentation or index via '+name)}
  store.summary=forbidden('summary')
  store.readIndex=forbidden('readIndex')
  store.readActive=forbidden('readActive')
  const captured=await trackFileAccess(store.root,()=>capture())
  const id=captured.value
  assertSingleRawCollection(captured.access,{
    directories:['','notes','notes/deep'],
    files:[...ROOTS.map(root=>root.path),'notes/a.md','notes/deep/b.md'],
  })
  await fs.writeFile(file('identity.md'),'only plain text')
  await fs.writeFile(file('values.md'),'keep this')
  assert.equal((await s.restore(id,{path:'identity.md'})).ok,true)
  assert.equal(await fs.readFile(file('identity.md'),'utf8'),original)
  assert.equal(await fs.readFile(file('values.md'),'utf8'),'keep this')
  const after=new MemoryStore({env})
  assert.match(after.readActive('identity.md').content,/到公司/)
  assert.doesNotMatch(after.readIndex(),/Office|到公司/)
  await fs.writeFile(file('identity.md'),'new text')
  assert.equal((await s.restore(id)).ok,true)
  assert.equal(await fs.readFile(file('identity.md'),'utf8'),original)
  assert.equal(await fs.readFile(file('values.md'),'utf8'),'')
})

test('formatting-only changes create a new raw snapshot and restore exact bytes', async t => {
  const { store, s, file, capture } = await fixture(t)
  const lf = '# 身份与处境\n\n> 通勤安排\n\n周五居家办公。\n'
  const bomCrlf = '\uFEFF# 身份与处境\r\n\r\n> 通勤安排\r\n\r\n周五居家办公。\r\n'
  await fs.writeFile(file('identity.md'), lf)
  await fs.writeFile(file('values.md'), '> 其他摘要\n\n保持不动\n')
  const lfIndex = store.readIndex()
  const lfId = await capture()
  await fs.writeFile(file('identity.md'), bomCrlf)
  const crlfIndex = store.readIndex()
  assert.equal(crlfIndex, lfIndex, 'formatting does not change the injected presentation')
  const crlfId = await capture()
  assert.notEqual(crlfId, lfId)
  const items = (await s.list()).items
  assert.equal(items.length, 2)
  assert.equal(items.find(item => item.id === lfId).files.find(entry => entry.path === 'identity.md').sha256 ===
    items.find(item => item.id === crlfId).files.find(entry => entry.path === 'identity.md').sha256, false)
  assert.equal((await s.read(lfId, 'identity.md')).content, lf)
  assert.equal((await s.read(crlfId, 'identity.md')).content, bomCrlf)
  assert.equal((await s.restore(lfId, { path: 'identity.md' })).ok, true)
  assert.equal(await fs.readFile(file('identity.md'), 'utf8'), lf)
  assert.equal(await fs.readFile(file('values.md'), 'utf8'), '> 其他摘要\n\n保持不动\n')
  assert.equal((await s.restore(crlfId, { path: 'identity.md' })).ok, true)
  assert.equal(await fs.readFile(file('identity.md'), 'utf8'), bomCrlf)
  assert.equal(await fs.readFile(file('values.md'), 'utf8'), '> 其他摘要\n\n保持不动\n')
})

test('MT-09: unreadable content does not hide healthy topics or publish a partial backup', async t=>{
  const {store,s,file,capture}=await fixture(t)
  const id=await capture()
  await fs.writeFile(file('identity.md'),Buffer.from([0xff,0xff]))
  await fs.writeFile(file('values.md'),'> Good summary\n\nhealthy text')
  assert.equal(store.summary().roots.find(r=>r.path==='identity.md').issue,'unreadable')
  assert.match(store.readIndex(),/Good summary/)
  const hits=store.recall({query:'healthy'})
  assert.equal(hits.partial,true)
  assert.equal(hits.results[0].path,'values.md')
  assert.equal((await s.capture()).ok,false)
  assert.equal((await s.restore(id)).ok,false)
  assert.deepEqual((await s.list()).items.map(m=>m.id),[id])
  await fs.writeFile(file('identity.md'),'restored')
  assert.equal((await s.capture()).ok,true)
  assert.ok(!store.recall({query:'healthy'}).partial)
})

test('MT-09: snapshot capacity is checked before publishing or replacing files',async t=>{
  const {file,s,capture}=await fixture(t)
  const id=await capture()
  await fs.writeFile(file('identity.md'),'x'.repeat(250001))
  await fs.writeFile(file('history.md'),'y'.repeat(250000))
  assert.equal((await s.capture()).ok,false)
  assert.equal((await s.restore(id)).ok,false)
  assert.equal((await fs.stat(file('identity.md'))).size,250001)
  assert.deepEqual((await s.list()).items.map(m=>m.id),[id])
})

test('MT-10: derive state once from the raw inventory, including unchanged captures', async t=>{
  const {store,s,file}=await fixture(t)
  await fs.mkdir(file('notes/deep'),{recursive:true})
  await fs.writeFile(file('notes/a.md'),'child note')
  await fs.writeFile(file('notes/deep/b.md'),'deep note')
  const expected={
    directories:['','notes','notes/deep'],
    files:[...ROOTS.map(root=>root.path),'notes/a.md','notes/deep/b.md'],
  }
  const collect=store.snapshotFiles.bind(store)
  let collections=0, rescans=0
  store.snapshotFiles=(...args)=>{collections++; return collect(...args)}
  const rescan=name=>()=>{rescans++; throw new Error('capture must not rescan the store via '+name)}
  store.summary=rescan('summary')
  store.readIndex=rescan('readIndex')
  store.readActive=rescan('readActive')
  const firstCapture = await trackFileAccess(store.root, () => s.capture())
  const first = firstCapture.value
  assert.equal(collections,1)
  assertSingleRawCollection(firstCapture.access, expected)
  assert.equal(first.index.match(/\[Empty\]/g).length, 9)
  const secondCapture = await trackFileAccess(store.root, () => s.capture())
  const again = secondCapture.value
  assert.equal(collections,2)
  assertSingleRawCollection(secondCapture.access, expected)
  assert.equal(again.created, false)
  assert.equal(again.index, first.index)
  assert.deepEqual(Object.keys(again).sort(), ['created','id','index','ok'])
  await fs.writeFile(file('identity.md'), 'SECRET')
  const thirdCapture = await trackFileAccess(store.root, () => s.capture())
  const after = thirdCapture.value
  assert.equal(collections,3)
  assertSingleRawCollection(thirdCapture.access, expected)
  assert.match(after.index, /identity.md\) \[Has notes\]/)
  assert.doesNotMatch(after.index, /SECRET/)
  assert.equal(rescans,0)
})

test('MT-10 meter reads multiple DSH frames, counts nested tools once and rejects inconsistent totals', async t=>{
  const {zstdCompressSync}=await import('node:zlib')
  const {spawnSync}=await import('node:child_process')
  const {fileURLToPath}=await import('node:url')
  const dir=await fs.mkdtemp(join(tmpdir(),'mt10-meter-'))
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  const session=join(dir,'host/home/.dsh/sessions')
  await fs.mkdir(session,{recursive:true})
  const path=join(dir,'host/home/.dsh/memory-together/memory/identity.md')
  const frame=(type,data)=>zstdCompressSync(JSON.stringify({type,data})+'\n')
  const dispatch={name:'read',rootCallId:'r',arguments:{file_path:path}}
  await fs.writeFile(join(session,'session.v4.jsonl.zstd'),Buffer.concat([
    frame('request/header',{header:{tools:[]}}),
    frame('assistant/message',{usage:{inputTokens:10,cacheReadTokens:5,outputTokens:1,totalTokens:16}}),
    frame('tool/call',{step:1,name:'run_code',callId:'r'}),
    frame('tool/ptc-dispatch-start',dispatch),frame('tool/ptc-dispatch',dispatch),
    frame('assistant/message',{usage:{inputTokens:3,cacheWriteTokens:2,outputTokens:2,totalTokens:7}}),
  ]))
  const run=async total_tokens=>{
    const result={status:'pass',builds:{'memory-together':{}},steps:[{seconds:1}],
      usage:{total_tokens,prompt_tokens:20,completion_tokens:3}}
    await fs.writeFile(join(dir,'result.json'),JSON.stringify(result))
    return spawnSync(process.execPath,[fileURLToPath(new URL('./testkit/meter.mjs',import.meta.url)),dir])
  }
  const valid=await run(23)
  assert.equal(valid.status,0,valid.stderr.toString())
  const m=JSON.parse(await fs.readFile(join(dir,'metrics.json')))
  assert.deepEqual([m.requests,m.reads,m.empty,m.total,m.cached,m.written],[2,1,1,23,5,2])
  assert.notEqual((await run(28)).status,0)
})

test('failed whole restore rolls back current memory and keeps pre-restore history at every commit phase, then retry restores the manifest', async t => {
  for (const phase of ['prepared','applying','displaced','applied']) {
    const { env, store, ops, s, file, capture } = await fixture(t)
    const historyRaw = '# 旧安排\r\n\r\n> 旧摘要\r\n\r\n旧正文\r\n'
    const historyBytes = Buffer.concat([Buffer.from('\uFEFF','utf8'),Buffer.from(historyRaw,'utf8')])
    await fs.writeFile(file('identity.md'),historyBytes)
    await fs.mkdir(file('notes'),{recursive:true})
    await fs.writeFile(file('notes/a.md'),'旧笔记')
    const id = await capture()
    const original = (await s.list()).items.find(item=>item.id===id)
    assert.ok(original,phase)
    const currentRaw = '# 新安排\n\n> 新摘要\n\n新正文\n'
    await fs.writeFile(file('identity.md'),currentRaw)
    await fs.writeFile(file('notes/a.md'),'新笔记')
    await fs.writeFile(file('extra.md'),'后来新增')
    await fs.writeFile(file('values.md'),'> 其他摘要\n\n其他正文')
    await fs.unlink(file('history.md'))
    const beforeBytes = await treeFiles(store.root)
    const beforeHistory = (await s.list()).items
    assert.equal(beforeHistory.length,1,phase)
    const failing = new MemoryStore({ env, hooks: { failAt: step=>step===phase } })
    const failingSnapshots = new SnapshotStore({ env, store: failing, fileOps: ops })
    const result = await failingSnapshots.restore(id)
    assert.equal(result.ok,false,phase)
    assert.equal(result.error,'internal',phase)
    assert.match(result.message,new RegExp('Injected storage failure at phase '+phase),phase)
    const afterFailure = (await s.list()).items
    assert.equal(afterFailure.length,beforeHistory.length+1,phase)
    assert.deepEqual(afterFailure.slice(0,-1),beforeHistory,phase)
    const backup = afterFailure.at(-1)
    assert.equal((await s.read(backup.id,'identity.md')).content,currentRaw,phase)
    assert.equal((await s.read(backup.id,'notes/a.md')).content,'新笔记',phase)
    assert.equal((await s.read(backup.id,'extra.md')).content,'后来新增',phase)
    assert.equal((await s.read(backup.id,'history.md')).error,'snapshot_not_found',phase)
    assert.equal((await s.read(id,'identity.md')).content,'\uFEFF'+historyRaw,phase)
    assert.deepEqual(await treeFiles(store.root),beforeBytes,phase)
    assert.deepEqual(await fs.readdir(store.journalRoot).catch(()=>[]),[],phase)
    const retried = await s.restore(id)
    assert.equal(retried.ok,true,retried.message)
    const expected = new Map()
    for (const entry of original.files) expected.set(entry.path,Buffer.from((await s.read(id,entry.path)).content,'utf8'))
    assert.deepEqual(await treeFiles(store.root),expected,phase)
    assert.deepEqual((await s.list()).items,afterFailure,phase)
  }
})
