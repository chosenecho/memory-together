import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const source = readFileSync(new URL('./client.js', import.meta.url), 'utf8')

function countMatches(text, pattern) {
  return (text.match(pattern) || []).length
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// A deliberately minimal stand-in for React. Nothing here renders or executes
// hooks: the module factory must only destructure these functions. No DOM is
// provided to the sandbox, so any DOM access during registration would fail.
function loadModule() {
  let definition = null
  const requireCalls = []
  const react = {
    createElement() { throw new Error('createElement must not be called during module registration') },
    useEffect() { throw new Error('useEffect must not be called during module registration') },
    useState() { throw new Error('useState must not be called during module registration') },
  }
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
    throw new Error('unexpected require: ' + specifier)
  })
  return { definition, exported, requireCalls }
}

test('loader：模块 id 为 dsh-memory-together，且只依赖 react', () => {
  assert.equal(countMatches(source, /window\.__ModuleLoader__\.load\(/g), 1)
  assert.match(source, /window\.__ModuleLoader__\.load\(\{\s*id:"dsh-memory-together",\s*factory\(require\)\s*\{/)
  const requires = source.match(/\brequire\s*\(([^)]*)\)/g) || []
  assert.deepEqual(requires, ['require("react")'])
  assert.doesNotMatch(source, /\bimport\s*\(/)
  assert.doesNotMatch(source, /@deepseek-ai|dsh-client/)
  assert.doesNotMatch(source, /https?:\/\//)
  assert.doesNotMatch(source, /\burl\s*\(/)
})

test('API：唯一设置路由，POST + 自定义头 + JSON', () => {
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
  assert.doesNotMatch(source, /XMLHttpRequest|sendBeacon|WebSocket|EventSource/)
})

test('API：动作齐全且只调用契约内的动作', () => {
  const actions = ['space', 'file-read', 'search', 'archive-list', 'archive-restore', 'archive-delete', 'clear', 'on', 'off']
  for (const action of actions) {
    assert.match(source, new RegExp("\\bapi\\(\\s*['\"]" + escapeRegExp(action) + "['\"]"), 'missing api call for ' + action)
  }
  const called = [...source.matchAll(/\bapi\(\s*['"]([a-z-]+)['"]/g)].map((match) => match[1])
  assert.deepEqual([...new Set(called)].sort(), [...actions].sort())
  assert.match(source, /api\('file-read',\{path:path\}\)/)
  assert.match(source, /api\('search',\{query:q\}\)/)
  assert.match(source, /api\('archive-restore',\{path:path\}\)/)
  assert.match(source, /api\('archive-delete',\{path:path\}\)/)
  assert.match(source, /return turnOn\?api\('on'\):api\('off'\)/)
  // 修改类动作完成后重新请求 space（归档 / 清空还会刷新 archive-list）。
  assert.equal(countMatches(source, /await refreshSpace\(\)/g), 4)
  assert.equal(countMatches(source, /await api\('space'\)/g), 1)
})

test('响应字段：按契约读取 space / file / search / archive 数据', () => {
  for (const pattern of [
    /space&&space\.enabled/,
    /space&&space\.memory\?space\.memory:\{\}/,
    /Array\.isArray\(memory\.roots\)/,
    /root\.name\|\|root\.path/,
    /root\.description\|\|'暂无描述'/,
    /typeof file\.content==='string'/,
    /Array\.isArray\(result\.results\)/,
    /result\.nextCursor/,
    /item\.snippet\|\|item\.description/,
    /Array\.isArray\(result\.items\)/,
    /item\.originalPath/,
    /result\.enabled/,
  ]) {
    assert.match(source, pattern)
  }
})

test('slots：静态检查只出现 settings.section 的注入与注册', () => {
  assert.equal(countMatches(source, /\.slots\.inject\(/g), 1)
  assert.equal(countMatches(source, /\.slots\.register\(/g), 1)
  assert.match(source, /inject:\['slots'\]/)
  assert.match(
    source,
    /ctx\.slots\.inject\('settings\.section',\s*\(\)=>ctx\.slots\.register\(\{name:'settings\.section', id:'memory-together', order:15, label:\(\)=> 'Memory Together'\}, Page\)\)/,
  )
  assert.match(source, /ctx\.effect\(mount\)/)
  assert.doesNotMatch(source, /slots\.on\(|slots\.emit\(|slots\.provide\(|ctx\.slots\.get\(/)
})

test('旧标识：不包含 explore / owner / conversation 或旧品牌', () => {
  for (const banned of ['explore', 'owner', 'conversation', '一起探索', 'archive-evidence', 'activities', 'timeline']) {
    assert.equal(source.toLowerCase().includes(banned), false, 'unexpected identifier: ' + banned)
  }
  assert.doesNotMatch(source, /conversation\./)
  assert.doesNotMatch(source, /dsh-explore-together/)
})

test('只读：没有可编辑正文控件、保存按钮或浏览器原生弹窗', () => {
  assert.doesNotMatch(source, /<textarea/i)
  assert.doesNotMatch(source, /textarea/i)
  assert.doesNotMatch(source, /contentEditable|contenteditable|designMode|execCommand/i)
  assert.doesNotMatch(source, /\bh\(\s*['"](?:textarea|select|option)['"]/)
  assert.doesNotMatch(source, /保存|编辑/)
  // 唯一的输入框是搜索框，没有可编辑正文控件。
  assert.equal(countMatches(source, /h\(\s*['"]input['"]/g), 1)
  assert.match(source, /h\('input',\{[^}]*type:'search'[^}]*'aria-label':'搜索记忆'[^}]*\}\)/)
  assert.match(source, /h\('pre',\{className:'mt-prose',tabIndex:0,'aria-label':'记忆正文，只读'\},content\)/)
  // 没有浏览器原生确认/提示框；清空确认在页面内完成。
  assert.doesNotMatch(source, /\b(?:window\.)?(?:confirm|prompt|alert)\s*\(/)
  assert.doesNotMatch(source, /showModal\s*\(|role:\s*['"]dialog['"]/)
  // 正文只作为 React 文本节点渲染，不注入 HTML、不执行内容里的脚本。
  assert.doesNotMatch(source, /dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\s*\(|new Function/)
})

test('请求状态：加载占位、loading 提示与防重复提交', () => {
  assert.match(source, /function Loading\(/)
  assert.match(source, /role:'status'/)
  assert.match(source, /'aria-busy':!!\(busy\|\|loadingInitial\)/)
  assert.match(source, /正在读取记忆…/)
  assert.match(source, /正在搜索记忆…/)
  assert.match(source, /正在处理…/)
  assert.match(source, /if\(lock\.current\) return/)
  assert.match(source, /lock\.current=key/)
  assert.match(source, /lock\.current=''/)
  assert.match(source, /disabled:busyAny/)
  assert.match(source, /disabled:searching\|\|!queryInput\.trim\(\)/)
  assert.match(source, /if\(search\.status==='loading'&&search\.query===q\) return/)
})

test('清空全部记忆：页面内本地二次确认后才调用 clear', () => {
  assert.ok(source.includes('清空全部记忆'))
  assert.ok(source.includes('确认清空'))
  assert.ok(source.includes('确定清空全部记忆吗？此操作无法撤销。'))
  assert.match(source, /const \[confirmClear,setConfirmClear\]=useState\(false\)/)
  assert.match(source, /'aria-label':'清空确认'/)
  assert.match(source, /onAskClear:\(\)=>setConfirmClear\(true\)/)
  assert.match(source, /onCancelClear:\(\)=>setConfirmClear\(false\)/)
  assert.match(source, /onClear:clearAll/)
  assert.match(source, /onClick:props\.onAskClear\},'清空全部记忆'/)
  assert.match(source, /onClick:props\.onClear\},'确认清空'/)
  assert.match(source, /props\.confirmClear/)
  assert.match(source, /await api\('clear'\)/)
  // clear 只在 clearAll 内部出现一次，且 clearAll 只被确认按钮的 onClear 使用。
  assert.equal(countMatches(source, /api\('clear'\)/g), 1)
  assert.equal(countMatches(source, /clearAll/g), 2)
})

test('样式：使用 DSH 主题变量，不写死颜色，响应式且可键盘聚焦', () => {
  for (const token of [
    'bg-base', 'bg-layer-1', 'label-primary', 'label-primary-inverted', 'label-secondary',
    'border-l1', 'border-l2', 'interactive-bg-hover', 'button-primary-fill', 'button-primary-hover',
    'state-error-primary',
  ]) {
    assert.ok(source.includes('var(--dsw-alias-' + token + ')'), 'missing theme token ' + token)
  }
  assert.equal(countMatches(source, /#[0-9a-fA-F]{3,8}\b/g), 0)
  assert.doesNotMatch(source, /\b(?:rgba?|hsla?)\s*\(/)
  assert.match(source, /@media\(max-width:720px\)/)
  assert.match(source, /grid-template-columns:repeat\(auto-fill,minmax\(240px,1fr\)\)/)
  assert.match(source, /prefers-reduced-motion:reduce/)
  assert.match(source, /:focus-visible/)
  assert.match(source, /:where\(button\)\{font:inherit;color:inherit;cursor:pointer\}/)
  assert.match(source, /:where\(button\):disabled\{cursor:default;opacity:\.5\}/)
})

test('界面：中文分区、状态与只读提示；记忆关闭时只提示，不禁用阅读与搜索', () => {
  assert.ok(source.includes("'Memory Together'"))
  assert.ok(source.includes("enabled?'记忆已开启':'记忆已关闭'"))
  assert.ok(source.includes("'记忆'") && source.includes("'管理'"))
  for (const text of [
    '返回主题', '返回搜索结果', '搜索记忆中的关键词', '搜索记忆', '搜索中…', '搜索结果', '没有找到相关记忆',
    '只读正文', '记忆正文，只读', '正文中链接到的文件', '记忆主题', '共 ',
    '记忆总开关', '已开启', '已关闭', '已归档', '恢复', '永久删除', '确认永久删除', '永久删除后无法恢复。',
    '清空全部记忆', '确认清空', '已清空全部记忆', '正在读取记忆…', '正在搜索记忆…', '正在读取归档…', '正在处理…',
  ]) {
    assert.ok(source.includes(text), 'missing UI copy: ' + text)
  }
  assert.match(source, /'aria-busy':!!\(busy\|\|loadingInitial\)/)
  assert.match(source, /role:'switch','aria-checked':enabled,'aria-label':'记忆总开关',disabled:busyAny/)
  for (const banned of ['档案', '证据', '审计', '回执', '活动事件', '原话']) {
    assert.equal(source.includes(banned), false, 'unexpected UI concept: ' + banned)
  }
  const memoryView = source.slice(source.indexOf('function MemoryView('), source.indexOf('function ManageView('))
  assert.ok(memoryView.length > 1000)
  assert.match(memoryView, /!enabled&&h\('div',\{className:'mt-notice',role:'status'\}/)
  assert.doesNotMatch(memoryView, /disabled:\s*!enabled|disabled:enabled|disabled:!\(space&&space\.enabled\)/)
  assert.match(memoryView, /onClick:\(\)=>openFile\(root\.path,root\.name,'cards'\)/)
  // 错误只展示映射后的中文提示与稳定错误码，不渲染服务端 message/stack。
  assert.doesNotMatch(source, /error\.message|err\.message|\.stack\b/)
  assert.match(source, /错误码：/)
})

test('沙箱：factory 返回 inject/apply，apply 只注入并注册 settings.section', () => {
  const { definition, exported, requireCalls } = loadModule()
  assert.equal(definition.id, 'dsh-memory-together')
  assert.deepEqual(requireCalls, ['react'])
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
