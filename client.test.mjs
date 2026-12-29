import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { library } from './tests/product/library.mjs'
import { mount } from './tests/product/page.mjs'

const source = readFileSync(new URL('./client.js', import.meta.url), 'utf8')
const compact = source.replace(/\s+/g, ' ')

const REACT_EXPORTS = ['createElement', 'useEffect', 'useRef', 'useState']
const PRIMITIVE_EXPORTS = ['Switch', 'SegmentedTabs', 'Input', 'Button', 'MarkdownText', 'Modal', 'RiskConfirmation', 'Toast']

function countMatches(text, pattern) {
  return (text.match(pattern) || []).length
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function trackedExports(names, log) {
  const exported = {}
  for (const name of names) {
    Object.defineProperty(exported, name, {
      enumerable: true,
      get() {
        log.push(name)
        return function trackedExport() {
          throw new Error(name + ' must not be called during module registration')
        }
      },
    })
  }
  return exported
}

// A deliberately minimal stand-in for React and the primitives package.
// Nothing here renders or executes hooks; the factory must only destructure
// the two allowed modules and register the settings section. No DOM is
// provided to the sandbox, so any DOM access during registration would fail.
function loadModule() {
  let definition = null
  const requireCalls = []
  const reactAccess = []
  const primitiveAccess = []
  const react = trackedExports(REACT_EXPORTS, reactAccess)
  const primitives = trackedExports(PRIMITIVE_EXPORTS, primitiveAccess)
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(value) { definition = value },
      },
    },
    fetch() { throw new Error('fetch must not be called during module registration') },
  }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  assert.ok(definition, 'window.__ModuleLoader__.load should receive the module definition')
  assert.equal(typeof definition.factory, 'function')
  const exported = definition.factory((specifier) => {
    requireCalls.push(specifier)
    if (specifier === 'react') return react
    if (specifier === '@deepseek-ai/dsh-client-ui-primitives/client') return primitives
    throw new Error('unexpected require: ' + specifier)
  })
  return { definition, exported, requireCalls, reactAccess, primitiveAccess }
}

test('loader：模块 id 为 dsh-memory-together，且只允许 react 与 DSH primitives/client 两个 require', () => {
  assert.equal(countMatches(source, /window\.__ModuleLoader__\.load\(/g), 1)
  assert.match(source, /window\.__ModuleLoader__\.load\(\{\s*id:"dsh-memory-together",\s*factory\(require\)\s*\{/)

  const requires = source.match(/\brequire\s*\(([^)]*)\)/g) || []
  assert.deepEqual(requires, ['require("react")', 'require("@deepseek-ai/dsh-client-ui-primitives/client")'])
  const specifiers = [...new Set((source.match(/['"](react|@deepseek-ai\/[^'"]+)['"]/g) || []).map((item) => item.slice(1, -1)))]
  assert.deepEqual(specifiers.sort(), ['@deepseek-ai/dsh-client-ui-primitives/client', 'react'].sort())
  assert.doesNotMatch(source, /\bimport\s*\(/)
  assert.doesNotMatch(source, /\bXMLHttpRequest|\bsendBeacon|\bWebSocket|\bEventSource/)
  assert.doesNotMatch(source, /https?:\/\//)
  assert.doesNotMatch(source, /\burl\s*\(/)

  const { definition, requireCalls, reactAccess, primitiveAccess } = loadModule()
  assert.equal(definition.id, 'dsh-memory-together')
  assert.deepEqual(requireCalls, ['react', '@deepseek-ai/dsh-client-ui-primitives/client'])
  assert.deepEqual([...new Set(reactAccess)].sort(), [...REACT_EXPORTS].sort())
  assert.deepEqual([...new Set(primitiveAccess)].sort(), [...PRIMITIVE_EXPORTS].sort())
})

test('组件复用：使用 DSH Switch、SegmentedTabs、Input、Button、MarkdownText、Modal、RiskConfirmation、Toast，不重复实现', () => {
  for (const name of PRIMITIVE_EXPORTS) {
    assert.ok(source.includes('h(' + name + ','), 'missing DSH primitive render: ' + name)
    assert.equal(
      new RegExp('\\bfunction\\s+' + escapeRegExp(name) + '\\s*\\(').test(source),
      false,
      'must not define a local replacement for ' + name,
    )
    assert.equal(
      new RegExp('\\bconst\\s+' + escapeRegExp(name) + '\\s*=').test(source),
      false,
      'must not define a local replacement for ' + name,
    )
  }
  assert.doesNotMatch(source, /role:'switch'/)
  assert.doesNotMatch(source, /type:'checkbox'/)
  assert.doesNotMatch(source, /mt-switch-track|mt-tab is-active/)
})

test('API：唯一设置路由，POST + 自定义头 + JSON，只调用契约内动作', () => {
  assert.equal(countMatches(source, /\/memory-together\/settings/g), 1)
  assert.match(source, /SETTINGS_ENDPOINT\s*=\s*'\/memory-together\/settings'/)
  assert.deepEqual([...new Set(source.match(/\/[a-z-]+-together\/[a-z-]+/g) || [])], ['/memory-together/settings'])
  assert.equal(countMatches(source, /X-Memory-Together-Settings/g), 1)
  assert.match(source, /'X-Memory-Together-Settings'\s*:\s*'1'/)
  assert.match(source, /'Content-Type'\s*:\s*'application\/json'/)
  assert.equal(countMatches(source, /\bfetch\s*\(/g), 1)
  assert.match(source, /method:'POST'/)
  assert.match(source, /headers:SETTINGS_HEADERS/)
  assert.match(source, /body:JSON\.stringify\(Object\.assign\(\{action:action\},fields\|\|\{\}\)\)/)

  const actions = ['space', 'file-read', 'search', 'snapshot-list', 'snapshot-read', 'snapshot-restore', 'clear', 'on', 'off']
  const called = [...source.matchAll(/\bapi\(\s*['"]([a-z-]+)['"]/g)].map((match) => match[1])
  assert.deepEqual([...new Set(called)].sort(), [...actions].sort())
  assert.doesNotMatch(source,/\.message\b|\.stack\b|dangerouslySetInnerHTML/)
  assert.match(source,/omitHtml:true/)
})

test('snapshot requests preserve id, path and whole library scope', async t => {
  const db = await library(t)
  await db.put('identity.md', '# 旧安排\n\n> 旧摘要\n\n旧正文')
  await db.put('notes/a.md', '旧笔记')
  const archived = await db.capture()
  await db.put('identity.md', '# 新安排\n\n> 新摘要\n\n新正文')
  await db.put('notes/a.md', '新笔记')

  const ui = await mount(db.send)
  ui.tab('history')
  await ui.settle()
  await ui.keyed('snapshot:' + archived).click()
  await ui.settle()
  await ui.keyed('row:identity.md').click()
  await ui.settle()
  ui.click('恢复这份记忆')
  ui.render()
  await ui.click('恢复')
  await ui.settle()
  assert.deepEqual(ui.calls.filter(call => call.action === 'snapshot-restore'), [
    { action: 'snapshot-restore', id: archived, path: 'identity.md' },
  ])

  const whole = await mount(db.send)
  whole.tab('history')
  await whole.settle()
  await whole.keyed('snapshot:' + archived).click()
  await whole.settle()
  whole.click('恢复全部记忆')
  whole.render()
  await whole.click('全部恢复')
  await whole.settle()
  const restores = whole.calls.filter(call => call.action === 'snapshot-restore')
  assert.deepEqual(restores, [{ action: 'snapshot-restore', id: archived }])
  assert.equal('path' in restores[0], false)
})

test('A V2 retains host controls, native theme, sticky narrow layout and safe interaction',()=>{
  for(const token of ['@container','position:sticky','--dsw-alias-settings-card-fill','prefers-reduced-motion',
    ':focus-visible','-webkit-line-clamp:2','onCompositionStart','onCompositionEnd','ArrowDown','ArrowUp',
    'data-modal-autofocus','scrollTop','getBoundingClientRect','preventScroll','CSS.highlights','nextCursor'])
    assert.ok(source.includes(token),token)
  assert.doesNotMatch(source,/type:'submit'|mt-brand|mt-switch-state|mt-danger-zone/)
})

function translate(key,args={}) {
  return clientHelpers().dictionaries.zh[key].replace(/\{(\w+)\}/g,(_,name)=>args[name])
}

test('locale registry, bilingual placeholders, menu thunk and disposal',()=>{
  const {exported}=loadModule()
  const cleanup=[]
  let entry,dict,lang='zh'
  exported.apply({
    effect(fn){cleanup.push(fn())},
    locale:{
      register(ns,d){assert.equal(ns,'memory-together');dict=d;return ()=>{dict=null}},
      bind:()=>key=>dict[lang][key],
    },
    slots:{inject:(_,fn)=>fn(),register:meta=>{entry=meta;return ()=>{entry=null}}},
  })
  assert.equal(entry.name,'settings.section')
  assert.equal(entry.label(),'一起记忆')
  lang='en'
  assert.equal(entry.label(),'Memory Together')
  for(const [key,value] of Object.entries(dict.zh)){
    assert.ok(dict.en[key]&&!/[\u4e00-\u9fff]/.test(dict.en[key]),key)
    const params=text=>[...text.matchAll(/\{(\w+)\}/g)].map(m=>m[1]).sort()
    assert.deepEqual(params(value),params(dict.en[key]),key)
  }
  cleanup.reverse().forEach(fn=>fn())
  assert.equal(entry,null)
  assert.equal(dict,null)
})

test('explicit title identical to built-in English remains user content',()=>{
  const {titleFor,dictionaries}=clientHelpers()
  const file={path:'material.md',name:'Material living conditions'}
  assert.equal(titleFor(file,translate),'生活条件')
  assert.equal(titleFor(file,k=>dictionaries.en[k]),'Living conditions')
  assert.equal(titleFor({...file,customTitle:true},translate),file.name)
  assert.equal(titleFor({path:'nested/free.md'},translate),'free.md')
})

test('rendering strips remote image syntax outside code and rejects unsafe related targets',()=>{
  const {neutralizeMarkdownImages,extractLinks}=clientHelpers()
  const image='![probe](https://example.org/a.png)'
  assert.equal(neutralizeMarkdownImages(image,translate),'probe')
  assert.equal(neutralizeMarkdownImages('~~~\n'+image+'\n~~~',translate),'~~~\n'+image+'\n~~~')
  for(const path of ['../a.md','%2e%2e/a.md','/root.md','a.txt','file:a.md','.hidden/a.md','identity.md']){
    assert.equal(extractLinks('[link]('+path+')','identity.md').length,0,path)
  }
})

test('guidance respects explicit requests and distinguishes drafts and single tasks from user traits',()=>{
  const text=readFileSync(new URL('./guidance.md',import.meta.url),'utf8')
  for(const pattern of [/explicit.*remember/i,/single task/i,/AI drafts/i,/evidence fields/i,/child.*summar/i,/verify/i]) assert.ok(pattern.test(text),String(pattern))
})

// Execute the actual client helpers in the loader sandbox. This does not
// emulate browser rendering, host permissions, focus or network behavior.
function clientHelpers() {
  let definition
  vm.runInNewContext(source.replace(' function Page({t}) {',
    ' return {prepareDocument,extractLinks,groupSnapshots,dictionaries,titleFor,neutralizeMarkdownImages}; function Page({t}) {'),
    {window:{__ModuleLoader__:{load(v){definition=v}}}})
  return definition.factory(()=>({}))
}

test('current topic bodies keep intentional metadata examples, historical files use their own view',()=>{
  const {prepareDocument}=clientHelpers()
  const body='---\nname: "example"\n---\n\ntext'
  assert.equal(prepareDocument(body,{name:'real',description:'topic'},'','identity.md').body,body)
  assert.equal(prepareDocument('archived',{view:{body,name:'Historical'}},'','identity.md').body,body)
})

test('all local linked files remain reachable, remote links ignored',()=>{
  const body=Array.from({length:45},(_,i)=>'[item](notes/'+i+'.md)').join('\n')
  const links=clientHelpers().extractLinks(body+'\n[remote](https://example.org/a.md)','identity.md')
  assert.equal(links.length,45)
  assert.equal(links.at(-1).path,'notes/44.md')
})

test('history groups in local date order with deletion summaries',()=>{
  const rows=clientHelpers().groupSnapshots([2,1,3].map(i=>({
    id:String(i),createdAt:new Date(2026,0,i===3?2:1,i).getTime(),
    files:i===1?[{path:'gone.md',sha256:'v'}]:[]
  })),translate,'zh')
  assert.equal(rows.length,2)
  assert.equal(rows[0].items[0].item.id,'3')
  assert.equal(rows[1].items[0].summary,'gone.md')
})

test('settings can request the next search page instead of hiding the cursor',()=>{
  assert.ok(source.includes('加载更多') && /lookup\(matches.nextCursor\)/.test(source))
  assert.ok(source.includes('file.hasContent'))
  assert.ok(source.includes('result.partial'))
})

// Run the registered Page's callbacks with hook slots and a controlled
// transport. No DOM or implicit emulation of the DSH primitives.
async function mountSettings(request) {
  const dict=clientHelpers().dictionaries.zh
  const translate=(key,args={})=>dict[key].replace(/\{(\w+)\}/g,(_,name)=>args[name])
  let definition,Page,cursor=0
  const slots=[],effects=[]
  const hooks={
    createElement:(type,props,...children)=>({type,props:props||{},children}),
    useRef(value){const i=cursor++;return slots[i]??={current:value}},
    useState(initial){
      const i=cursor++
      if(!(i in slots)) slots[i]=typeof initial==='function'?initial():initial
      return [slots[i],value=>{slots[i]=typeof value==='function'?value(slots[i]):value}]
    },
    useEffect(effect,deps){
      const i=cursor++,previous=slots[i]
      if(previous&&deps&&deps.every((v,j)=>Object.is(v,previous.deps[j]))) return
      effects.push(()=>{previous?.cleanup?.();slots[i]={deps,cleanup:effect()}})
    },
  }
  vm.runInNewContext(source,{
    setTimeout,clearTimeout,window:{__ModuleLoader__:{load(value){definition=value}}},
    fetch:async(_,options)=>{
      const payload=await request(JSON.parse(options.body))
      return {ok:true,json:async()=>payload}
    },
  })
  const primitives=Object.fromEntries(PRIMITIVE_EXPORTS.map(name=>[name,name]))
  definition.factory(id=>id==='react'?hooks:primitives).apply({
    effect:fn=>fn(),locale:{register:()=>{},bind:()=>translate},
    slots:{inject:(_,fn)=>fn(),register:(_,page)=>{Page=page}},
  })
  function render(){
    cursor=0
    const nodes=[]
    function walk(node){
      if(!node?.children)return
      nodes.push(node)
      if(node.props.footer)walk(node.props.footer)
      node.children.flat(Infinity).forEach(walk)
    }
    walk(Page({t:translate}))
    effects.splice(0).forEach(effect=>effect())
    return (type,label)=>nodes.find(n=>n.type===type&&(!label||n.children.includes(label)))?.props
  }
  render()
  await new Promise(resolve=>setImmediate(resolve))
  return render
}

for(const persisted of [false,true]) test('switch rechecks persisted value after lost response '+persisted,async()=>{
  let enabled=true
  const calls=[]
  const render=await mountSettings(({action})=>{
    calls.push(action)
    if(action==='space') return {enabled,memory:{roots:[]}}
    if(action==='snapshot-list') return {items:[]}
    if(action==='off'){
      if(persisted) enabled=false
      throw Error('response lost')
    }
    throw Error(action)
  })
  assert.equal(render()('Switch').checked,true)
  const pending=render()('Switch').onChange(false)
  assert.equal(render()('Switch').disabled,true)
  await pending
  assert.equal(render()('Switch').checked,enabled)
  assert.deepEqual(calls.slice(-2),['off','space'])
})

test('unacknowledged or cancelled confirmation never sends clear',async()=>{
  const calls=[]
  const render=await mountSettings(({action})=>{
    calls.push(action)
    return action==='space'?{enabled:false,memory:{roots:[]}}:{items:[]}
  })
  render()('Button','清空全部记忆').onClick()
  const dialog=render()('RiskConfirmation')
  assert.ok(dialog.open)
  await dialog.onConfirm()
  dialog.onCancel()
  assert.equal(render()('RiskConfirmation').open,false)
  assert.equal(calls.includes('clear'),false)
  render()('Button','清空全部记忆').onClick()
  render()('RiskConfirmation').onAcknowledgedChange(true)
  await render()('RiskConfirmation').onConfirm()
  assert.equal(calls.filter(v=>v==='clear').length,1)
})

test('all eight DSH languages supply complete memory translations',()=>{
  const {dictionaries:dict}=clientHelpers()
  const languages=['zh','en','ja','es','fr','de','ru','pt']
  assert.deepEqual(Object.keys(dict),languages)
  for(const lang of languages){
    assert.equal(dict[lang].language,lang)
    assert.deepEqual(Object.keys(dict[lang]),Object.keys(dict.zh))
    for(const [key,value] of Object.entries(dict[lang])){
      assert.ok(value.trim(),key)
      if(!['zh','ja'].includes(lang))assert.doesNotMatch(value,/[\u4e00-\u9fff]/,key)
      const params=text=>[...text.matchAll(/\{(\w+)\}/g)].map(m=>m[1]).sort()
      assert.deepEqual(params(value),params(dict.zh[key]),key)
    }
  }
})
