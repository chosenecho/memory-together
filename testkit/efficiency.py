"""MT-10. Compare two frozen package directories in alternating fresh DSH Web profiles."""
import argparse
import json
import subprocess
import sys
from pathlib import Path

import config
import runtime
import scenario


def run(cfg, repo, dest, preset, plain):
    sc = scenario.load(config.ROOT / 'tests/scenarios', level='L4',
                       case='memory-together-efficiency-l4')[0]
    sc['preset'] = {'ptc': 'PTC 模式', 'standard': '标准模式'}[preset]
    if plain:
        sc['steps'][0]['expect']['context_counts']['办公环境适合优化'] = 0
    result = scenario.Session(dict(cfg, benchmark_repo=repo, plain_office=plain), 'L4', sc, dest).run()
    # Same evidence policy as tt.py. Keep the private transcript inside the isolated run.
    (dest / 'result.json').write_text(json.dumps(result, ensure_ascii=False), 'utf8')
    meter = subprocess.run([str(runtime.node_bin(cfg)), str(config.KIT / 'meter.mjs'), str(dest)],
                           capture_output=True, text=True, encoding='utf8')
    if meter.returncode:
        print(dest.name, 'unverified', 'missing or invalid session measurements', flush=True)
        return False
    print(dest.name, meter.stdout.strip(), flush=True)
    metrics = json.loads((dest / 'metrics.json').read_text('utf8'))
    return result['status'] == 'pass' and metrics['reads'] is not None and not metrics['errors']


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('baseline', type=Path)
    parser.add_argument('candidate', type=Path)
    parser.add_argument('--out', required=True, type=Path)
    parser.add_argument('--preset', choices=['ptc', 'standard'], default='standard')
    parser.add_argument('--plain', action='store_true')
    parser.add_argument('--pairs', type=int, default=5)
    parser.add_argument('--start', type=int, default=1)
    parser.add_argument('--end', type=int)
    args = parser.parse_args()
    cfg = config.load()
    runtime.ensure(cfg)
    ok = True
    for i, repo in enumerate([args.baseline, args.candidate] * args.pairs, 1):
        if not args.start <= i <= (args.end or 2 * args.pairs):
            continue
        if not (repo / 'package.json').is_file():
            raise SystemExit('Use a frozen unpacked plugin directory')
        dest = args.out.resolve() / f'{i:02}-{"base" if i % 2 else "test"}'
        if dest.exists():
            raise SystemExit(f'Refusing to overwrite {dest}')
        ok &= run(cfg, repo.resolve(), dest, args.preset, args.plain)
    return int(not ok)


if __name__ == '__main__':
    sys.exit(main())
