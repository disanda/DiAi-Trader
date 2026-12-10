"""Load the settings shared by the command-line runners and web editor."""
import json
import os
from contextlib import contextmanager
from pathlib import Path

CONFIG_DIR = Path(__file__).resolve().parent
PREDICTION = CONFIG_DIR / "prediction" / "config.json"
TRADING = CONFIG_DIR / "trading" / "config.json"
PREDICTION_PROMPT = PREDICTION.with_name("prompt.json")
STRATEGY_PROMPT = TRADING.with_name("prompt.json")
JOURNAL_PROMPT = TRADING.with_name("journal.json")
WATCHLISTS = TRADING.parent / "watchlists"

_OLD_PATHS = {
    CONFIG_DIR.parent / "predict_v2" / "config.json": PREDICTION,
    CONFIG_DIR / "astock_config_day.json": TRADING,
}


def config_path(path):
    path = Path(path).resolve()
    return path if path.exists() else _OLD_PATHS.get(path, path)


def _read(path):
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(data, dict):
        raise ValueError(f"{path} must contain a JSON object")
    return data


@contextmanager
def _locked(directory):
    # Both CLI processes and the web editor must see a complete set of files.
    with (directory / ".settings.lock").open("a+b") as handle:
        if os.name == "nt":
            import msvcrt
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
        yield


def load_settings(path):
    path = config_path(path)
    if path not in (PREDICTION, TRADING):
        return _read(path)  # Explicit, standalone CLI configuration.
    with _locked(path.parent):
        settings = _read(path)
        settings["models"] = _read(path.with_name("models.json"))["models"]
        symbols = _read(path.with_name("symbols.json"))
        if path == PREDICTION:
            settings["symbols"] = symbols["symbols"]
        else:
            settings.setdefault("log_config", {}).update(symbols)
        return settings


def save_settings(path, data):
    from predict_v2.tool_layer.result_store import write_json_atomic

    path = config_path(path)
    if path not in (PREDICTION, TRADING):
        write_json_atomic(path, data)
        return
    rules = dict(data)
    models = {"models": rules.pop("models")}
    if path == PREDICTION:
        symbols = {"symbols": rules.pop("symbols")}
    else:
        log = rules["log_config"] = dict(rules.get("log_config", {}))
        if log.pop("BAR_MODE", "daily") != "daily":
            raise ValueError("模拟交易仅支持日线，请检查交易配置。")
        symbols = {"Ashare_symbols": log.pop("Ashare_symbols")} if "Ashare_symbols" in log else {}
    files = {path: rules, path.with_name("models.json"): models, path.with_name("symbols.json"): symbols}
    with _locked(path.parent):
        previous = {file: _read(file) for file in files}
        written = []
        try:
            for file, value in files.items():
                if value != previous[file]:
                    write_json_atomic(file, value)
                    written.append(file)
        except Exception:
            for file in written:
                write_json_atomic(file, previous[file])
            raise
