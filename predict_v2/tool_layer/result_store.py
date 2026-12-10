"""Atomic local JSON prediction storage and shared verification helpers."""

from __future__ import annotations

import json
import os
import re
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

from predict_v2.feature_layer.validation import date_key
from predict_v2.tool_layer.result_tool import OHLC

if os.name == "nt":
    import msvcrt
else:
    import fcntl

DEFAULT_DATA_PATHS = {"stock": "data/Astocks/stocks", "index": "data/Astocks/indices", "etf": "data/ETFs/stocks"}


def model_id(name: str) -> str:
    safe = re.sub(r"[^\w.-]+", "_", name, flags=re.UNICODE).strip("._") or "predict_v2"
    if re.fullmatch(r"CON|PRN|AUX|NUL|(?:COM|LPT)[1-9]", safe.split(".", 1)[0], re.IGNORECASE):
        return f"model-{safe}"
    return safe


def read_result(path: Path) -> dict[str, Any]:
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    if (not isinstance(data, dict) or not isinstance(data.get("predictions"), list)
            or any(not isinstance(row, dict) for row in data["predictions"])):
        raise ValueError("invalid_prediction_file")
    return data


# 先写同目录临时文件，再替换正式文件，避免其他读取方看到写到一半的 JSON。
def write_json_atomic(path: Path, payload: dict[str, Any]) -> None:
    raw = (json.dumps(payload, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode("utf-8")
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(prefix=".pending-", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(descriptor, "wb") as handle:
            handle.write(raw)
            handle.flush()
            os.fsync(handle.fileno())
        for attempt in range(4):
            try:
                os.replace(temporary, path)
                break
            except PermissionError:
                if os.name != "nt" or attempt == 3:
                    raise
                time.sleep(0.025 * (attempt + 1))
    finally:
        Path(temporary).unlink(missing_ok=True)


def item_asset_type(item: dict, batch: dict) -> str:
    return item.get("asset_type") or batch.get("asset_type") or "index"


# 实际行情可用后写入核验信息；实际方向允许平盘。
def with_actual(item: dict, actual: dict | None) -> dict:
    prediction = item.get("prediction")
    if not isinstance(prediction, dict) or item.get("error"):
        return item
    actual = actual if actual is not None else item.get("actual")
    verification = None
    if isinstance(actual, dict) and actual.get("direction"):
        verification = {"direction_correct": prediction.get("direction") == actual.get("direction"),
                        "candle_correct": prediction.get("candle_class") == actual.get("candle_class")}
    return {**item, "actual": actual, "verification": verification}


# 从已核验结果抽取复盘所需的摘要，以供下一次预测作为证据。
def review_context(day: str, item: dict) -> dict:
    prediction = item["prediction"]
    return {"prediction_date": day, "prediction": prediction.get("direction"),
            "predicted_ohlc": {field: prediction.get(field, prediction.get(f"predicted_{field}"))
                               for field in OHLC},
            "actual": item["actual"], "verification": item["verification"]}


class ResultStore:
    def __init__(self, directory: Path):
        self.directory = directory

    @contextmanager
    def lock_model(self, name: str) -> Iterator[Path]:
        directory = self.directory / model_id(name)
        directory.mkdir(parents=True, exist_ok=True)
        with (directory / ".lock").open("a+b") as lock:
            try:
                if os.name == "nt":
                    lock.seek(0)
                    msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError as exc:
                raise RuntimeError("model_result_store_already_in_use") from exc
            yield directory

    # 按近期优先查找同模型、同标的和同资产类型的历史预测候选。
    def previous(self, directory: Path, model: str, symbol: str, asset_type: str,
                 last_known_day: str) -> Iterator[tuple[Path, dict, int]]:
        for path in sorted(directory.glob("*.json"), reverse=True):
            try:
                if date_key(path.stem) != path.stem or path.stem > last_known_day:
                    continue
                batch = read_result(path)
            except (OSError, ValueError):
                continue
            if batch.get("agent_name", model) != model:
                continue
            for index, item in enumerate(batch["predictions"]):
                if (item.get("ts_code") == symbol and item_asset_type(item, batch) == asset_type
                        and isinstance(item.get("prediction"), dict) and not item.get("error")):
                    yield path, batch, index
                    break
