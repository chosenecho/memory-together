import os
import tomllib
from pathlib import Path

KIT = Path(__file__).resolve().parent
ROOT = KIT.parent
MEMORY_FIXTURES = ROOT / "tests" / "fixtures" / "memory"


def load():
    cfg = tomllib.loads((KIT / "env.toml").read_text(encoding="utf8"))
    for section, values in cfg.items():
        for key, value in values.items():
            if isinstance(value, (dict, list)):
                continue
            override = os.environ.get(f"TT_{section}_{key}".upper().replace("-", "_"))
            if override is not None:
                values[key] = type(value)(override) if not isinstance(value, bool) else override == "1"
    if not cfg["runtime"]["cache"]:
        base = os.environ.get("LOCALAPPDATA") or Path.home() / ".cache"
        cfg["runtime"]["cache"] = str(Path(base) / "memory-together-testkit")
    return cfg


def plugin_repo(_cfg, plugin):
    if plugin != "memory-together":
        raise SystemExit(f"unknown plugin {plugin}; this repository only tests Memory Together")
    return ROOT
