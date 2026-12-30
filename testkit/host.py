"""Isolated DSH Web host on this machine: fresh profile, packed plugins, loopback-only network."""
import base64
import errno
import hashlib
import json
import os
import platform
import re
import shutil
import socket
import subprocess
import tarfile
import time
from pathlib import Path

import runtime
from config import KIT, MEMORY_FIXTURES, plugin_repo

KEEP_ENV = {'SYSTEMROOT', 'WINDIR', 'PATH', 'PATHEXT', 'COMSPEC', 'PROGRAMFILES', 'PROGRAMFILES(X86)',
            'SYSTEMDRIVE', 'OS', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS', 'LANG'}
TOKEN = re.compile(r'http://127\.0\.0\.1:(\d+)/\?token=([\w-]+)')


def free_port(first):
    for port in range(first, first + 200):
        with socket.socket() as s:
            try:
                s.bind(('127.0.0.1', port))
            except OSError as error:
                if error.errno not in (errno.EADDRINUSE, errno.EACCES, getattr(errno, 'WSAEACCES', errno.EACCES)):
                    raise
                continue
            return s.getsockname()[1]
    raise RuntimeError('no free port')


def pack(cfg, repo, dest):
    """Install the plugin the way a package install would see it: npm pack, then extract."""
    out = dest.parent / '.packs'
    out.mkdir(exist_ok=True)
    done = subprocess.run([str(runtime.npm_bin(cfg)), 'pack', '--json', '--ignore-scripts', '--pack-destination', str(out)],
                          cwd=repo, capture_output=True, text=True, env=runtime.node_env(cfg), check=True)
    packed = json.loads(done.stdout)
    info = packed[0] if isinstance(packed, list) else packed[dest.name]
    archive = out / info['filename']
    digest = base64.b64encode(hashlib.sha512(archive.read_bytes()).digest()).decode('ascii')
    if info['integrity'] != 'sha512-' + digest:
        raise ValueError(f'package integrity mismatch: {archive.name}')
    with tarfile.open(archive) as t:
        for member in t.getmembers():
            member.name = member.name.split('/', 1)[1] if '/' in member.name else ''
        t.extractall(dest, members=[m for m in t.getmembers() if m.name], filter='data')
        for member in t.getmembers():
            if member.isfile() and t.extractfile(member).read() != (dest / member.name).read_bytes():
                raise ValueError(f'installed file differs from package: {member.name}')
    return info


def link_dir(link, target):
    if platform.system() == 'Windows':
        subprocess.run(['cmd', '/c', 'mklink', '/J', str(link), str(target)], check=True, capture_output=True)
    else:
        link.symlink_to(target, target_is_directory=True)


def git_state(repo):
    def git(*args):
        r = subprocess.run(['git', '-C', str(repo), *args], capture_output=True, text=True)
        return r.stdout.strip() if r.returncode == 0 else None
    return {'commit': git('rev-parse', 'HEAD'), 'dirty': bool(git('status', '--porcelain'))}


class Host:
    def __init__(self, cfg, run_dir, plugins, model_url, memory_fixtures=()):
        self.cfg, self.dir, self.plugins = cfg, Path(run_dir), list(plugins)
        self.model_url, self.memory_fixtures = model_url, list(memory_fixtures)
        self.home = self.dir / 'home'
        self.tmp = self.dir / 'tmp'
        # DSH Web creates and opens this folder as its default workspace.
        self.work = self.home / 'Documents' / 'deepseek-harness' / 'default-workspace'
        self.profile = self.home / '.dsh' / 'profiles' / 'web'
        self.log = self.dir / 'web.log'
        self.proc = None
        self.url = None
        self.builds = {}
        self.installed = {}

    def prepare(self):
        runtime.ensure(self.cfg)
        modules = self.profile / 'node_modules'
        modules.mkdir(parents=True)
        self.work.mkdir(parents=True)
        if platform.system() == 'Linux':
            # DSH rejects the HOME fallback returned by xdg-user-dir in an empty profile.
            config = self.home / '.config'
            config.mkdir(exist_ok=True)
            (config / 'user-dirs.dirs').write_text('XDG_DOCUMENTS_DIR="$HOME/Documents"\n', encoding='utf8')
        self.tmp.mkdir(parents=True)
        link_dir(modules / '@deepseek-ai', runtime.dsh_dir(self.cfg) / 'node_modules' / '@deepseek-ai')
        bundles, deps = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'], {}
        for plugin in self.plugins:
            repo = self.cfg.get('benchmark_repo') or plugin_repo(self.cfg, plugin)
            meta = json.loads((repo / 'package.json').read_text(encoding='utf8'))
            info = pack(self.cfg, repo, modules / meta['name'])
            self.installed[plugin] = modules / meta['name']
            bundles.append(meta['name'])
            deps[meta['name']] = meta['version']
            self.builds[plugin] = {'package': meta['name'], 'version': meta['version'],
                                   'pack_sha512': info.get('integrity'), **git_state(repo)}
        (self.profile / 'package.json').write_text(json.dumps(
            {'name': 'tt-profile', 'private': True, 'dsh': {'profile': {'bundles': bundles}}, 'dependencies': deps},
            indent=2), encoding='utf8')
        m = self.cfg['model']
        (self.profile / 'cordis.patch.yml').write_text(f'''- id: agent-default-model
  config:
    provider: tt
    model: tt-model
- id: llm-pi-ai
  config:
    providers:
      tt:
        apiKeyEnv: TT_MODEL_KEY
        api: openai-completions
        baseURL: {self.model_url}
        models:
          - id: tt-model
            contextWindow: {m["context_window"]}
            maxTokens: {m["max_tokens"]}
            input: [text, image]
- id: working-directory
  config:
    defaultDirectory: {json.dumps(str(self.work))}
- id: working-directory-context
  disabled: true
- id: session-title-llm
  disabled: true
- id: llm-retry
  disabled: true
''', encoding='utf8')
        memory = self.home / ".dsh" / "memory-together" / "memory"
        if self.memory_fixtures:
            from evidence import ROOTS
            memory.mkdir(parents=True, exist_ok=True)
            for topic in ROOTS:
                (memory / topic).touch()
        for name in self.memory_fixtures:
            source = MEMORY_FIXTURES / name
            if source.parent != MEMORY_FIXTURES or not source.is_file():
                raise ValueError(f"unknown memory fixture: {name}")
            target = {'plain-identity.md': 'identity.md', 'conflict-activities.md': 'activities.md'}.get(name, name)
            shutil.copy2(source, memory / target)
        if self.cfg.get('plain_office'):
            text = (memory / 'material.md').read_text('utf8')
            (memory / 'material.md').write_bytes(text.split('\n\n', 2)[2].encode('utf8'))

    def start(self):
        port = free_port(self.cfg['host']['first_port'])
        env = {k: v for k, v in os.environ.items() if k.upper() in KEEP_ENV}
        env = runtime.node_env(self.cfg, env)
        home, tmp = str(self.home), str(self.tmp)
        env.update(HOME=home, USERPROFILE=home, APPDATA=home, LOCALAPPDATA=home, TEMP=tmp, TMP=tmp,
                   DSH_HOME=str(self.home / '.dsh'), TT_MODEL_KEY='tt-local', DSH_TELEMETRY_MODE='DISABLED',
                   NO_PROXY='*', PYTHONDONTWRITEBYTECODE='1')
        # In this isolated headless test profile select DSH's remote browser
        # directory picker. Local Windows profiles otherwise open an OS dialog.
        env['SSH_TTY'] = 'tt-headless'
        command = [str(runtime.node_bin(self.cfg)), '--require', str(KIT / 'loopback.cjs'), str(runtime.dsh_bin(self.cfg)),
                   '--profile', 'web', '--no-open', '--host', '127.0.0.1', '--port', str(port)]
        flags = subprocess.CREATE_NEW_PROCESS_GROUP if platform.system() == 'Windows' else 0
        self.log_handle = self.log.open('w', encoding='utf8')
        self.proc = subprocess.Popen(command, cwd=self.work, env=env, stdout=self.log_handle,
                                     stderr=subprocess.STDOUT, creationflags=flags)
        deadline = time.monotonic() + self.cfg['host']['startup_seconds']
        while time.monotonic() < deadline:
            found = TOKEN.search(self.log.read_text(encoding='utf8', errors='replace'))
            if found and found.group(1) == str(port):
                self.url = found.group(0)
                return self.url
            if self.proc.poll() is not None:
                break
            time.sleep(0.5)
        self.stop()
        tail = self.log.read_text(encoding='utf8', errors='replace')[-3000:]
        raise RuntimeError('DSH Web did not start\n' + TOKEN.sub('<url>', tail))

    def stop(self):
        if self.proc and self.proc.poll() is None:
            if platform.system() == 'Windows':
                subprocess.run(['taskkill', '/T', '/F', '/PID', str(self.proc.pid)], capture_output=True)
            else:
                self.proc.terminate()
            self.proc.wait(timeout=20)
        if getattr(self, 'log_handle', None):
            self.log_handle.close()
            self.log_handle = None
