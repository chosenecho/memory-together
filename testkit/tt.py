"""Run Memory Together scenarios against a fresh local DSH Web profile."""
import argparse
import json
import sys
from pathlib import Path

sys.dont_write_bytecode = True

import config
import runtime
import scenario


def check(_args):
    cfg = config.load()
    runtime.ensure(cfg)
    return script(
        [str(runtime.node_bin(cfg)), str(config.ROOT / "tests" / "check-plugin.mjs")],
        config.ROOT,
        runtime.node_env(cfg),
    )


def script(args, cwd, env):
    import subprocess

    return subprocess.run(args, cwd=cwd, env=env).returncode


def test(args):
    if args.level not in ("L3", "L4"):
        raise SystemExit("--level must be L3 or L4")
    cfg = config.load()
    runtime.ensure(cfg)
    cases = scenario.load(config.ROOT / "tests" / "scenarios", case=args.case, level=args.level)
    if not cases:
        raise SystemExit("no scenario selected")
    out = Path(args.out or "testkit-results").resolve()
    if any((out / item['id']).exists() for item in cases):
        from tempfile import mkdtemp
        out = Path(mkdtemp(prefix='rerun-', dir=out))
    status = 0
    for case in cases:
        result = scenario.Session(cfg, args.level, case, out / case["id"]).run()
        print(json.dumps(result, ensure_ascii=False))
        status |= result.get("status") != "pass"
    return int(status)


parser = argparse.ArgumentParser(description=__doc__)
commands = parser.add_subparsers(dest="command", required=True)
commands.add_parser("check")
run = commands.add_parser("test")
run.add_argument("--level", default="L3")
run.add_argument("--case")
run.add_argument("--out", type=Path)
args = parser.parse_args()
result = {"check": check, "test": test}[args.command](args)
sys.exit(result)
