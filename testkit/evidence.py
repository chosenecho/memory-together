"""Evidence from the isolated profile. Never infer persistence from assistant prose."""
import hashlib
import json
import re



class StepFailed(AssertionError):
    pass


class Unverified(Exception):
    pass


TOPICS = ('material relations identity history ability interests values activities possibilities').split()
ROOTS = {name + '.md' for name in TOPICS}
RULES = set('''system_counts each_offered offered_only initial_views tools offered no_tools allow_tool_errors
ui unchanged files live_reply_patterns reply_contains reply_absent memory_absent bodies summaries
checkpoint unchanged_except restored_all retain_history history_retained retrieved context_counts
fresh_session metered cleared retrieval_absent'''.split())


def check_rules(want):
    extra = set(want) - RULES
    if extra:
        raise StepFailed(f'unknown expectations: {sorted(extra)}')
    names = want.get('offered_only')
    if 'offered_only' in want and (not isinstance(names, list) or not names
                                   or any(not isinstance(n, str) or not n for n in names)):
        raise StepFailed('offered_only requires a nonempty list of tool names')


def require(patterns, text, label):
    for pattern in patterns:
        if not re.search(pattern, text, re.I):
            raise StepFailed(f'{label} missing {pattern!r}')


def exclude(patterns, text, label):
    for pattern in patterns:
        if re.search(pattern, text, re.I):
            raise StepFailed(f'{label} contains forbidden {pattern!r}')


def hashes(folder):
    return {p.relative_to(folder).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
            for p in folder.rglob('*') if p.is_file()}


def history(folder):
    rows = {}
    for path in (folder/'manifests').glob('*.json'):
        raw = path.read_bytes()
        row = json.loads(raw)
        files = {}
        texts = []
        for entry in row['files']:
            key = entry['sha256']
            if not re.fullmatch('[0-9a-f]{64}', key):
                raise StepFailed('invalid snapshot key')
            data = (folder/'files'/key).read_bytes()
            if hashlib.sha256(data).hexdigest() != key or len(data) != entry['size']:
                raise StepFailed('invalid snapshot copy')
            files[entry['path']] = key
            texts.append(data.decode('utf8'))
        if not ROOTS <= files.keys() or len(files) != len(row['files']):
            raise StepFailed('incomplete snapshot')
        rows[path.name] = (hashlib.sha256(raw).hexdigest(), files, '\n'.join(texts))
    if not rows:
        raise StepFailed('no history')
    return rows


class Evidence:
    def __init__(self):
        self.saved = None
        self.original = None
        self.retained = {}

    def check(self, host, want, record, results=None):
        base = host.home / '.dsh/memory-together'
        folder = base / 'memory'
        if {'memory_absent', 'bodies', 'summaries'} & want.keys():
            texts = {p.relative_to(folder).as_posix(): p.read_text('utf-8-sig')
                     for p in folder.rglob('*') if p.is_file() and p.suffix.lower() == '.md'}
            exclude(want.get('memory_absent', []), '\n'.join(texts.values()), 'current memory')
            if not ROOTS <= texts.keys():
                raise StepFailed(f'missing topics: {ROOTS - texts.keys()}')
            bodies, summaries = [], []
            for name, text in texts.items():
                if name in ROOTS:
                    title = re.match(r'^\s*#[ \t]+([^\n]+)(?:\n|$)', text)
                    rest = text[title.end():] if title else text
                    if title and not 0 < len(title[1].strip()) <= 60:
                        bodies.append(title[0])
                    quote = re.match(r'^\s*>[ \t]+([^\n]+)(?:\n(?:[ \t]*\n|$)|$)', rest)
                    if quote and quote[1].strip():
                        summaries.append(quote[1].strip())
                        rest = rest[quote.end():]
                    text = rest
                bodies.append(text)
            require(want.get('bodies', []), '\n'.join(bodies), 'body')
            require(want.get('summaries', []), '\n'.join(summaries), 'summary')
        if 'retain_history' in want:
            rows = history(base/'snapshots')
            if not any(all(re.search(p, text, re.I) for p in want['retain_history'])
                       for _, _, text in rows.values()):
                raise StepFailed('pre-forget snapshot missing preference')
            self.retained = {name: row[0] for name, row in rows.items()}
            record['retained'] = self.retained
        if want.get('history_retained'):
            rows = history(base/'snapshots')
            if not self.retained or any(n not in rows or rows[n][0] != key for n, key in self.retained.items()):
                raise StepFailed('pre-forget history lost or changed')
        if 'checkpoint' in want:
            self.saved = hashes(folder)
            record['before_restore'] = self.saved
            if not ROOTS <= self.saved.keys():
                raise StepFailed('incomplete library before restore')
            rows = history(base/'snapshots')
            if len(rows) != 1:
                raise Unverified('cannot identify unique original snapshot')
            self.original = next(iter(rows.values()))[1]
            record['selected_snapshot'] = self.original
        if want.get('cleared'):
            if hashes(folder).keys() != ROOTS:
                raise StepFailed('clear did not leave exactly nine topics')
            if any(hashes(base/'snapshots')) or any(base.glob('snapshots.deleting-*')):
                raise StepFailed('clear left historical copies')
            for name in ROOTS:
                text = (folder/name).read_text('utf-8-sig')
                if text.strip():
                    raise StepFailed(f'topic not reset: {name}')
        if 'unchanged_except' in want or want.get('restored_all'):
            actual = hashes(folder)
            record['after_restore'] = actual
            if self.saved is None:
                raise StepFailed('missing restore baseline')
            if not self.original:
                raise Unverified('cannot identify unique original snapshot')
            expected = self.original.copy()
            if 'unchanged_except' in want:
                name = want['unchanged_except']
                expected = {**self.saved, name: self.original[name]}
            if actual != expected:
                raise StepFailed('restored file set or bytes differ from expected')
            if actual == self.saved:
                raise Unverified('no changed content to restore')
        if 'retrieved' in want or 'retrieval_absent' in want:
            if results is None:
                results = '\n'.join(str(c.get('result') or '') for c in record['tool_calls'])
            exclude(want.get('retrieval_absent', []), results, 'tool result')
            for pattern in want.get('retrieved', []):
                if not re.search(pattern, results, re.I):
                    raise Unverified(f'no observed retrieval of {pattern!r}')
