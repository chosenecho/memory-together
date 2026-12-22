import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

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

function sliceBetween(text, startMarker, endMarker) {
  const start = text.indexOf(startMarker)
  assert.notEqual(start, -1, 'missing marker: ' + startMarker)
  const end = text.indexOf(endMarker, start + startMarker.length)
  assert.notEqual(end, -1, 'missing end marker: ' + endMarker)
  return text.slice(start, end)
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
  assert.match(source, /function Icon\(/) // 保留自有 Icon
  assert.match(source, /const ICONS=\{/)

  const switchCall = sliceBetween(source, 'h(Switch,{', '})')
  for (const prop of ['checked:', 'onChange:', 'label:', 'disabled:']) {
    assert.ok(switchCall.includes(prop), 'Switch missing prop ' + prop)
  }
  assert.match(compact, /h\(SegmentedTabs,\{ items:MEMORY_TABS, value:tab, onChange:changeTab, label:'Memory Together 记忆视图'/)
  const inputCall = sliceBetween(source, "h(Input,{", '})')
  for (const prop of ["type:'search'", 'value:queryInput', 'onChange:', "placeholder:'搜索记忆中的关键词'", "'aria-label':'搜索记忆'", 'icon:h(Icon']) {
    assert.ok(inputCall.includes(prop), 'Input missing prop ' + prop)
  }
  assert.ok(countMatches(source, /\bh\(Button,\{/g) >= 12)
  assert.match(source, /h\(Button,\{type:'submit'/)
  assert.match(source, /h\(Button,\{type:'button',variant:'primary',disabled:busy==='restore',onClick:confirmRestore\}/)
  assert.match(compact, /h\(MarkdownText,\{text:doc\.body,labels:MARKDOWN_LABELS,omitHtml:true,textInteractionSource:true\}\)/)
  assert.match(source, /h\(Modal,\{/)
  assert.match(source, /h\(RiskConfirmation,\{/)
  assert.match(source, /h\(Toast,\{/)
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
  assert.equal(countMatches(source, /api\('file-read',\{path:path\}\)/g), 1)
  assert.equal(countMatches(source, /api\('search',\{query:q\}\)/g), 1)
  assert.match(source, /return turnOn\?api\('on'\):api\('off'\)/)
  assert.equal(countMatches(source, /api\('snapshot-list'\)/g), 1)
  assert.equal(countMatches(source, /api\('snapshot-read',\{id:id,path:path\}\)/g), 1)
  assert.equal(countMatches(source, /api\('snapshot-restore'/g), 1)
  assert.equal(countMatches(source, /api\('clear'\)/g), 1)
  assert.equal(countMatches(source, /await api\('space'\)/g), 1)
  assert.equal(countMatches(source, /await refreshSpace\(\)/g), 2)
  assert.equal(countMatches(source, /Promise\.all\(\[refreshSpace\(\),refreshSnapshots\(\)\]\)/g), 2)
})

test('snapshots API：列表、读取与单文件/整库恢复字段符合现有契约', () => {
  const listFn = sliceBetween(source, 'async function listSnapshots()', 'async function readSnapshotFile(')
  assert.match(compact, /const result=await api\('snapshot-list'\)/)
  assert.match(listFn, /Array\.isArray\(result\.items\)/)
  assert.match(listFn, /throw failure\('bad_response'\)/)

  const readFn = sliceBetween(source, 'async function readSnapshotFile(', 'function restoreSnapshot(')
  assert.match(readFn, /api\('snapshot-read',\{id:id,path:path\}\)/)
  assert.match(readFn, /typeof result\.content!=='string'/)
  assert.match(readFn, /content:result\.content/)

  const restoreFn = sliceBetween(source, 'function restoreSnapshot(', 'function fmtSize(')
  assert.match(restoreFn, /const fields=\{id:id\}/)
  assert.match(restoreFn, /if\(typeof filePath==='string'&&filePath\) fields\.path=filePath/)
  assert.match(restoreFn, /return api\('snapshot-restore',fields\)/)

  // snapshot-restore 只在 restoreSnapshot 内调用一次，整库恢复不携带 path 字段。
  assert.equal(countMatches(source, /api\('snapshot-restore'/g), 1)
  assert.match(source, /const filePath=target\.kind==='file'\?target\.path:undefined/)
  assert.match(source, /await restoreSnapshot\(target\.snapshot\.id,filePath\)/)
})

test('响应字段：按契约读取 space / file / search / snapshots 数据', () => {
  for (const pattern of [
    /space&&space\.enabled/,
    /space&&space\.memory&&Array\.isArray\(space\.memory\.roots\)\?space\.memory\.roots:\[\]/,
    /topicDisplayName\(item\.path,item\.name\)/,
    /typeof item\.description==='string'/,
    /typeof file\.content==='string'/,
    /Array\.isArray\(result\.results\)/,
    /result\.nextCursor/,
    /item\.snippet\|\|item\.description/,
    /result\.enabled/,
    /Array\.isArray\(result\.items\)/,
    /typeof result\.content!=='string'/,
    /Array\.isArray\(activeSnapshot\.files\)/,
  ]) {
    assert.match(source, pattern)
  }
})

test('顶部设置行常驻：长期记忆 Switch 切换、提交禁用、失败恢复并重试', () => {
  const page = sliceBetween(source, 'function Page()', 'return {inject:')
  assert.equal(countMatches(page, /h\(Switch,\{/g), 1)
  assert.ok(page.indexOf("className:'mt-panel mt-toggle-row'") < page.indexOf('h(SegmentedTabs,'), 'toggle row must precede tabs')
  assert.ok(page.indexOf('h(SegmentedTabs,') < page.indexOf("className:'mt-danger-zone'"), 'clear action must be below tabs')
  assert.match(compact, /h\(Switch,\{ checked:displayedEnabled, onChange:next=>toggleMemory\(next\), label:'记忆总开关', describedBy:'mt-toggle-desc', disabled:!space\|\|busyAny\|\|loadingInitial \}\)/)
  assert.ok(compact.includes("const serverEnabled=!!(space&&space.enabled) const displayedEnabled=pendingEnabled!==null?pendingEnabled:serverEnabled"))

  const toggleFn = sliceBetween(source, 'async function toggleMemory(next)', 'function retryToggle()')
  for (const piece of [
    "if(lock.current||!space) return",
    'lock.current=\'toggle\'',
    "setBusy('toggle')",
    'setPendingEnabled(desired)',
    'setToggleError(null)',
    'const result=await switchMemory(desired)',
    'setPendingEnabled(null)',
    'setToggleError({error:err,desired:desired})',
    "lock.current=''",
    "setBusy('')",
  ]) {
    assert.ok(toggleFn.includes(piece), 'toggleMemory missing: ' + piece)
  }
  // 失败时先清除乐观状态，再向服务器核对开关。
  const catchPart = toggleFn.slice(toggleFn.indexOf('} catch (err) {'))
  assert.ok(catchPart.includes('setPendingEnabled(null)'))
  assert.ok(catchPart.includes('setToggleError({error:err,desired:desired})'))
  assert.equal(catchPart.includes('setSpace('), false)

  const retryFn = sliceBetween(source, 'function retryToggle()', 'function openRestoreFile(')
  assert.match(retryFn, /if\(toggleError\) toggleMemory\(toggleError\.desired\)/)
  assert.match(compact, /toggleError&&h\(ErrorBanner,\{error:toggleError\.error,onRetry:retryToggle,onDismiss:\(\)=>setToggleError\(null\)\}\)/)
})

test('标签页：两个 DSH SegmentedTabs，默认当前记忆，关闭记忆仍可查看/搜索/恢复/清空', () => {
  assert.match(source, /const \[tab,setTab\]=useState\('current'\)/)
  const tabs = sliceBetween(source, 'const MEMORY_TABS=[', 'function failure(')
  assert.match(tabs, /value:'current',label:'当前记忆'/)
  assert.match(tabs, /value:'history',label:'历史快照'/)
  assert.ok(tabs.indexOf("label:'当前记忆'") < tabs.indexOf("label:'历史快照'"))
  assert.match(source, /id:'mt-panel-current',role:'tabpanel','aria-labelledby':'mt-tab-current',hidden:tab!=='current'/)
  assert.match(source, /id:'mt-panel-history',role:'tabpanel','aria-labelledby':'mt-tab-history',hidden:tab!=='history'/)

  assert.ok(source.includes('已关闭长期记忆。已有记忆和快照会保留，正在执行的操作可能继续完成。'))
  assert.match(compact, /space&&!displayedEnabled&&h\('div',\{className:'mt-notice',role:'status'\},MEMORY_OFF_NOTICE\)/)
  assert.doesNotMatch(source, /disabled:\s*!?enabled|disabled:\s*!displayedEnabled|disabled:\s*!space\.enabled/)
  const currentMemory = sliceBetween(source, 'function CurrentMemory(', 'function HistoryView(')
  assert.equal(/if\s*\(!?enabled\s*\)\s*return/.test(currentMemory), false)
  assert.match(currentMemory, /space&&space\.memory&&Array\.isArray\(space\.memory\.roots\)/)
  const historyView = sliceBetween(source, 'function HistoryView(', 'function Page()')
  assert.equal(/if\s*\(!?enabled\s*\)\s*return/.test(historyView), false)
})

test('当前记忆：九主题按后端顺序单列、两行摘要、空主题文案', () => {
  const currentMemory = sliceBetween(source, 'function CurrentMemory(', 'function HistoryView(')
  assert.match(currentMemory, /roots\.map\(\(root,index\)=>\{/)
  assert.match(currentMemory, /const name=topicDisplayName\(item\.path,item\.name\)\|\|item\.path\|\|''/)
  assert.match(currentMemory, /const empty=isTopicEmpty\(description\)/)
  assert.match(currentMemory, /empty\?'暂无记忆':description/)
  assert.match(currentMemory, /className:'mt-topic-list'/)
  assert.match(source, /\.mt-topic-list,[^{]*\{display:flex;flex-direction:column;/)
  assert.match(source, /\.mt-topic-desc\{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;/)
  assert.doesNotMatch(source, /grid-template-columns:repeat\(auto-fill/)
  assert.doesNotMatch(source, /className:'mt-cards'/)
  assert.match(source, /const EMPTY_DESCRIPTION='No entries yet\.'/)
  assert.match(compact, /function isTopicEmpty\(description\) \{ const text=typeof description==='string'\?description\.trim\(\):'' return !text\|\|text===EMPTY_DESCRIPTION \}/)
})

test('搜索：DSH Input 与按钮/Enter 发起，高亮关键词，无结果文案，清空恢复列表', () => {
  const currentMemory = sliceBetween(source, 'function CurrentMemory(', 'function HistoryView(')
  assert.match(currentMemory, /h\('form',\{className:'mt-search',role:'search',onSubmit:submitSearch\}/)
  assert.match(compact, /h\(Input,\{ className:'mt-search-input', type:'search', value:queryInput, onChange:event=>handleQueryChange\(event\.target\.value\)/)
  assert.match(compact, /h\(Button,\{type:'submit',variant:'primary',disabled:searching\|\|!queryInput\.trim\(\)\},searching\?'搜索中…':'搜索'\)/)
  assert.match(currentMemory, /api\('search',\{query:q\}\)/)
  assert.match(currentMemory, /if\(search\.status==='loading'&&search\.query===q\) return/)
  assert.match(currentMemory, /if\(event&&typeof event\.preventDefault==='function'\) event\.preventDefault\(\)/)
  assert.match(source, /function highlightText\(text,query\) \{/)
  assert.match(source, /parts\.push\(h\('mark',\{key:'mt-hl-'\+markIndex,className:'mt-highlight'\}/)
  assert.ok(countMatches(currentMemory, /highlightText\(/g) >= 3)
  assert.match(currentMemory, /h\(Empty,\{icon:'search',title:'没有找到相关记忆'/)

  const clearFn = sliceBetween(currentMemory, 'function clearSearch()', 'function handleQueryChange(')
  assert.match(clearFn, /setQueryInput\(''\)/)
  assert.match(clearFn, /setSubmitted\(''\)/)
  assert.match(clearFn, /setSearch\(\{status:'idle'/)
  assert.match(clearFn, /pendingScroll\.current='list'/)
  const changeFn = sliceBetween(currentMemory, 'function handleQueryChange(', 'function submitSearch(')
  assert.match(changeFn.replace(/\s+/g, ' '), /if\(!value\.trim\(\)\) \{ setSubmitted\(''\)/)
})

test('只读视图：DSH MarkdownText(omitHtml)，隐藏 front matter，不自动加载图片或外部资源', () => {
  assert.match(source, /h\(MarkdownText,\{text:doc\.body,labels:MARKDOWN_LABELS,omitHtml:true,textInteractionSource:true\}\)/)
  assert.match(compact, /const MARKDOWN_LABELS=\{ code:\{copyLabel:'复制代码',copiedLabel:'已复制'\}, footnotes:'脚注' \}/)
  assert.match(source, /function stripFrontMatter\(raw\) \{/)
  assert.match(source, /function prepareDocument\(raw,meta,fallbackName,path\) \{/)
  assert.ok(sliceBetween(source, 'function prepareDocument(', 'function highlightText(').includes('stripFrontMatter(raw)'))
  assert.ok(sliceBetween(source, 'function prepareDocument(', 'function highlightText(').includes('neutralizeMarkdownImages(parsed.body)'))
  assert.match(source, /const doc=prepareDocument\(raw,file,fallbackName,path\)/)
  assert.match(source, /function neutralizeMarkdownImages\(text\) \{/)
  assert.match(source, /function replaceImageSyntax\(segment\) \{/)
  assert.ok(source.includes("alt||'（图片）'"))

  // 只读：不提供编辑正文控件，不注入 HTML，不使用浏览器原生弹窗。
  assert.doesNotMatch(source, /<textarea/i)
  assert.doesNotMatch(source, /contentEditable|contenteditable|designMode|execCommand/i)
  assert.doesNotMatch(source, /dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML/)
  assert.doesNotMatch(source, /\beval\s*\(|new Function/)
  assert.doesNotMatch(source, /\b(?:window\.)?(?:confirm|prompt|alert)\s*\(/)
  assert.equal(countMatches(source, /h\(\s*['"]input['"]/g), 0)
  assert.equal(countMatches(source, /h\(\s*['"]textarea['"]/g), 0)
  assert.equal(countMatches(source, /h\(\s*['"]img['"]/g), 0)

  // 不传图片/文件词表，不出现外部资源 URL 或 CSS url()。
  assert.equal(/\bpathImages\b|\bfileImages\b/.test(source), false)
  assert.doesNotMatch(source, /https?:\/\//)
  assert.doesNotMatch(source, /\burl\s*\(/)
  assert.match(source, /h\('div',\{className:'mt-markdown-body',tabIndex:0,role:'region','aria-label':'记忆正文，只读'\}/)
})

test('关联 .md 文件：保留链接解析安全边界与按钮，当前文件仍走 file-read', () => {
  assert.match(source, /function resolveLinkedPath\(currentPath,target\) \{/)
  assert.match(source, /function extractLinks\(content,currentPath\) \{/)
  assert.match(source, /if\(!raw\|\|raw\.indexOf\('\\\\'\)!==-1\) return null/)
  assert.match(source, /raw=raw\.slice\(1\)/)
  assert.match(source, /if\(raw\.charAt\(0\)==='\/'\|\|\/\^\[a-zA-Z\]\[a-zA-Z0-9\+\.-\]\*:\/\.test\(raw\)\) return null/)
  assert.match(source.replace(/\s+/g, ' '), /if\(part==='\.\.'\) \{ if\(!base\.length\) return null/)
  assert.match(source, /if\(part\.charAt\(0\)==='\.'\) return null/)
  assert.match(source, /if\(resolved\.length>320\|\|!\/\\\.md\$\/i\.test\(resolved\)\) return null/)
  assert.match(source, /if\(resolved===String\(currentPath\|\|''\)\) return null/)
  // The executable test below checks reachability beyond forty links.

  const memoryFile = sliceBetween(source, 'function MemoryFile(', 'function CurrentMemory(')
  assert.match(memoryFile, /const pending=isSnapshot\?readSnapshotFile\(fileId,path\):readFile\(path\)/)
  assert.match(memoryFile, /const links=extractLinks\(doc\.body,path\)\.filter/)
  assert.match(memoryFile, /h\('span',\{className:'mt-links-title'\},'正文中链接到的文件'\)/)
  assert.match(memoryFile, /links\.map\(link=>h\(Button,\{key:link\.path,type:'button',variant:'outline',size:'sm',className:'mt-link'/)
  assert.match(memoryFile, /'data-focus-key':'link:'\+path\+':'\+link\.path/)
  assert.match(memoryFile, /onClick:\(\)=>onOpenLinked\(link\.path,link\.label\)/)
  assert.match(source.replace(/\s+/g, ' '), /async function readFile\(path\) \{ const result=await api\('file-read',\{path:path\}\)/)
})

test('阅读路径与返回：保留搜索词、滚动位置、焦点，支持上一级文件', () => {
  const currentMemory = sliceBetween(source, 'function CurrentMemory(', 'function HistoryView(')
  assert.match(currentMemory, /const \[queryInput,setQueryInput\]=useState\(''\)/)
  assert.match(currentMemory, /const \[submitted,setSubmitted\]=useState\(''\)/)
  assert.match(currentMemory, /const \[detailStack,setDetailStack\]=useState\(\[\]\)/)
  assert.match(currentMemory, /const scrollPositions=useRef\(\{\}\)/)
  assert.match(currentMemory, /const pendingScroll=useRef\(null\)/)
  assert.match(currentMemory, /element\.scrollTop=typeof saved==='number'\?saved:0/)
  assert.match(currentMemory, /scrollPositions\.current\[currentViewKey\(\)\]=element\.scrollTop/)
  assert.match(currentMemory, /const backLabel=parent\?'返回上一级文件':from==='search'\?'返回搜索结果':'返回主题'/)
  assert.match(currentMemory, /const remaining=detailStack\.slice\(0,-1\)/)
  assert.doesNotMatch(currentMemory, /function backDetail\(\) \{[^}]*setQueryInput|function backDetail\(\) \{[^}]*setSubmitted/)
  assert.match(currentMemory, /if\(last\.backFocusKey\) requestFocus\(last\.backFocusKey\)/)
  assert.match(currentMemory, /h\('div',\{hidden:detailStack\.length>0\},listBody\)/)
  assert.match(currentMemory, /searchForm,\s*h\('div',\{hidden:detailStack\.length>0\},listBody\)/)
  assert.match(currentMemory, /requestFocus\('current-back:'\+entry\.id\)/)
})

test('历史快照：本地日期分组时间倒序，变化路径摘要超过 3 项用「等 N 项」，空列表文案', () => {
  const grouping = sliceBetween(source, 'function formatLocalDateKey(', 'function safeDecode(')
  assert.match(grouping, /date\.getFullYear\(\)\+'-'\+pad2\(date\.getMonth\(\)\+1\)\+'-'\+pad2\(date\.getDate\(\)\)/)
  assert.match(grouping, /date\.getFullYear\(\)\+'年'\+\(date\.getMonth\(\)\+1\)\+'月'\+date\.getDate\(\)\+'日'/)
  assert.match(grouping, /valid\.sort\(\(left,right\)=>\{/)
  assert.match(grouping, /return left\.createdAt-right\.createdAt/)
  assert.match(grouping, /summaries\[valid\[index\]\.id\]=summarizeSnapshotChanges\(valid\[index\],index>0\?valid\[index-1\]:null\)/)
  assert.match(grouping, /for\(let index=valid\.length-1;index>=0;index-=1\) \{/)
  assert.match(grouping, /const key=formatLocalDateKey\(item\.createdAt\)/)
  assert.match(grouping, /if\(last&&last\.key===key\) last\.items\.push\(row\)/)
  assert.match(grouping, /if\(names\.length>3\) return names\.slice\(0,2\)\.join\('、'\)\+'等 '\+names\.length\+' 项'/)
  assert.match(grouping, /return names\.join\('、'\)/)
  assert.match(grouping, /function snapshotChangePaths\(current,previous\) \{/)
  assert.match(grouping, /previousMap\[item\.path\]!==item\.sha256/)
  assert.match(grouping, /!Object\.prototype\.hasOwnProperty\.call\(currentMap,item\.path\)/)

  const historyView = sliceBetween(source, 'function HistoryView(', 'function Page()')
  assert.match(historyView, /const groups=groupSnapshots\(items\)/)
  assert.match(historyView, /h\('span',\{className:'mt-snapshot-time'\},formatClock\(snapshot\.createdAt\)\)/)
  assert.match(historyView, /h\('span',\{className:'mt-snapshot-changes'\},row\.summary\)/)
  assert.match(historyView, /h\(Empty,\{icon:'clock',title:'暂无历史快照'/)
})

test('快照详情：列出当时全部文件，复用只读视图，始终标明快照时间与不改当前记忆', () => {
  const historyView = sliceBetween(source, 'function HistoryView(', 'function Page()')
  assert.match(historyView, /const files=Array\.isArray\(activeSnapshot\.files\)\?activeSnapshot\.files\.slice\(\)\.sort/)
  assert.match(historyView, /files\.map\(\(file,index\)=>\{/)
  assert.match(historyView, /const name=snapshotPathLabel\(path\)/)
  assert.match(historyView, /h\(Icon,\{name:TOPIC_LABELS\[path\]\?'book':'file',size:16\}\)/)
  assert.match(historyView, /h\('span',\{className:'mt-snapshot-file-path'\},path\)/)
  assert.match(historyView, /h\(SnapshotBanner,\{time:activeSnapshot\.createdAt\}\)/)
  assert.match(compact, /h\(MemoryFile,\{ source:'snapshot', fileId:activeSnapshot\.id, path:entry\.path/)
  assert.match(historyView, /onOpenLinked:openLinkedSnapshot/)
  assert.match(historyView, /'查看历史不会修改当前记忆'|HISTORY_NOTE/)

  const banner = sliceBetween(source, 'function SnapshotBanner({time})', 'function MemoryFile(')
  assert.match(banner, /h\('span',\{className:'mt-history-time'\},'快照时间：'\+formatLocalDateTime\(time\)\)/)
  assert.match(banner, /h\('span',\{className:'mt-history-warning'\},HISTORY_NOTE\)/)
  const memoryFile = sliceBetween(source, 'function MemoryFile(', 'function CurrentMemory(')
  assert.match(memoryFile, /const banner=isSnapshot&&h\(SnapshotBanner,\{time:snapshotTime\}\)/)
  assert.match(memoryFile, /if\(state\.status==='loading'\) return h\('div',\{className:'mt-detail'\},banner,nav/)
  assert.match(memoryFile, /if\(state\.status==='error'\) return h\('div',\{className:'mt-detail'\},banner,nav/)
  assert.ok(countMatches(source, /h\(SnapshotBanner,/g) >= 2)
  assert.match(source, /const HISTORY_NOTE='查看历史不会修改当前记忆'/)
})

test('恢复确认：DSH Modal 明确文件/时间/范围，失败保留弹窗与目标并可重试', () => {
  const page = sliceBetween(source, 'function Page()', 'return {inject:')
  const memoryFile = sliceBetween(source, 'function MemoryFile(', 'function CurrentMemory(')
  const historyView = sliceBetween(source, 'function HistoryView(', 'function Page()')
  assert.match(memoryFile, /'恢复此文件'/)
  assert.match(historyView, /'恢复全部记忆'/)
  assert.match(compact, /h\(Modal,\{ open:!!restoreTarget, onClose:closeRestoreModal, title:restoreTitle, tone:'warning', closeLabel:'关闭'/)
  assert.match(page, /const restoreConfirmLabel=restoreIsFile\?'确认恢复此文件':'确认恢复全部记忆'/)
  assert.match(page, /h\(Button,\{type:'button',variant:'primary',disabled:busy==='restore',onClick:confirmRestore\},restoreConfirmLabel\)/)
  assert.match(page, /h\('dt',null,'文件'\)/)
  assert.match(page, /h\('dt',null,'快照时间'\)/)
  assert.match(page, /h\('dt',null,'恢复范围'\)/)
  assert.ok(page.includes('只恢复这个文件，其他记忆文件保持不变。'))
  assert.ok(page.includes('整库将回到该时点的全部记忆，此后新增的记忆会从当前库移除。'))
  assert.match(page, /formatLocalDateTime\(snapshot\.createdAt\)/)

  const closeFn = sliceBetween(page, 'function closeRestoreModal()', 'async function confirmRestore()')
  assert.match(closeFn, /if\(lock\.current==='restore'\) return/)
  const confirmFn = sliceBetween(page, 'async function confirmRestore()', 'function openClearConfirm()')
  for (const piece of [
    'if(!target||lock.current) return',
    "lock.current='restore'",
    "setBusy('restore')",
    'setRestoreError(null)',
    'await restoreSnapshot(target.snapshot.id,filePath)',
    'setRestoreTarget(null)',
    "setTab('current')",
    'setHistoryResetNonce(value=>value+1)',
    "setCurrentRequest({seq:requestSequence.current,kind:'file',path:target.path,label:target.title||target.path})",
    "setCurrentRequest({seq:requestSequence.current,kind:'list'})",
    "showToast('已恢复文件：'+(target.title||target.path))",
    "showToast('已恢复全部记忆')",
    'await Promise.all([refreshSpace(),refreshSnapshots()])',
    'setRestoreError(err)',
  ]) {
    assert.ok(confirmFn.includes(piece), 'confirmRestore missing: ' + piece)
  }
  const restoreCatch = confirmFn.slice(confirmFn.indexOf('} catch (err) {'))
  assert.equal(restoreCatch.includes('setRestoreTarget('), false, 'failure must retain restore target')
  assert.match(page, /restoreError&&h\(ErrorBanner,\{error:restoreError,onRetry:confirmRestore\}\)/)

  const memoryRequest = sliceBetween(source, 'function CurrentMemory(', 'function HistoryView(')
  assert.match(memoryRequest, /if\(request\.kind==='file'\) \{/)
  assert.match(memoryRequest, /setDetailStack\(\[entry\]\)/)
  assert.match(memoryRequest, /setDetailStack\(\[\]\)/)
})

test('清空：RiskConfirmation 必须勾选不可撤销，文案包含全量删除与开关不变，失败可重试', () => {
  const page = sliceBetween(source, 'function Page()', 'return {inject:')
  assert.match(source, /const CLEAR_DESCRIPTION='将永久删除全部记忆和历史快照；开关不变，九类主题恢复为空白。此操作无法撤销。'/)
  const clearConst = source.split(/\r?\n/).find((line) => line.includes("const CLEAR_DESCRIPTION='"))
  assert.ok(clearConst, 'missing CLEAR_DESCRIPTION')
  assert.ok(clearConst.includes('永久删除全部记忆和历史快照'))
  assert.ok(clearConst.includes('开关不变'))
  assert.match(source, /acknowledgeLabel:'我了解此操作无法撤销'/)
  assert.match(compact, /h\(RiskConfirmation,\{ open:clearOpen, title:'清空全部记忆', description:clearDescription, acknowledgeLabel:'我了解此操作无法撤销'/)
  assert.match(page, /confirmLabel:'确认清空'/)
  assert.match(compact, /acknowledged:clearAcknowledged, disabled:busy==='clear', onAcknowledgedChange:setClearAcknowledged, onCancel:cancelClearConfirm, onConfirm:confirmClear/)
  assert.match(page, /const \[clearAcknowledged,setClearAcknowledged\]=useState\(false\)/)
  assert.match(page, /const clearDescription=CLEAR_DESCRIPTION\+\(clearError\?' 上次操作失败：'\+errorText\(clearError\):''\)/)
  assert.match(page, /h\('section',\{className:'mt-danger-zone'/)
  assert.match(page, /onClick:openClearConfirm\},'清空全部记忆'\)/)

  const openFn = sliceBetween(page, 'function openClearConfirm()', 'function cancelClearConfirm()')
  assert.match(openFn, /setClearError\(null\)/)
  assert.match(openFn, /setClearAcknowledged\(false\)/)
  assert.match(openFn, /setClearOpen\(true\)/)
  const cancelFn = sliceBetween(page, 'function cancelClearConfirm()', 'async function confirmClear()')
  assert.match(cancelFn, /if\(lock\.current==='clear'\) return/)
  assert.match(cancelFn, /setClearOpen\(false\)/)
  const confirmFn = sliceBetween(page, 'async function confirmClear()', 'function changeTab(')
  for (const piece of [
    'if(!clearOpen||!clearAcknowledged||lock.current) return',
    "lock.current='clear'",
    "setBusy('clear')",
    'setClearError(null)',
    "await api('clear')",
    'setClearOpen(false)',
    'setClearAcknowledged(false)',
    "setTab('current')",
    'setHistoryResetNonce(value=>value+1)',
    "setCurrentRequest({seq:requestSequence.current,kind:'list'})",
    "setSnapshots({status:'done',items:[],error:null})",
    "showToast('已清空全部记忆')",
    'await Promise.all([refreshSpace(),refreshSnapshots()])',
    'setClearError(err)',
  ]) {
    assert.ok(confirmFn.includes(piece), 'confirmClear missing: ' + piece)
  }
  const clearCatch = confirmFn.slice(confirmFn.indexOf('} catch (err) {'))
  assert.equal(clearCatch.includes('setClearOpen('), false, 'failure must retain confirmation')
  assert.equal(clearCatch.includes('setClearAcknowledged('), false, 'failure must retain acknowledgement for retry')
  assert.equal(clearCatch.includes('setClearError(err)'), true)
})

test('键盘与焦点：Esc 由 DSH Modal/RiskConfirmation 处理，返回恢复焦点与滚动，Enter 搜索', () => {
  assert.match(source, /function useFocusRequest\(rootRef\) \{/)
  assert.match(source, /function findFocusTarget\(root,key\) \{/)
  assert.match(source, /target\.focus\(\{preventScroll:true\}\)/)
  assert.match(source, /const nodes=root\.querySelectorAll\('\[data-focus-key\]'\)/)
  assert.ok(countMatches(source, /data-focus-key/g) >= 8)
  assert.match(source, /'data-focus-key':focusKey/)
  assert.match(source, /'data-focus-key':backFocusKey/)
  assert.match(source, /onClose:closeRestoreModal/)
  assert.match(source, /onCancel:cancelClearConfirm/)
  assert.match(source, /closeLabel:'关闭'/)
  assert.match(source, /onSubmit:submitSearch/)
  assert.match(source, /enterKeyHint:'search'/)
  assert.equal(countMatches(source, /document\.addEventListener\('keydown'/g), 0)
})

test('错误处理：中文错误码映射与重试，不渲染服务端 message 或 stack', () => {
  for (const code of ['busy', 'snapshot_not_found', 'snapshot_corrupt', 'capture_failed', 'restore_failed', 'clear_failed']) {
    assert.match(source, new RegExp('\\b' + code + ":'[^']+'"))
  }
  assert.match(source, /busy:'有会话正在写入记忆，请稍后重试。'/)
  assert.doesNotMatch(source, /error\.message|err\.message|\.stack\b/)
  assert.match(source, /错误码：/)
  assert.match(source, /if\(code&&ERROR_TEXT\[code\]\) return ERROR_TEXT\[code\]/)
  assert.ok(countMatches(source, /h\(ErrorBanner/g) >= 6)
  assert.match(source, /onRetry:retryToggle/)
  assert.match(source, /onRetry:confirmRestore/)
  assert.match(source, /onRetry:retrySpace/)
})

test('处理中防重复提交：锁与禁用状态覆盖开关、搜索、恢复与清空', () => {
  const page = sliceBetween(source, 'function Page()', 'return {inject:')
  assert.match(page, /const lock=useRef\(''\)/)
  assert.ok(countMatches(page, /if\(lock\.current/g) >= 5)
  assert.match(page, /lock\.current='toggle'/)
  assert.match(page, /lock\.current='restore'/)
  assert.match(page, /lock\.current='clear'/)
  assert.match(page, /disabled:busy==='restore'/)
  assert.match(page, /disabled:busy==='clear'/)
  assert.match(page, /disabled:busyAny\|\|!space|disabled:!space\|\|busyAny\|\|loadingInitial/)
  assert.match(page, /aria-busy':!!\(busy\|\|loadingInitial\)/)
  const currentMemory = sliceBetween(source, 'function CurrentMemory(', 'function HistoryView(')
  assert.match(currentMemory, /disabled:searching\|\|!queryInput\.trim\(\)/)
  assert.match(currentMemory, /if\(search\.status==='loading'&&search\.query===q\) return/)
  const historyView = sliceBetween(source, 'function HistoryView(', 'function Page()')
  assert.match(historyView, /disabled:!!busyAny/)
})

test('样式：深浅主题仅用 DSH token，支持窄窗口、减少动效与键盘焦点', () => {
  for (const token of [
    'bg-base', 'bg-layer-1', 'label-primary', 'label-secondary', 'border-l1', 'border-l2',
    'interactive-bg-hover', 'interactive-bg-hover-accent', 'interactive-bg-hover-danger',
    'button-primary-fill', 'state-error-primary',
  ]) {
    assert.ok(source.includes('var(--dsw-alias-' + token + ')'), 'missing theme token ' + token)
  }
  assert.equal(countMatches(source, /#[0-9a-fA-F]{3,8}\b/g), 0)
  assert.doesNotMatch(source, /\b(?:rgba?|hsla?)\s*\(/)
  assert.match(source, /@media\(max-width:720px\)/)
  assert.match(source, /@media\(prefers-reduced-motion:reduce\)/)
  assert.match(source, /:focus-visible/)
  assert.match(source, /var\(--dsw-focus-ring-width,2px\) solid var\(--dsw-focus-ring-color,var\(--dsw-alias-state-business-primary\)\)/)
})

test('文案与旧标识：新界面文案齐全，不含旧 archive / Manage / 管理 文案', () => {
  for (const text of [
    'Memory Together', '长期记忆', '当前记忆', '历史快照',
    '清空全部记忆', '暂无记忆', '没有找到相关记忆', '暂无历史快照',
    '查看历史不会修改当前记忆', '快照时间：', '恢复此文件', '恢复全部记忆',
    '确认恢复此文件', '确认恢复全部记忆', '我了解此操作无法撤销', '确认清空',
    '已清空全部记忆', '已恢复文件：', '已恢复全部记忆',
    '搜索记忆中的关键词', '搜索中…', '搜索结果', '正在读取记忆…', '正在搜索记忆…',
    '正在读取历史快照…', '只读正文', '记忆正文，只读', '正文中链接到的文件',
  ]) {
    assert.ok(source.includes(text), 'missing UI copy: ' + text)
  }
  for (const banned of ['archive', 'Archive', 'Manage', 'manage', '管理', '归档', '证据', '审计', '回执', '活动事件', '原话', 'explore', 'owner', 'conversation', 'timeline', 'dsh-explore-together']) {
    assert.equal(source.toLowerCase().includes(banned.toLowerCase()), false, 'unexpected legacy identifier/copy: ' + banned)
  }
  assert.doesNotMatch(source, /conversation\.|slots\.on\(|slots\.emit\(|slots\.provide\(|ctx\.slots\.get\(/)
})

test('沙箱：factory 返回 inject/apply，apply 只注入并注册 settings.section', () => {
  const { definition, exported, requireCalls } = loadModule()
  assert.equal(definition.id, 'dsh-memory-together')
  assert.deepEqual(requireCalls, ['react', '@deepseek-ai/dsh-client-ui-primitives/client'])
  assert.ok(exported && typeof exported === 'object')
  assert.deepEqual(Object.keys(exported).sort(), ['apply', 'inject'])
  assert.deepEqual([...exported.inject], ['slots'])
  assert.equal(typeof exported.apply, 'function')

  const events = []
  const registrations = []
  const ctx = {
    effect(run) {
      events.push('effect')
      const dispose = run()
      return () => {
        events.push('effect-dispose')
        if (typeof dispose === 'function') dispose()
      }
    },
    slots: {
      inject(name, callback) {
        events.push('inject:' + name)
        return callback()
      },
      register(options, component) {
        events.push('register:' + options.name)
        registrations.push({ options, component })
        return () => { events.push('unregister:' + options.name) }
      },
    },
  }
  const cleanup = exported.apply(ctx)
  assert.deepEqual(events, ['effect', 'inject:settings.section', 'register:settings.section'])
  assert.equal(registrations.length, 1)
  const { options, component } = registrations[0]
  assert.equal(options.name, 'settings.section')
  assert.equal(options.id, 'memory-together')
  assert.equal(options.order, 15)
  assert.equal(typeof options.label, 'function')
  assert.equal(options.label(), 'Memory Together')
  assert.equal(typeof component, 'function')
  assert.equal(typeof cleanup, 'function')
  cleanup()
  assert.deepEqual(events, ['effect', 'inject:settings.section', 'register:settings.section', 'effect-dispose', 'unregister:settings.section'])
})

test('沙箱：没有 ctx.effect 时仍只注册 settings.section', () => {
  const { exported } = loadModule()
  const injections = []
  const registrations = []
  exported.apply({
    slots: {
      inject(name, callback) { injections.push(name); return callback() },
      register(options, component) { registrations.push({ options, component }); return () => {} },
    },
  })
  assert.deepEqual(injections, ['settings.section'])
  assert.equal(registrations.length, 1)
  assert.equal(registrations[0].options.name, 'settings.section')
  assert.equal(registrations[0].options.label(), 'Memory Together')
})

test('switch and recovery notices explain the limits of plugin permissions',()=>{
  assert.equal(source.includes("模型不会读取或写入记忆"),false)
  assert.ok(source.includes('stateError') && source.includes('memoryError'))
})

test('guidance respects explicit requests and distinguishes drafts and single tasks from user traits',()=>{
  const text=readFileSync(new URL('./guidance.md',import.meta.url),'utf8')
  for(const pattern of [/explicit.*remember/i,/single task/i,/AI drafts/i,/evidence fields/i,/child.*summar/i,/verify/i]) assert.ok(pattern.test(text),String(pattern))
})

// Execute the actual client helpers in the loader sandbox. This does not
// emulate browser rendering, host permissions, focus or network behavior.
function clientHelpers() {
  let definition
  vm.runInNewContext(source.replace(' function Page() {',
    ' return {prepareDocument,extractLinks,groupSnapshots}; function Page() {'),
    {window:{__ModuleLoader__:{load(v){definition=v}}}})
  return definition.factory(()=>({}))
}

test('current topic bodies keep intentional metadata examples, historical files lose one header',()=>{
  const {prepareDocument}=clientHelpers()
  const body='---\nname: "example"\n---\n\ntext'
  assert.equal(prepareDocument(body,{name:'real',description:'topic'},'','identity.md').body,body)
  assert.equal(prepareDocument('---\nname: "real"\n---\n\n'+body,{},'','identity.md').body,body)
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
  })))
  assert.equal(rows.length,2)
  assert.equal(rows[0].items[0].item.id,'3')
  assert.equal(rows[1].items[0].summary,'gone.md')
})

test('settings can request the next search page instead of hiding the cursor',()=>{
  assert.ok(source.includes('加载更多') && /cursor:search.nextCursor/.test(source))
  assert.ok(source.includes('item.hasContent'))
  assert.ok(source.includes('result.partial'))
})

// Run the registered Page's callbacks with hook slots and a controlled
// transport. No DOM or implicit emulation of the DSH primitives.
async function mountSettings(request) {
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
    window:{__ModuleLoader__:{load(value){definition=value}}},
    fetch:async(_,options)=>{
      const payload=await request(JSON.parse(options.body))
      return {ok:true,json:async()=>payload}
    },
  })
  const primitives=Object.fromEntries(PRIMITIVE_EXPORTS.map(name=>[name,name]))
  definition.factory(id=>id==='react'?hooks:primitives).apply({
    slots:{inject:(_,fn)=>fn(),register:(_,page)=>{Page=page}},
  })
  function render(){
    cursor=0
    const nodes=[]
    function walk(node){
      if(!node?.children)return
      nodes.push(node)
      node.children.flat(Infinity).forEach(walk)
    }
    walk(Page())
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
