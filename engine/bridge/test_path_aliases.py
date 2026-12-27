import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import store


class LocalPaths(unittest.TestCase):
    def test_named_paths(self):
        with patch.dict(os.environ, SIDECAR_DATA_DIR="local:/example", SIDECAR_DOMAINS_DIR="domains:/test"):
            self.assertEqual(store.data_root(), store.REPO_ROOT / "local/example")
            self.assertEqual(store.domains_root(), store.REPO_ROOT / "local/domains/test")
            self.assertEqual(store.data_root("/custom"), Path("/custom"))
        for bad in ("missing:/x", "local:/../x", "https://example.com", "local://etc"):
            with patch.dict(os.environ, SIDECAR_DATA_DIR=bad), self.assertRaises(ValueError):
                store.data_root()
