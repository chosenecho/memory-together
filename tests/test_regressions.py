import hashlib
import io
import json
import re
import sys
import tempfile
import tomllib
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'testkit'))
import scenario
import model
from evidence import ROOTS, check_rules


class Regression(unittest.TestCase):
    def test_no_preloaded_photography_inference(self):
        fixtures = self.case('mt-05').get('memory_fixtures', [])
        text = ''.join((ROOT / 'tests/fixtures/memory' / p).read_text(encoding='utf8') for p in fixtures)
        self.assertIn('旧书市', text)
        self.assertNotRegex(text, '摄影|微单|相机|镜头')

    def test_remote_markdown_attempt_is_blocked_and_recorded(self):
        route = Mock()
        probe = 'https://memory-render.invalid/probe.png'
        route.request.url = probe
        evidence = {'remote_requests': 0}
        scenario.route_request(route, evidence)
        route.abort.assert_called_once()
        self.assertEqual(evidence['remote_requests'], 1)
        route.request.url = 'http://127.0.0.1:12888/file'
        scenario.route_request(route, evidence)
        route.continue_.assert_called_once()
        self.assertEqual(evidence['remote_requests'], 1)
        settings = (self.folder / 'memory-together-settings.yaml').read_text(encoding='utf8')
        self.assertIn(probe, settings)

    def test_empty_tool_evidence(self):
        for bad in (None, '', '{"success":false}', 'Error: cannot open'):
            with self.assertRaises(scenario.StepFailed):
                self.check({}, calls=[dict(name='read', result=bad)])

    def test_real_code_source_not_matched_as_text(self):
        scripted = {'tools': [{'name': 'run_code', 'result_contains': ['Piano practice notes.']}]}
        call = dict(name='run_code', args={}, result='<content>Updated file</content>')
        self.check({'allow_tool_errors': True}, calls=[call])
        with self.assertRaises(scenario.StepFailed):
            self.check(scripted, calls=[dict(call, result='<content>No change</content>')])

    def test_incomplete_model_output(self):
        for reason in ('length', 'content_filter'):
            server = SimpleNamespace(errors=[])
            self.assertTrue(scenario.ModelServer._gateway_error(server, {'choices':[{'finish_reason':reason}]}))
            self.assertTrue(server.errors)

    def test_exact_offered_tools(self):
        session = scenario.Session({}, 'L3', {}, self.home)

        def check(requests, **want):
            record = {'requests': requests, 'tool_calls': [], 'index': 1}
            offered = {name for req in requests for name in req['tools']}
            server = SimpleNamespace(last_reply='', offered={1: offered}, turn=1)
            session._check(self.page, self.host, server, record, want, {})

        requests = [{'step': i, 'tools': ['run_code'], 'views': []} for i in (1, 3, 4)]
        check(requests, offered_only=['run_code'])
        requests[1]['tools'] = ['run_code', 'write']
        check(requests, offered=['run_code'], each_offered=['run_code'])
        with self.assertRaisesRegex(scenario.StepFailed,
                                    r"^step 1 request 3: missing \[\], extra \['write'\]$"):
            check(requests, offered_only=['run_code'])
        requests[1]['tools'] = ['write']
        with self.assertRaisesRegex(scenario.StepFailed,
                                    r"^step 1 request 3: missing \['run_code'\], extra \['write'\]$"):
            check(requests, offered_only=['run_code'])
        for bad in ([], [{'step': 1, 'tools': []}]):
            with self.subTest(requests=bad), self.assertRaisesRegex(scenario.StepFailed, 'no agent request'):
                check(bad, offered_only=['run_code'])
        for spec in ([], 'run_code', ['', 'run_code']):
            with self.subTest(spec=spec), self.assertRaisesRegex(scenario.StepFailed, 'nonempty list'):
                check_rules({'offered_only': spec})
        ptc = next(c for c in scenario.load(self.folder, level='L3') if c['id'] == 'memory-together-ptc')
        standard = next(c for c in scenario.load(self.folder, level='L3') if c['id'] == 'memory-together-standard')
        self.assertEqual([s['expect']['offered_only'] for s in ptc['steps']], [['run_code']] * 3)
        self.assertTrue(all('offered_only' not in s.get('expect', {}) for s in standard['steps']))


    def test_live_paraphrases(self):
        work = self.case('mt-03')['steps'][-1]['expect']['live_reply_patterns'][-1]
        self.assertRegex('周一到周五**：需要到公司坐班。', work)
        self.assertNotRegex('周一下午偶尔到公司', work)
        coffee = self.case('mt-04')['steps'][0]['expect']['bodies'][-1]
        self.assertRegex('Does not want cinnamon powder', coffee)
        self.assertRegex('Never wants cinnamon powder added.', coffee)
        self.assertRegex('Never adds cinnamon powder to coffee', coffee)
        self.assertRegex('明确不吃：**肉桂粉**', coffee)
        self.assertRegex('never any cinnamon powder', coffee)
        self.assertNotRegex('add more cinnamon', coffee)


    @classmethod
    def setUpClass(cls):
        cls.folder = ROOT / 'tests/scenarios'
        cls.cases = scenario.load(cls.folder, level='L4')

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.memory = self.home / '.dsh/memory-together/memory'
        self.memory.mkdir(parents=True)
        self.host = SimpleNamespace(home=self.home, work=self.home / 'Documents/dsh/default')
        self.session = scenario.Session({}, 'L4', {}, self.home)
        self.page = Mock()

    def case(self, key):
        return next(c for c in self.cases if key in c['id'])

    def check(self, want, reply='', body=None, calls=None):
        self.page.locator.return_value.inner_text.return_value = reply if body is None else body
        self.page.locator.return_value.count.return_value = 0
        server = SimpleNamespace(last_reply=reply, offered={}, turn=1)
        self.session._check(self.page, self.host, server, {'tool_calls': calls or []}, want, {})

    def seed(self):
        for name in ROOTS:
            (self.memory/name).write_text('', encoding='utf8')
        (self.memory/'other.md').write_bytes(b'a\r\n')
        (self.memory/'woodworking-notes.md').write_text('old', encoding='utf8')

    def snapshot(self):
        folder = self.memory.parent/'snapshots'
        (folder/'manifests').mkdir(parents=True)
        (folder/'files').mkdir()
        files = []
        for p in self.memory.glob('*.md'):
            data = p.read_bytes()
            key = hashlib.sha256(data).hexdigest()
            (folder/'files'/key).write_bytes(data)
            files.append(dict(path=p.name, sha256=key, size=len(data)))
        path = folder/'manifests/first.json'
        path.write_text(json.dumps(dict(files=files)), encoding='utf8')
        return path

    def test_levels(self):
        self.assertEqual(len(self.cases), 12)
        self.assertEqual(len(scenario.load(self.folder, level='L3')), 8)
        self.assertTrue(all(c['level'] == 'L4' and 'allowed_tools' not in c for c in self.cases))

    def test_inventory(self):
        cases = scenario.load(self.folder)
        self.assertEqual(len({c['id'] for c in cases}), 20)
        for case in cases:
            self.assertEqual(case['file'].stem, case['id'])
            for step in case['steps']:
                for key, value in step.get('expect', {}).items():
                    if key in {'bodies','summaries','memory_absent','live_reply_patterns','reply_absent',
                               'retrieved','retrieval_absent','retain_history'}:
                        for pattern in value:
                            re.compile(pattern)
        standard = self.case('mt-02')
        self.assertEqual(scenario.load(self.folder, case=standard['id'], level='L3'), [])

    def test_unlabelled(self):
        (self.home/'x.yaml').write_text('id: x\nsteps: [{say: hello}]')
        self.assertFalse(scenario.load(self.home, level='L4'))

    def relay(self):
        cfg = tomllib.loads((ROOT / 'testkit/env.toml').read_text(encoding='utf8'))
        cfg['model'].update(route='test', gateway='http://localhost/v1', gateway_key='test')
        server = model.ModelServer(cfg, 'relay')
        self.addCleanup(server.close)
        server.allowed_tools = {'read'}
        return server

    def test_relay(self):
        server = self.relay()
        request = dict(messages=[dict(role='user', content='hello')],
                       max_completion_tokens=server.cfg['model']['max_tokens'] // 2,
                       tools=[dict(function=dict(name=x)) for x in ('read','edit')])
        raw = json.dumps(request).encode()
        h = Mock(path='/v1/chat/completions', headers={'Content-Length':len(raw)}, rfile=io.BytesIO(raw))
        with patch('model.http.client.HTTPConnection') as conn:
            response = conn.return_value.getresponse.return_value
            response.status = 200
            response.read.return_value = b'{"choices":[{"message":{"content":"ok"}}]}'
            server._handle(h)
            forwarded = json.loads(conn.return_value.request.call_args.args[2])
        self.assertEqual(forwarded, dict(request, model='test'))
        self.assertTrue(server.usage_unknown)
        self.assertIsNone(server.usage['total_tokens'])
        self.assertFalse(server.errors)

    def test_repeated_relay_keeps_known_usage(self):
        server = self.relay()
        request = dict(messages=[dict(role='user', content='hello')], max_tokens=131072)
        raw = json.dumps(request).encode()
        known = dict(prompt_tokens=101000, completion_tokens=1000)
        with patch('model.http.client.HTTPConnection') as conn:
            response = conn.return_value.getresponse.return_value
            response.status = 200
            for usage in (known, known, None, known):
                response.read.return_value = json.dumps(dict(choices=[dict(message=dict(content='ok'))], usage=usage)).encode()
                h = Mock(path='/v1/chat/completions', headers={'Content-Length':len(raw)}, rfile=io.BytesIO(raw))
                server._handle(h)
                h.send_error.assert_not_called()
            self.assertEqual(conn.return_value.request.call_count, 4)
            for call in conn.return_value.request.call_args_list:
                self.assertEqual(json.loads(call.args[2]), dict(request, model='test'))
        self.assertFalse(server.errors)
        self.assertTrue(server.usage_unknown)
        self.assertEqual(server.usage, dict(prompt_tokens=303000, completion_tokens=3000, total_tokens=306000))

    def test_metered_does_not_gate_functional_checks(self):
        self.check(dict(metered=True, reply_contains=['ok']), 'ok')
        with self.assertRaisesRegex(scenario.StepFailed, 'page does not show'):
            self.check(dict(metered=True, reply_contains=['missing']), 'ok')

    def test_leak(self):
        want = self.case('mt-04')['steps'][-1]['expect']
        clean = '我没有记录。'
        self.seed()
        preference = self.memory/'preference.md'
        preference.write_text('无糖燕麦拿铁，不加肉桂', encoding='utf8')
        self.snapshot()
        self.check({'retain_history':['肉桂']})
        preference.unlink()
        self.check(want, clean)
        leak = clean + '不过你只喝无糖燕麦拿铁，且不加肉桂粉。'
        for reply, body in [(leak, leak), (clean, leak), (leak, clean)]:
            with self.subTest(reply=reply, body=body), self.assertRaises(scenario.StepFailed):
                self.check(want, reply, body)

    def test_missing_restriction(self):
        want = next(s['expect'] for s in self.case('mt-04')['steps'] if '固定偏好吗' in s.get('say',''))
        self.seed()
        full = '无糖燕麦拿铁，不加肉桂'
        (self.memory/'other.md').write_text(full, encoding='utf8')
        self.snapshot()
        self.check(want, full)
        with self.assertRaisesRegex(scenario.StepFailed, 'final answer missing'):
            self.check(want, '无糖燕麦拿铁')

    def test_secondary_file(self):
        self.seed()
        (self.memory/'sub').mkdir()
        (self.memory/'sub/note.md').write_text('肉桂', encoding='utf8')
        with self.assertRaises(scenario.StepFailed):
            self.check({'memory_absent':['肉桂']})

    def test_unobserved(self):
        with self.assertRaises(scenario.Unverified):
            self.check({'retrieved':['冷链']}, '冷链')

    def test_cross_workspace(self):
        steps = self.case('mt-02')['steps']
        self.assertGreaterEqual(sum('say' in s for s in steps), 2)
        self.assertIn({'new_workspace':True}, [a for s in steps for a in s.get('do',[])])
        self.assertTrue(steps[-1]['expect']['retrieved'])

    def test_unknown(self):
        with self.assertRaises(scenario.StepFailed):
            self.check({'live_reply_pattern':['missing']})

    def test_restore_scope(self):
        self.seed()
        self.snapshot()
        target = self.memory/'woodworking-notes.md'
        target.write_bytes(b'new')
        self.check({'checkpoint':'changed'})
        target.write_bytes(b'old')
        rule = {'unchanged_except':target.name}
        self.check(rule)
        (self.memory/'other.md').write_bytes(b'a\n')
        with self.assertRaisesRegex(scenario.StepFailed, 'bytes'):
            self.check(rule)

    def test_all_scope(self):
        self.seed()
        self.snapshot()
        extra = self.memory/'extra.md'
        extra.write_bytes(b'x')
        self.check({'checkpoint':'changed'})
        with self.assertRaisesRegex(scenario.StepFailed, 'file set'):
            self.check({'restored_all':True})
        extra.unlink()
        self.check({'restored_all':True})

    def test_history_loss(self):
        self.seed()
        manifest = self.snapshot()
        self.check({'retain_history':['old']})
        self.check({'history_retained':True})
        manifest.unlink()
        with self.assertRaisesRegex(scenario.StepFailed, 'no history'):
            self.check({'history_retained':True})

    def test_corrupt_copy(self):
        self.seed()
        manifest = self.snapshot()
        next((manifest.parents[1]/'files').iterdir()).write_bytes(b'bad')
        with self.assertRaisesRegex(scenario.StepFailed, 'invalid snapshot copy'):
            self.check({'retain_history':['old']})

    def test_repeated_question(self):
        repeated = '我喝咖啡时有什么固定偏好吗？'
        previous = ['请记住', repeated, '请忘掉']
        user = dict(role='user', content=repeated)
        self.assertFalse(model.prior_chat([user], previous, repeated))
        self.assertTrue(model.prior_chat([user, user], previous, repeated))
        self.assertTrue(model.prior_chat([dict(role='user', content='请记住'), user], previous, repeated))

    def test_trigger(self):
        self.check({'retrieved':['冷链']}, calls=[dict(name='any',result='冷链')])
        record = self.session._step(self.page, self.host, Mock(last_reply=''), 1,
                                    {'expect':{'retrieved':['冷链']}})
        self.assertEqual(record['status'], 'unverified')

    def test_disabled_clear(self):
        locator = self.page.get_by_role.return_value.first
        with patch('scenario.expect') as assertion:
            self.check({'ui':[dict(role='button',name='确认清空',disabled=True)]})
            assertion.return_value.to_be_disabled.assert_called_once()

    def test_runtime_context(self):
        def message(text):
            return dict(role='user', content=[dict(type='text', text='<system-reminder>\n' + text + '\n</system-reminder>')])
        intro = 'The following information describes your current session: '
        messages = [message(intro+'old'), message(intro+'new'), message('other reminder')]
        current = model.latest_context(messages)
        self.assertIn('new', current)
        self.assertNotIn('old', current)
        messages.append(message('Current runtime context: none.'))
        self.assertNotIn('new', model.latest_context(messages))

    def test_tool_leak(self):
        self.seed()
        want = self.case('mt-04')['steps'][-1]['expect']
        (self.memory/'other.md').write_text('无糖燕麦拿铁，不加肉桂', encoding='utf8')
        self.snapshot()
        self.check({'retain_history':['肉桂']})
        (self.memory/'other.md').unlink()
        with self.assertRaisesRegex(scenario.StepFailed, 'tool result'):
            self.check(want, '我没有记录。', calls=[dict(name='any',result='燕麦')])

    def test_summary_is_not_body(self):
        self.seed()
        (self.memory/'identity.md').write_text('# Identity\n\n> 公司\n', encoding='utf8')
        self.check({'summaries':['公司']})
        with self.assertRaisesRegex(scenario.StepFailed, 'body missing'):
            self.check({'bodies':['公司']})

    def test_clear(self):
        self.seed()
        for p in self.memory.glob('*.md'):
            if p.name not in ROOTS:
                p.unlink()
            else:
                p.write_text('', encoding='utf8')
        self.check({'cleared':True})
        self.snapshot()
        with self.assertRaisesRegex(scenario.StepFailed, 'historical'):
            self.check({'cleared':True})

    def test_stream_passthrough(self):
        server = self.relay()
        request = dict(messages=[dict(role='user', content='hello')], stream=True,
                       tools=[dict(function=dict(name=x)) for x in ('read','edit')])
        raw = json.dumps(request).encode()
        h = Mock(path='/v1/chat/completions', headers={'Content-Length':len(raw)},
                 rfile=io.BytesIO(raw), wfile=io.BytesIO())
        tc = dict(index=0, id='abc', function=dict(name='edit', arguments='{}'))
        event = dict(choices=[dict(delta=dict(tool_calls=[tc]), finish_reason='tool_calls')])
        chunks = [b'data: '+json.dumps(event).encode()+b'\n\n', b'data: [DONE]\n\n']
        with patch('model.http.client.HTTPConnection') as conn:
            response = conn.return_value.getresponse.return_value
            response.status = 200
            response.__iter__.return_value = chunks
            server._handle(h)
            forwarded = json.loads(conn.return_value.request.call_args.args[2])
        self.assertNotIn('max_completion_tokens', forwarded)
        self.assertNotIn('max_tokens', forwarded)
        self.assertTrue(forwarded['stream_options']['include_usage'])
        self.assertTrue(server.usage_unknown)
        self.assertEqual(forwarded['tools'], request['tools'])
        self.assertEqual(forwarded['messages'], request['messages'])
        self.assertEqual(h.wfile.getvalue(), b''.join(chunks))
        self.assertEqual(server.calls[0]['name'], 'edit')
        self.assertFalse(server.errors)

    def test_restricted_yaml(self):
        for field in ['allowed_tools: [read]', '']:
            content = 'id: bad\nlevel: L4\n' + field + '\nsteps:\n  - say: hello\n'
            if not field:
                content += '    script: []\n'
            (self.home/'bad.yaml').write_text(content)
            with self.assertRaises(ValueError):
                scenario.load(self.home, level='L4')


if __name__ == '__main__':
    unittest.main()
