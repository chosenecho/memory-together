"""Extra isolated Web checks for narrow settings and localization."""
import json
from pathlib import Path
import tempfile
import config
from scenario import Session, ModelServer, Host, route_request, expect, sync_playwright

cfg = config.load()
(config.ROOT / 'testkit-results').mkdir(exist_ok=True)
out = Path(tempfile.mkdtemp(prefix='ui-', dir=config.ROOT / 'testkit-results'))
model = ModelServer(cfg, 'scripted')
host = Host(cfg, out / 'host', ['memory-together'], model.base_url, ['identity.md'])
result = {'remote_requests': 0, 'errors': []}
print(out, flush=True)
try:
    host.prepare()
    memory = host.home / '.dsh' / 'memory-together' / 'memory'
    for i in range(12):
        (memory / f'free{i:02d}.md').write_text('游离词栗子 ' + 'x' * 120, encoding='utf8')
    (memory / 'material.md').unlink()
    host.start()
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        page = browser.new_page(locale='zh-CN')
        page.route('**/*', lambda route: route_request(route, result))
        page.on('pageerror', lambda e: result['errors'].append(str(e)))
        page.set_default_timeout(6000)
        Session(cfg, 'L3', {}, out)._open(page, host)
        def button(label):
            return page.get_by_role('button', name=label, exact=True).first
        def shot(name):
            page.screenshot(path=out / (name + '.png'))
        try:
            button('账号菜单').click()
            page.get_by_role('menuitem', name='设置').first.click()
            button('一起记忆').click()
            root = page.locator('.mt-root')
            expect(root.get_by_text('文件缺失')).to_be_visible()
            field = root.get_by_label('搜索记忆')
            field.fill('栗子')
            expect(root.get_by_text('部分记忆未能搜索')).to_be_visible()
            expect(root.locator('[data-result]').first).to_be_visible()
            (memory / 'material.md').touch()
            button('重试').click()
            expect(root.get_by_text('部分记忆未能搜索')).to_have_count(0)
            expect(root.locator('[data-result]').first).to_be_visible()
            field.fill('不存在的词')
            expect(root.get_by_text('没有找到相关记忆')).to_be_visible()
            field.fill('生活条件')
            field.press('Enter')
            expect(root.locator('article h2')).to_have_text('生活条件')
            page.keyboard.press('Escape')
            field.fill('栗子')
            expect(root.locator('[data-result]').first).to_be_visible()
            page.set_viewport_size({'width':320,'height':540})
            field.focus()
            for i in range(8):
                page.keyboard.press('ArrowDown')
            target = root.locator('[data-result]').nth(7)
            expect(target).to_be_focused()
            shot('results')
            page.keyboard.press('Enter')
            expect(root.locator('.mt-back')).to_be_focused()
            expect(root.locator('article h2')).to_have_text('free07.md')
            expect(root.locator('article h2')).to_be_in_viewport(ratio=1)
            expect(root.locator('.mt-back')).to_be_in_viewport(ratio=1)
            assert root.evaluate('el=>el.scrollWidth<=el.clientWidth')
            assert page.evaluate("CSS.highlights.get('memory-hit')?.size") == 1
            shot('detail')
            page.keyboard.press('Escape')
            expect(target).to_be_focused()
            expect(target).to_be_in_viewport(ratio=1)
            assert target.bounding_box()['y'] >= root.locator('.mt-toolbar').evaluate('e=>e.getBoundingClientRect().bottom') - 1
            shot('returned')
            page.keyboard.press('Escape')
            expect(field).to_be_focused()
            expect(field).to_have_value('')
            expect(root.locator('.mt-entry')).to_have_count(9)
            page.set_viewport_size({'width':1200,'height':800})
            state = memory.parent / 'state.json'
            if state.exists():
                state.rename(memory.parent / 'old-state.json')
            state.mkdir()
            toggle = root.get_by_role('switch')
            toggle.click()
            expect(root.get_by_role('alert')).to_have_count(1)
            expect(root.get_by_text('暂时无法读取长期记忆状态。')).to_be_visible()
            expect(toggle).to_have_count(0)
            shot('toggle-error')
            state.rmdir()
            button('重试').click()
            expect(toggle).to_be_checked()
            toggle.click()
            expect(toggle).not_to_be_checked()
            expect(root.get_by_role('alert')).to_have_count(0)
            button('通用设置').click()
            page.emulate_media(color_scheme='dark')
            button('中文').click()
            page.get_by_text('English',exact=True).first.click()
            button('Memory Together').click()
            expect(root.get_by_text('Living conditions')).to_be_visible()
            expect(root.get_by_role('switch')).not_to_be_checked()
            shot('en')
            page.set_viewport_size({'width':320,'height':540})
            trigger = button('Clear all memories')
            trigger.click()
            expect(button('Cancel')).to_be_focused()
            expect(button('Delete permanently')).to_be_disabled()
            check = page.get_by_role('checkbox',name='I understand this cannot be undone')
            check.click()
            expect(button('Delete permanently')).to_be_enabled()
            check.click()
            expect(button('Delete permanently')).to_be_disabled()
            shot('risk')
            page.keyboard.press('Escape')
            expect(trigger).to_be_focused()
            result['builds'] = host.builds
            assert not result['errors'] and not result['remote_requests']
            result['status'] = 'pass'
        finally:
            shot('end')
            browser.close()
finally:
    host.stop()
    model.close()
    (out / 'report.json').write_text(json.dumps(result,indent=2), encoding='utf8')
    print(result)
