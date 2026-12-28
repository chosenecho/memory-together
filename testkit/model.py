"""OpenAI-compatible model endpoint for the test host.

scripted: each user turn gets a list of tool calls; they are returned one per agent request,
          then the turn ends with a short text reply. No network. A string argument "$last.a.b"
          is replaced with that field of the previous tool result (JSON), e.g. a document id.
          Requests that offer no tools (background helpers) get the short reply and keep the script.
relay:    requests are forwarded to the gateway with the configured route. Reported usage is
          recorded for observation only.
Both modes record every tool call the model made and the result the host returned.
"""
import http.client
import json
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

MODEL_ID = 'tt-model'
FINAL_TEXT = '好的，已完成。'


def latest_context(messages):
    # DSH also emits unrelated reminders after a runtime-context snapshot.
    for message in reversed(messages):
        if message.get('role') != 'user':
            continue
        content = message.get('content', '')
        parts = content if isinstance(content, list) else [content]
        for part in reversed(parts):
            text = part.get('text', '') if isinstance(part, dict) else str(part)
            if '<system-reminder>' in text and (
                    'The following information describes your current session' in text
                    or 'Current runtime context: none.' in text):
                return text
    return ''


def prior_chat(messages, previous, current):
    # A fresh session can legitimately ask the identical question again.
    texts = [str(m.get('content', '')) for m in messages if m.get('role') == 'user']
    return any(sum(item.count(text) for item in texts) > current.count(text) for text in previous)


class ModelServer:
    def __init__(self, cfg, mode):
        if mode not in ('scripted', 'relay'):
            raise ValueError(mode)
        self.cfg, self.mode = cfg, mode
        self.lock = threading.Lock()
        self.relay_lock = threading.Lock()
        self.turn = 0
        self.turn_results = {}
        self.pending = []
        self.calls = []        # every tool call: {turn, name, args, id, result}
        self.requests = 0
        self.usage = dict.fromkeys(('prompt_tokens', 'completion_tokens', 'total_tokens'),
                                   0 if mode == 'scripted' else None)
        self._missing = set()
        self._in_flight = 0
        self.offered = {}      # turn -> tool names offered to the agent
        self.snapshots = {}
        self.markers = ()
        self.mark_previous = ()
        self.current_question = ""
        self.finished = set()  # turns whose last agent response carried no tool call
        self.last_reply = ''
        self.errors = []
        self.models = set()
        server = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                server._handle(self)

        self.httpd = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.port = self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    @property
    def base_url(self):
        return f'http://127.0.0.1:{self.port}/v1'

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()

    def begin_turn(self, script=(), markers=()):
        with self.lock:
            self.turn += 1
            self.turn_results.clear()
            self.last_reply = ''
            self.markers = tuple(markers)
            self.pending = [dict(step) for step in script]

    def turn_calls(self, turn=None):
        turn = self.turn if turn is None else turn
        return [c for c in self.calls if c['turn'] == turn]

    def _attach_results(self, messages):
        by_id = {c['id']: c for c in self.calls}
        for m in messages:
            if m.get('role') == 'tool' and m.get('tool_call_id') in by_id:
                content = m.get('content')
                if isinstance(content, list):
                    content = ' '.join(p.get('text', '[' + p.get('type', '?') + ']') for p in content if isinstance(p, dict))
                call = by_id[m['tool_call_id']]
                call['result'] = str(content) if content is not None else ''
                if call['turn'] == self.turn:
                    self.turn_results[call['id']] = str(content)

    def _handle(self, h):
        if urlsplit(h.path).path != '/v1/chat/completions':
            h.send_error(404)
            return
        body = json.loads(h.rfile.read(int(h.headers.get('Content-Length') or 0)) or b'{}')
        with self.lock:
            self.requests += 1
            if self.mode == 'relay':
                self._in_flight += 1
            self._attach_results(body.get('messages', []))
            offered = {t.get('function', {}).get('name') for t in body.get('tools') or []}
            self.offered.setdefault(self.turn, set()).update(offered)
            # Retain counts only, never the prompt or the user's files.
            system = ' '.join(str(m.get('content', '')) for m in body.get('messages', [])
                              if m.get('role') == 'system')
            snapshots = self.snapshots.setdefault(self.turn, [])
            reminder = next((str(m.get('content', '')) for m in reversed(body.get('messages', []))
                             if m.get('role') == 'user' and '<system-reminder>' in str(m.get('content', ''))), '')
            context = system + '\n' + latest_context(body.get('messages', []))
            prior = prior_chat(body.get('messages', []), self.mark_previous, self.current_question)
            snapshots.append({'prior_chat': prior, 'context': {key: context.count(key) for key in self.markers},
                              'step': len(snapshots)+1, 'tools': sorted(filter(None, offered)),
                              'views': [name for name, label in [('reading', 'PDF positions for the current user messages')]
                                        if label in reminder],
                              'system': {key: system.count(key) for key in self.markers}})
            body['_offered'] = offered
        try:
            if self.mode == 'scripted':
                self._scripted(h, body)
            else:
                with self.relay_lock:
                    # DSH can send the next request on receiving the last SSE
                    # chunk, before the previous handler has recorded its calls.
                    with self.lock:
                        self._attach_results(body.get('messages', []))
                    self._relay(h, body)
        except Exception as error:
            self.errors.append(f'{type(error).__name__}: {error}')
            try:
                h.send_error(502)
            except OSError:
                pass

    def _resolve(self, value):
        if isinstance(value, dict):
            return {k: self._resolve(v) for k, v in value.items()}
        if isinstance(value, list):
            return [self._resolve(v) for v in value]
        if isinstance(value, str) and value.startswith('$last.'):
            last = next((c for c in reversed(self.calls) if c['result']), None)
            current = json.loads(last['result']) if last else None
            for key in value[len('$last.'):].split('.'):
                current = current[int(key)] if isinstance(current, list) else (current or {}).get(key)
            if current is None:
                raise ValueError(f'{value} not found in previous tool result')
            return current
        return value

    def _scripted(self, h, body):
        agent = bool(body['_offered'])
        with self.lock:
            turn = self.turn
            step = None
            if agent and self.pending:
                head = self.pending[0]
                last = self.calls[-1] if self.calls and self.calls[-1]['turn'] == turn else None
                polling = 'until' in head and last and last['name'] == head['tool'] and head.get('_tries')
                if polling and head['until'] not in (last['result'] or '') and head['_tries'] < head.get('max', 10):
                    step = head
                elif polling:
                    self.pending.pop(0)
                    head = self.pending[0] if self.pending else None
                    step = head
                else:
                    step = head
                if step is not None:
                    step['_tries'] = step.get('_tries', 0) + 1
                    if 'until' not in step:
                        self.pending.pop(0)
        if step and step.get('_tries', 1) > 1:
            time.sleep(step.get('interval_ms', 1000) / 1000)
        if step and step['tool'] not in body['_offered']:
            self.errors.append(f'scripted tool {step["tool"]} not offered by host')
            step = None
        if step:
            call = {'turn': turn, 'id': 'call_' + uuid.uuid4().hex[:12], 'name': step['tool'],
                    'args': self._resolve(step.get('args', {})), 'result': None}
            self.calls.append(call)
            delta = {'role': 'assistant', 'content': None, 'tool_calls': [{
                'index': 0, 'id': call['id'], 'type': 'function',
                'function': {'name': call['name'], 'arguments': json.dumps(call['args'], ensure_ascii=False)}}]}
            finish = 'tool_calls'
        else:
            delta, finish = {'role': 'assistant', 'content': FINAL_TEXT}, 'stop'
            if agent:
                self.finished.add(turn)
        usage = {'prompt_tokens': 0, 'completion_tokens': 0, 'total_tokens': 0}
        chunks = [{'choices': [{'index': 0, 'delta': delta, 'finish_reason': None}]},
                  {'choices': [{'index': 0, 'delta': {}, 'finish_reason': finish}]},
                  {'choices': [], 'usage': usage}]
        if not body.get('stream'):
            message = {k: v for k, v in delta.items() if v is not None}
            self._json(h, {'id': 'chatcmpl-tt', 'object': 'chat.completion', 'created': int(time.time()), 'model': MODEL_ID,
                           'choices': [{'index': 0, 'message': message, 'finish_reason': finish}], 'usage': usage})
            return
        h.send_response(200)
        h.send_header('Content-Type', 'text/event-stream')
        h.end_headers()
        for chunk in chunks:
            event = {'id': 'chatcmpl-tt', 'object': 'chat.completion.chunk', 'created': int(time.time()), 'model': MODEL_ID, **chunk}
            h.wfile.write(b'data: ' + json.dumps(event, ensure_ascii=False).encode() + b'\n\n')
        h.wfile.write(b'data: [DONE]\n\n')

    def _json(self, h, value):
        data = json.dumps(value, ensure_ascii=False).encode()
        h.send_response(200)
        h.send_header('Content-Type', 'application/json')
        h.send_header('Content-Length', str(len(data)))
        h.end_headers()
        h.wfile.write(data)

    def _relay(self, h, body):
        model = self.cfg['model']
        agent = bool(body.pop('_offered'))
        body = {**body, 'model': model['route']}
        if body.get('stream'):
            body['stream_options'] = {**(body.get('stream_options') or {}), 'include_usage': True}
        target = urlsplit(model['gateway'])
        conn = http.client.HTTPConnection(target.hostname, target.port, timeout=300)
        usage = {}

        # A stream may repeat the final usage. Count each request only once.
        def observe(value):
            if value.get('model'):
                self.models.add(value['model'])
            reported = value.get('usage')
            if isinstance(reported, dict):
                for key in self.usage:
                    count = reported.get(key)
                    if type(count) is int and count >= 0:
                        usage[key] = count

        try:
            conn.request('POST', target.path.rstrip('/') + '/chat/completions', json.dumps(body).encode(),
                         {'Content-Type': 'application/json', 'Authorization': 'Bearer ' + model['gateway_key']})
            response = conn.getresponse()
            h.send_response(response.status)
            h.send_header('Content-Type', response.getheader('Content-Type', 'application/json'))
            h.end_headers()
            with self.lock:
                turn = self.turn
            if response.status != 200:
                data = response.read()
                self.errors.append(f'gateway HTTP {response.status}')
                try:
                    error = json.loads(data)
                except ValueError:
                    error = None
                if isinstance(error, dict):
                    observe(error)
                h.wfile.write(data)
                return
            if not body.get('stream'):
                data = response.read()
                value = json.loads(data)
                observe(value)
                if self._gateway_error(value):
                    h.wfile.write(data)
                    return
                tool_calls = (value.get('choices') or [{}])[0].get('message', {}).get('tool_calls') or []
                for tc in tool_calls:
                    self._record(turn, tc['id'], tc['function']['name'], tc['function'].get('arguments'))
                h.wfile.write(data)
                if not tool_calls and agent:
                    self.last_reply = value['choices'][0]['message'].get('content') or ''
                    self.finished.add(turn)
                return
            calls = {}
            reply = []
            failed = False
            finished = False
            for raw in response:
                h.wfile.write(raw)
                h.wfile.flush()
                line = raw.strip()
                if not line.startswith(b'data:') or line[5:].strip() == b'[DONE]':
                    continue
                chunk = json.loads(line[5:])
                if self._gateway_error(chunk):
                    failed = True
                observe(chunk)
                for choice in chunk.get('choices') or []:
                    finished |= choice.get('finish_reason') in ('stop', 'tool_calls')
                    if agent and choice.get('index', 0) == 0:
                        reply.append((choice.get('delta') or {}).get('content') or '')
                    for tc in (choice.get('delta') or {}).get('tool_calls') or []:
                        slot = calls.setdefault(tc.get('index', 0), {'id': None, 'name': '', 'args': ''})
                        slot['id'] = tc.get('id') or slot['id']
                        fn = tc.get('function') or {}
                        slot['name'] += fn.get('name') or ''
                        slot['args'] += fn.get('arguments') or ''
            if failed or not finished:
                if not failed:
                    self.errors.append('gateway stream ended without a finish reason')
                return
            for slot in calls.values():
                self._record(turn, slot['id'], slot['name'], slot['args'])
            if agent and not calls:
                self.last_reply = ''.join(reply)
                self.finished.add(turn)
        finally:
            conn.close()
            self._meter(usage)

    def _gateway_error(self, value):
        error = value.get('error')
        for choice in value.get('choices') or []:
            error = error or choice.get('error') or (choice.get('delta') or {}).get('error')
            if choice.get('finish_reason') in ('error', 'length', 'content_filter') and not error:
                error = {'code':choice['finish_reason']}
        if not error:
            return False
        code = str(error.get('code') or error.get('type') or 'unknown') if isinstance(error, dict) else 'unknown'
        if 'concurrency_limit' in str(error):
            code = 'concurrency_limit'
        self.errors.append('gateway error: ' + code[:64])
        return True

    def _meter(self, usage):
        if 'total_tokens' not in usage and 'prompt_tokens' in usage and 'completion_tokens' in usage:
            usage['total_tokens'] = usage['prompt_tokens'] + usage['completion_tokens']
        with self.lock:
            self._in_flight -= 1
            self._missing.update(self.usage.keys() - usage.keys())
            for key, count in usage.items():
                self.usage[key] = (self.usage[key] or 0) + count

    @property
    def usage_unknown(self):
        return self._in_flight > 0 or 'total_tokens' in self._missing

    def usage_report(self):
        # A timed-out relay may finish after the scenario has closed.
        with self.lock:
            missing = self.usage.keys() if self._in_flight else self._missing
            report = {'usage': self.usage.copy(), 'usage_missing': sorted(missing)}
            if self.usage_unknown:
                report['usage_unknown'] = True
            return report

    def _record(self, turn, call_id, name, arguments):
        try:
            args = json.loads(arguments) if arguments else {}
        except json.JSONDecodeError:
            args = {'_raw': arguments}
        with self.lock:
            self.calls.append({'turn': turn, 'id': call_id, 'name': name, 'args': args, 'result': None})
