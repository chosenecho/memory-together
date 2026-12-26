import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate as tick } from 'node:timers/promises'
import vm from 'node:vm'

const source = readFileSync(new URL('../../client.js', import.meta.url), 'utf8')
export function text(node) {
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(text).join('')
  return node?.children ? text(node.children) : ''
}

// Only Page runs. Host primitives expose props and events, not a simulated
// implementation of their rendering, modal focus trap or Markdown parser.
export async function mount(send) {
  const slots = [], effects = [], calls = [], timers = new Set(), pending = new Set()
  let index, dirty, definition, Page, dict, lang = 'zh', nodes, escape
  const hooks = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useRef(value) { return slots[index++] ??= { current: value } },
    useState(initial) {
      const i = index++
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
      return [slots[i], value => {
        const next = typeof value === 'function' ? value(slots[i]) : value
        if (!Object.is(next, slots[i])) dirty = true
        slots[i] = next
      }]
    },
    useEffect(effect, deps) {
      const i = index++, old = slots[i]
      if (old && deps && deps.every((v, j) => Object.is(v, old.deps[j]))) return
      effects.push(() => {
        old?.cleanup?.()
        slots[i] = { deps, cleanup: effect() }
      })
    },
  }
  const document = {
    scrollingElement: { scrollTop: 0, getBoundingClientRect: () => ({ top: 0, bottom: 500 }) },
  }
  vm.runInNewContext(source, {
    document,
    window: {
      __ModuleLoader__: { load(value) { definition = value } },
      addEventListener(_, fn) { escape = fn },
      removeEventListener() { escape = null },
    },
    requestAnimationFrame() {}, cancelAnimationFrame() {},
    setTimeout(fn) { timers.add(fn); return fn },
    clearTimeout(fn) { timers.delete(fn) },
    fetch(url, options) {
      const body = JSON.parse(options.body)
      calls.push(body)
      const task = send(url, options, body)
      pending.add(task)
      const done = () => pending.delete(task)
      task.then(done, done)
      return task
    },
  }, { filename: 'client.js' })
  const translate = (key, args = {}) => dict[lang][key].replace(/\{(\w+)\}/g, (_, name) => args[name])
  const primitives = new Proxy({}, { get: (_, key) => key })
  definition.factory(id => id === 'react' ? hooks : primitives).apply({
    effect: fn => fn(),
    locale: { register(_, value) { dict = value }, bind: () => translate },
    slots: { inject: (_, fn) => fn(), register: (_, component) => { Page = component } },
  })

  const all = type => nodes.filter(node => node.type === type)
  function one(type, label) {
    const found = all(type).filter(node => label === undefined || text(node) === label)
    assert.equal(found.length, 1, 'expected one ' + type + ' ' + (label ?? '') + ', found ' + found.length)
    return found[0]
  }
  const keyed = key => nodes.find(node => node.props['data-focus-key'] === key)
  const focused = () => document.activeElement?.props['data-focus-key']
  const root = {
    contains: node => nodes.includes(node),
    querySelector: selector => selector === '[data-result]' ? root.querySelectorAll(selector)[0] : null,
    querySelectorAll: selector => nodes.filter(node => node.props[selector.slice(1, -1)] !== undefined),
  }
  function visit(node) {
    if (!node?.children || node.props.open === false) return
    nodes.push(node)
    if (node.props.className === 'mt-root') node.props.ref.current = root
    node.getAttribute = key => node.props[key]
    node.getBoundingClientRect = () => ({ top: 50, bottom: 70, height: 20 })
    node.focus = () => { document.activeElement = node }
    node.click = () => {
      assert.ok(!node.props.disabled, 'disabled ' + text(node))
      return node.props.onClick()
    }
    node.children.flat(Infinity).forEach(visit)
    visit(node.props.footer)
  }
  function render() {
    for (let i = 0; i < 10; i++) {
      const key = focused()
      dirty = false
      index = 0
      nodes = []
      visit(Page({ t: translate }))
      if (key) document.activeElement = keyed(key)
      effects.splice(0).forEach(fn => fn())
      if (!dirty) return
    }
    assert.fail('Page did not settle')
  }
  async function settle() {
    for (let step = 0; step < 100; step++) {
      render()
      for (const timer of timers) { timers.delete(timer); timer() }
      await Promise.allSettled([...pending])
      await tick()
      if (!dirty && !pending.size && !timers.size) return
    }
    assert.fail('Page requests did not settle')
  }
  function key(key, target = document.activeElement) {
    const event = { key, target, preventDefault() {}, stopPropagation() {} }
    if (key === 'Escape') escape?.(event)
    else nodes[0].props.onKeyDown(event)
  }
  function input(value) { one('Input').props.onChange({ target: { value } }) }
  function language(value) { lang = value; render() }
  const click = label => one('Button', label).click()
  const tab = name => one('SegmentedTabs').props.onChange(name)
  const content = () => nodes.slice(1).filter(node => node.type !== 'style').flatMap(node =>
    node.children.filter(child => typeof child === 'string')).join(' ')
  await settle()
  return { all, one, keyed, calls, settle, render, click, tab, input, language, content, key, focused,
    scroll: document.scrollingElement }
}
