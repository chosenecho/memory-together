"""Run scenario files against a fresh local host (L3 scripted model, L4 real model)."""
import hashlib
import json
import re
import time
import traceback
from pathlib import Path

import yaml
from playwright.sync_api import TimeoutError as PlaywrightTimeoutError, expect, sync_playwright

from evidence import Evidence, StepFailed, Unverified, check_rules, exclude
from host import Host
from model import ModelServer

TURN_TIMEOUT = {'L3': 90, 'L4': 300}
FAILED_TURN = re.compile('本轮失败|This turn failed|请求失败')


def route_request(route, evidence):
    if route.request.url.startswith(('http://127.0.0.1:', 'data:', 'blob:')):
        return route.continue_()
    # Count attempts without recording the URL or its query parameters.
    evidence['remote_requests'] += 1
    return route.abort()


def load(folder, case=None, level=None):
    found = []
    for path in sorted(folder.glob('*.yaml')):
        data = yaml.safe_load(path.read_text(encoding='utf8'))
        data['file'] = path
        if level and data.get('level') != level:
            continue
        if case and case not in (data['id'], *data.get('covers', [])):
            continue
        if data.get('level') not in ('L3', 'L4') or not data.get('steps'):
            raise ValueError(f'invalid level or empty steps: {path}')
        for step in data['steps']:
            check_rules(step.get('expect', {}))
            if data['level'] == 'L4' and ('allowed_tools' in data or 'script' in step
                    or set(step.get('expect', {})) & {'tools', 'no_tools', 'offered', 'each_offered', 'offered_only'}):
                raise ValueError(f'restricted real-model scenario: {path}')
        found.append(data)
    return found


def subset(expected, actual):
    if isinstance(expected, dict):
        return isinstance(actual, dict) and all(k in actual and subset(v, actual[k]) for k, v in expected.items())
    return expected == actual


def match_in_order(expected, calls):
    def matches(want, call):
        return (call['name'] == want['name'] and subset(want.get('args', {}), call['args'])
                and all(piece in (call['result'] or '') for piece in want.get('result_contains', [])))

    position = 0
    for want in expected:
        while position < len(calls) and not matches(want, calls[position]):
            position += 1
        if position == len(calls):
            return want
        position += 1
    return None


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest() if path.exists() else None


def file_problem(path, rule):
    if rule.get('exists', True) != path.exists():
        return f'exists={path.exists()}'
    text = path.read_text(encoding='utf8', errors='replace') if path.exists() else ''
    for piece in rule.get('contains', []):
        if piece not in text:
            return f'does not contain {piece!r}'
    for piece in rule.get('absent', []):
        if piece in text:
            return f'still contains {piece!r}'
    if 'equals' in rule and text.replace('\r\n', '\n') != rule['equals']:
        return 'content differs from expected'
    return None


def role_locator(page, spec):
    exact = spec.get('exact', True)
    base = role_locator(page, spec['within']) if 'within' in spec else page
    if 'label' in spec:
        return base.get_by_label(spec['label'], exact=exact)
    if 'text' in spec:
        return base.get_by_text(spec['text'], exact=exact)
    return base.get_by_role(spec['role'], name=spec['name'], exact=exact)


class Session:
    def __init__(self, cfg, level, scenario, out):
        self.cfg, self.level, self.scenario, self.out = cfg, level, scenario, out
        self.evidence = Evidence()
        self.previous = []
        self.fresh = False
        self.mode = 'scripted' if level == 'L3' else 'relay'

    def run(self):
        sc = self.scenario
        result = {'id': sc['id'], 'title': sc.get('title'), 'covers': sc.get('covers', []), 'level': self.level,
                  'mocked': self.mode == 'scripted', 'status': 'pass', 'reason': None, 'steps': [], 'pageerrors': []}
        self.out.mkdir(parents=True, exist_ok=True)
        model = ModelServer(self.cfg, self.mode)
        result.update(preset=sc.get('preset', 'ptc'), platform='web')
        host = Host(
            self.cfg,
            self.out / 'host',
            sc['plugins'],
            model.base_url,
            memory_fixtures=sc.get('memory_fixtures', []),
        )
        try:
            host.prepare()
            import runtime
            self._configure_preset(host)
            package = runtime.dsh_bin(self.cfg).parents[1] / 'package.json'
            result['dsh'] = json.loads(package.read_text('utf8'))['version']
            host.start()
            result['builds'] = host.builds
            with sync_playwright() as pw:
                browser = pw.chromium.launch()
                viewport = sc.get('viewport', {'width': 1440, 'height': 900})
                context = browser.new_context(locale=self.cfg['host']['locale'], viewport={
                    'width': int(viewport['width']), 'height': int(viewport['height'])
                })
                result['remote_requests'] = 0
                context.route('**/*', lambda route: route_request(route, result))
                page = context.new_page()
                page.on('pageerror', lambda e: result['pageerrors'].append(str(e)))
                try:
                    self._open(page, host)
                    for index, step in enumerate(sc['steps'], 1):
                        record = self._step(page, host, model, index, step)
                        result['steps'].append(record)
                        if record['status'] == 'fail':
                            result['status'], result['reason'] = 'fail', f'step {index}: {record["reason"]}'
                            break
                finally:
                    browser.close()
            if result['status'] == 'pass' and sc.get('no_remote_requests') and result['remote_requests']:
                result['status'], result['reason'] = 'fail', 'unexpected external resource request'
            if result['status'] == 'pass' and result['pageerrors']:
                result['status'], result['reason'] = 'fail', 'page errors: ' + result['pageerrors'][0][:300]
            if result['status'] == 'pass' and model.errors:
                result['status'], result['reason'] = 'fail', 'model server: ' + model.errors[0]
            skipped = [step['reason'] for step in result['steps'] if step['status'] == 'unverified']
            if result['status'] == 'pass' and skipped:
                result.update(status='unverified', reason=' / '.join(skipped))
        except Exception as error:
            result['status'], result['reason'] = 'fail', f'{type(error).__name__}: {error}'
            (self.out / 'error.txt').write_text(traceback.format_exc(), encoding='utf8')
        finally:
            host.stop()
            model.close()
        result.update(model.usage_report())
        result['models'] = sorted(model.models)
        result['model_errors'] = model.errors.copy()
        return result

    def _open(self, page, host):
        page.goto(host.url, wait_until='domcontentloaded')
        notice = page.get_by_role('button', name='继续', exact=True)
        workspace = page.get_by_role('button', name='选择工作区')
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            try:
                if notice.count() and notice.first.is_visible(timeout=500) and notice.first.is_enabled(timeout=500):
                    notice.first.click(timeout=2000)
                    # The default workspace can already be visible behind the notice.
                    # Let the session composer remount before filling the first message.
                    expect(notice.first).to_be_hidden(timeout=5000)
                    page.wait_for_timeout(300)
                    continue
            except PlaywrightTimeoutError:
                pass
            try:
                if workspace.count() and '默认工作区' in (workspace.first.inner_text(timeout=1000) or ''):
                    break
            except PlaywrightTimeoutError:
                pass
            page.wait_for_timeout(300)
        else:
            raise StepFailed('host page did not reach a session with the default workspace')

    def _configure_preset(self, host):
        preset = self.scenario.get('preset', '智能体模式')
        if preset == '智能体模式':
            return  # Exercise the unmodified Web default without a mode picker.
        key = {'传统模式': 'standard', '聊天模式': 'chat', '极简模式': 'minimal', 'cordis': 'cordis'}[preset]
        config = {'default': key, 'legacyEnabled': key in ('standard', 'cordis')}
        with (host.profile / 'cordis.patch.yml').open('a', encoding='utf8') as patch:
            patch.write('- id: agent-preset-registry\n  config: ' + json.dumps(config) + '\n')
            if key == 'minimal':
                # Keep the pinned host's plugin list, including the platform-specific !!js tags.
                source = host.profile / 'node_modules/@deepseek-ai/dsh-web-app/presets/minimal.patch.yml'
                _, marker, body = source.read_text('utf8').partition('      config:\n')
                hidden = '        availability: hidden\n'
                if not marker or body.count(hidden) != 1 or not body.startswith('        id: minimal\n'):
                    raise StepFailed('review the pinned minimal declaration')
                patch.write('- id: preset-minimal\n  config:\n' + body.replace(hidden, '') + '\n')

    def _step(self, page, host, model, index, step):
        start = time.monotonic()
        record = {'index': index, 'say': step.get('say'), 'do': step.get('do'), 'status': 'pass', 'reason': None,
                  'tool_calls': []}
        expect_ = step.get('expect', {})
        before = {name: digest(host.work / name) for name in expect_.get('unchanged', [])}
        if self.level in step.get('skip', {}):
            record.update(status='unverified', reason=step['skip'][self.level], seconds=0)
            return record
        try:
            if 'say' in step:
                model.current_question = step['say']
                model.mark_previous = tuple(self.previous) if self.fresh else ()
                markers = set(expect_.get('system_counts', {})) | set(expect_.get('context_counts', {}))
                model.begin_turn(step.get('script', []) if self.mode == 'scripted' else [], sorted(markers))
                self._say(page, model, step['say'])
                record['reply'] = model.last_reply
                record['workspace'] = host.work.name
                record['fresh'] = self.fresh
                self.fresh = False
                self.previous.append(step['say'])
                record['tool_calls'] = model.turn_calls()
                record['requests'] = list(model.snapshots.get(model.turn, []))
            for action in step.get('do', []):
                self._do(page, host, action)
            self._check(page, host, model, record, expect_, before)
        except Unverified as error:
            record.update(status='unverified', reason=str(error))
        except StepFailed as error:
            record['status'], record['reason'] = 'fail', str(error)
        except Exception as error:
            record['status'], record['reason'] = 'fail', f'{type(error).__name__}: {str(error).splitlines()[0][:300]}'
        shot = self.out / f'{index:02d}.png'
        page.screenshot(path=str(shot))
        record['screenshot'] = shot.name
        record['seconds'] = round(time.monotonic() - start, 1)
        return record

    def _say(self, page, model, text):
        editor = page.get_by_role('textbox', name=re.compile('描述你想要构建|发消息或创建任务'))
        editor.fill(text)
        page.get_by_role('button', name='发送消息', exact=True).click()
        send = page.get_by_role('button', name='发送消息', exact=True)
        deadline = time.monotonic() + TURN_TIMEOUT[self.level]
        while time.monotonic() < deadline:
            page.wait_for_timeout(400)
            if model.errors:
                raise StepFailed('model server: ' + model.errors[0])
            if FAILED_TURN.search(page.locator('main').inner_text() if page.locator('main').count() else ''):
                raise StepFailed('host reported a failed turn')
            if model.turn in model.finished and send.count() and send.first.is_visible():
                page.wait_for_timeout(500)
                return
        raise StepFailed(f'turn did not finish within {TURN_TIMEOUT[self.level]}s')

    def _do(self, page, host, action):
        if 'click' in action:
            role_locator(page, action['click']).first.click()
        elif 'hover' in action:
            spec = action['hover']
            locator = role_locator(page, spec).first
            locator.hover(position=spec.get('position'))
        elif 'wheel' in action:
            wheel = action['wheel']
            position = wheel.get('position')
            if position:
                page.mouse.move(float(position['x']), float(position['y']))
            if wheel.get('ctrl', False):
                page.keyboard.down('Control')
            try:
                page.mouse.wheel(float(wheel.get('delta_x', wheel.get('deltaX', 0))),
                                 float(wheel.get('delta_y', wheel.get('deltaY', 0))))
            finally:
                if wheel.get('ctrl', False):
                    page.keyboard.up('Control')
        elif 'new_session' in action:
            if action['new_session'] is not True:
                raise StepFailed('new_session action must be true')
            page.get_by_role('button', name=re.compile('新建会话|New Session|New session')).first.click()
            expect(page.get_by_role('textbox', name=re.compile('描述你想要构建'))).to_be_visible()
            self.fresh = True
        elif 'new_workspace' in action:
            if not self.fresh or action['new_workspace'] is not True:
                raise StepFailed('workspace switch requires a new session')
            target = host.work.parent / 'mt-second-workspace'
            target.mkdir()
            picker = page.get_by_role('button', name='选择工作区').first
            picker.click()
            page.get_by_text('添加工作区…', exact=True).first.click()
            dialog = page.get_by_role('dialog', name='选择工作区目录')
            dialog.get_by_label('编辑路径').first.click()
            editor = dialog.get_by_role('textbox')
            editor.fill(str(target))
            editor.press('Enter')
            expect(dialog.get_by_text(target.name, exact=True).first).to_be_visible()
            dialog.get_by_role('button', name='打开', exact=True).click()
            expect(picker).to_contain_text(target.name)
            host.work = target
        elif 'fill' in action:
            role_locator(page, action['fill']).first.fill(str(action['fill']['value']))
        elif 'write_file' in action:
            spec = action['write_file']
            if not isinstance(spec, dict) or not isinstance(spec.get('path'), str):
                raise StepFailed('write_file requires a relative path')
            relative = Path(spec['path'])
            if relative.is_absolute() or '..' in relative.parts:
                raise StepFailed('write_file path must stay inside the workspace')
            target = (host.work / relative).resolve()
            if not target.is_relative_to(host.work.resolve()):
                raise StepFailed('write_file path must stay inside the workspace')
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(str(spec.get('content', '')), encoding='utf8')
        elif 'press' in action:
            page.keyboard.press(action['press'])
        elif 'wait' in action:
            page.wait_for_timeout(int(action['wait']))
        else:
            raise StepFailed(f'unknown action {action}')
        page.wait_for_timeout(300)

    def _check(self, page, host, model, record, want, before):
        check_rules(want)
        calls = record['tool_calls']
        requests = [r for r in record.get('requests', []) if r['tools']]
        if want.get('fresh_session') or record.get('fresh'):
            if not record.get('fresh') or not requests:
                raise StepFailed('missing fresh session evidence')
            if any(r['prior_chat'] for r in requests):
                raise StepFailed('new session contains previous user messages')
        if 'context_counts' in want:
            if not requests:
                raise StepFailed('missing agent request')
            for request in requests:
                for key, count in want['context_counts'].items():
                    if request['context'][key] != count:
                        raise StepFailed(f'context mismatch for {key!r}: {request["context"][key]}')
        if 'system_counts' in want or 'each_offered' in want or 'offered_only' in want or 'initial_views' in want:
            if not requests:
                raise StepFailed('no agent request with tools')
            if not set(want.get('initial_views', [])).issubset(requests[0]['views']):
                raise StepFailed(f'initial view context mismatch: {requests[0]["views"]}')
            for request in requests:
                if any(request['system'][k] != v for k, v in want.get('system_counts', {}).items()):
                    raise StepFailed(f'prompt mismatch: {request["system"]}')
                missing = set(want.get('each_offered', [])) - set(request['tools'])
                if missing:
                    raise StepFailed(f'missing at step {request["step"]}: {sorted(missing)}')
                if 'offered_only' in want:
                    expected = set(want['offered_only'])
                    actual = set(request['tools'])
                    missing, extra = sorted(expected - actual), sorted(actual - expected)
                    if missing or extra:
                        raise StepFailed(f'step {record.get("index")} request {request["step"]}: '
                                         f'missing {missing}, extra {extra}')
        if want.get('tools'):
            missing = match_in_order(want['tools'], calls)
            if missing:
                seen = [(c['name'], c['args']) for c in calls]
                raise StepFailed(f'expected tool call {missing} in order; saw {seen}')
        missing = set(want.get('offered', []))
        if missing:
            missing -= model.offered.get(model.turn, set())
        if missing:
            raise StepFailed(f'tools not offered to the model: {sorted(missing)}')
        if want.get('no_tools') and calls:
            raise StepFailed(f'expected no tool call; saw {[c["name"] for c in calls]}')
        if not want.get('allow_tool_errors'):
            for call in calls:
                raw = (call.get('result') or '').strip()
                try:
                    parsed = json.loads(raw)
                except ValueError:
                    parsed = None
                if (not raw or re.match(r'(?i)^(?:error|错误|失败)[:：]', raw)
                        or (isinstance(parsed, dict) and (parsed.get('error') or parsed.get('success') is False
                            or parsed.get('ok') is False or parsed.get('isError')))):
                    raise StepFailed(f'tool {call["name"]} returned no result or an error: {raw[:300]}')
        for spec in want.get('ui', []):
            locator = role_locator(page, spec).first
            if spec.get('state', 'visible') == 'visible':
                expect(locator).to_be_visible(timeout=15000)
            else:
                expect(locator).to_be_hidden(timeout=15000)
            if spec.get('focused'):
                expect(locator).to_be_focused(timeout=5000)
            if spec.get('disabled'):
                expect(locator).to_be_disabled(timeout=5000)
            if 'contains' in spec:
                expect(locator).to_contain_text(str(spec['contains']), timeout=15000)
            if 'value' in spec:
                expect(locator).to_have_value(str(spec['value']), timeout=15000)
        for name, old in before.items():
            if digest(host.work / name) != old:
                raise StepFailed(f'{name} changed but should not')
        for name, rule in want.get('files', {}).items():
            problem = file_problem(host.work / name, rule)
            deadline = time.monotonic() + 10
            while problem and time.monotonic() < deadline:
                page.wait_for_timeout(500)
                problem = file_problem(host.work / name, rule)
            if problem:
                raise StepFailed(f'{name}: {problem}')
        body = page.locator('body').inner_text()
        if self.level == 'L4':
            exclude(want.get('reply_absent', []), model.last_reply, 'reply')
            # Past chat titles may still contain a forgotten preference.
            nodes = page.locator('[data-chat-node-key]:visible')
            visible = '\n'.join(nodes.all_inner_texts()) if nodes.count() else body
            exclude(want.get('reply_absent', []), visible, 'current conversation')
            for pattern in want.get('live_reply_patterns', []):
                if not re.search(pattern, model.last_reply) or not re.search(pattern, visible):
                    raise StepFailed(f'final answer missing {pattern!r}')
        for piece in want.get('reply_contains', []):
            if piece not in body:
                raise StepFailed(f'page does not show {piece!r}')
        # Inspect complete tool results in memory only. The report keeps bounded excerpts.
        results = None
        if isinstance(model, ModelServer) and record.get('say'):
            results = '\n'.join(model.turn_results.values())
        self.evidence.check(host, want, record, results)
