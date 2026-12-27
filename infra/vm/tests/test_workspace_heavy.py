import json
from pathlib import Path
import runpy
import subprocess
import unittest

BIN = Path(__file__).parents[1] / "bin"


class AgentLimitsTest(unittest.TestCase):
    def test_commands(self):
        for command, expected in [
            ("npm run build", 2), ("npx playwright test", 2),
            ("cd repo && go test ./...", 2), ("node node_modules/vite/bin/vite.js", 2),
            ("workspace-trigger-make frontend playwright --ref feat/widget --wait", 0),
            ("workspace-trigger-make frontend playwright && npx tsc", 2),
            ("workspace-trigger-make core test-s3gw --wait", 0), ("git status", 0),
            ("npm info example", 0),
        ]:
            with self.subTest(command=command):
                result = subprocess.run([BIN / "workspace-heavy-guard"], text=True,
                                        input=json.dumps({"tool_input": {"command": command}}),
                                        capture_output=True)
                self.assertEqual(result.returncode, expected, result.stderr)

    def test_nested_processes(self):
        blocked = runpy.run_path(str(BIN / "workspace-heavy-watch"))["blocked"]
        self.assertTrue(blocked("headless_shell", ["headless_shell"]))
        self.assertTrue(blocked("node", ["node", "/repo/node_modules/.bin/tsc"]))
        self.assertTrue(blocked("go", ["go", "build"]))
        self.assertFalse(blocked("go", ["go", "version"]))
        self.assertFalse(blocked("node", ["node", "server/index.js"]))
