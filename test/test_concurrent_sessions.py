import json
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from agent import general_tools


class ConcurrentSessionConfigTests(unittest.TestCase):
    def setUp(self):
        self.fixture = Path(__file__).resolve().parent / "session_runtime_fixture"
        self.runtime_path = self.fixture / "runtime.json"
        session_dir = self.fixture / "runtime_sessions"
        session_dir.mkdir(exist_ok=True)
        for path in session_dir.glob("session-*.*"):
            path.unlink()
        patcher = patch.object(
            general_tools, "_resolve_runtime_env_path", return_value=str(self.runtime_path)
        )
        patcher.start()
        self.addCleanup(patcher.stop)

    def tearDown(self):
        session_dir = self.fixture / "runtime_sessions"
        for path in session_dir.glob("session-*.*"):
            path.unlink(missing_ok=True)

    def test_sessions_are_isolated_under_concurrent_updates(self):
        general_tools.write_session_config_values("agent-a", {"TODAY_DATE": "2026-11-16"})
        general_tools.write_session_config_values("agent-b", {"TODAY_DATE": "2026-11-17"})

        def update(signature, value):
            general_tools.write_session_config_value(signature, "COUNTER", value)

        with ThreadPoolExecutor(max_workers=8) as executor:
            for index in range(50):
                executor.submit(update, "agent-a", index)
                executor.submit(update, "agent-b", 1000 + index)

        self.assertEqual(
            general_tools.get_session_config_value("agent-a", "TODAY_DATE"),
            "2026-11-16",
        )
        self.assertEqual(
            general_tools.get_session_config_value("agent-b", "TODAY_DATE"),
            "2026-11-17",
        )
        self.assertLess(general_tools.get_session_config_value("agent-a", "COUNTER"), 1000)
        self.assertGreaterEqual(general_tools.get_session_config_value("agent-b", "COUNTER"), 1000)

        session_dir = self.runtime_path.parent / "runtime_sessions"
        payloads = [json.loads(path.read_text(encoding="utf-8")) for path in session_dir.glob("*.json")]
        self.assertEqual({item["SIGNATURE"] for item in payloads}, {"agent-a", "agent-b"})


if __name__ == "__main__":
    unittest.main()
