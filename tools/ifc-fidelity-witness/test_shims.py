"""Run with python -B tools/ifc-fidelity-witness/test_shims.py and IfcOpenShell installed."""
import importlib.util
from pathlib import Path
import sys
import unittest


class WitnessShimTest(unittest.TestCase):
    def test_import_preserves_helpers_and_caller_state(self):
        here = Path(__file__).resolve().parent
        for path, helper in (("verify.py", "corpus_case"), ("verify_inline.py", "verify"),
                             ("../ifc-interchange/review_architecture_ifc.py", "main")):
            with self.subTest(path=path):
                spec = importlib.util.spec_from_file_location("witness", here / path)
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
