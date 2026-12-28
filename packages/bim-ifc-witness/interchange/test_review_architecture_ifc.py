"""Run alongside the optional IfcOpenShell verifier with python -m unittest discover."""
from contextlib import redirect_stdout
from hashlib import sha256
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

import review_architecture_ifc as checker


class SnapshotTest(TestCase):
    def test_replacement_during_readback_does_not_change_either_digest(self):
        with TemporaryDirectory() as directory:
            first = Path(directory) / "first.ifc"
            second = Path(directory) / "second.ifc"
            first.write_bytes(b"primary bytes")
            second.write_bytes(b"paired bytes")
            read = []

            def open_file(name):
                data = Path(name).read_bytes()
                read.append(data)
                if len(read) == 1:
                    first.write_bytes(b"new primary")
                    second.write_bytes(b"new pair")
                return data

            output = StringIO()
            argv = ["review", str(first), "--schema", "IFC4", "--compare", str(second)]
            with patch("sys.argv", argv), patch.object(checker.ifcopenshell, "open", open_file), \
                    patch.object(checker, "verify", return_value={"products": {}}), redirect_stdout(output):
                checker.main()
            result = json.loads(output.getvalue())
            self.assertEqual(read, [b"primary bytes", b"paired bytes"])
            self.assertEqual(result["sha256"], sha256(b"primary bytes").hexdigest())
            self.assertEqual(result["paired"]["sha256"], sha256(b"paired bytes").hexdigest())
