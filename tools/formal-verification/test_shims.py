"""Run with python -B tools/formal-verification/test_shims.py."""
import importlib.util
from pathlib import Path
import sys
import unittest


class ShimTest(unittest.TestCase):
    def test_import_keeps_helpers_and_caller_state(self):
        here = Path(__file__).resolve().parent
        for path, helper in (("ifc/check-ids.py", "parse_profile"), ("shacl/check-graph.py", "check_graph")):
            with self.subTest(path=path):
                spec = importlib.util.spec_from_file_location("pilot", here / path)
                module = importlib.util.module_from_spec(spec)
                argv, search = sys.argv[:], sys.path[:]
                try:
                    spec.loader.exec_module(module)
                    self.assertTrue(callable(getattr(module, helper, None)))
                    self.assertEqual(sys.argv, argv)
                    self.assertEqual(sys.path, search)
                finally:
                    sys.argv[:], sys.path[:] = argv, search


if __name__ == "__main__":
    unittest.main()
