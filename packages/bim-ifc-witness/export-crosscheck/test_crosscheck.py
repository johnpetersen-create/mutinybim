"""Tests for crosscheck.py: python -m unittest discover -s packages/bim-ifc-witness/export-crosscheck

The pure parts and the skip path need nothing but Python. The tiny-fixture tests run only where
IfcOpenShell is installed, and say they were skipped otherwise.
"""
from contextlib import redirect_stdout
from copy import deepcopy
from hashlib import sha384
from io import StringIO
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase, skipUnless
from unittest.mock import patch

import crosscheck as checker

IFCOPENSHELL = checker.load_ifcopenshell()


def write_capture(directory, data, metadata, **overrides):
    directory = Path(directory)
    (directory / "showcase.ifc").write_bytes(data)
    capture = {"file": "showcase.ifc", "size_bytes": len(data), "sha384": sha384(data).hexdigest(), "metadata": metadata}
    capture.update(overrides)
    (directory / checker.CAPTURE_FILE).write_text(json.dumps(capture), encoding="utf-8")


def run(argv, loader=checker.load_ifcopenshell):
    output = StringIO()
    with redirect_stdout(output):
        code = checker.main(argv, loader=loader)
    return code, output.getvalue()


class GlobalIdTest(TestCase):
    def test_accepts_only_22_ifc_base64_characters_starting_0_to_3(self):
        self.assertTrue(checker.valid_global_id("3vB2YO$MX4xv5uCqZZG05x"))
        self.assertTrue(checker.valid_global_id("0" * 22))
        self.assertFalse(checker.valid_global_id("4vB2YO$MX4xv5uCqZZG05x"), "first character carries 2 bits")
        self.assertFalse(checker.valid_global_id("3vB2YO$MX4xv5uCqZZG05"), "21 characters")
        self.assertFalse(checker.valid_global_id("3vB2YO-MX4xv5uCqZZG05x"), "'-' is not in the alphabet")
        self.assertFalse(checker.valid_global_id(None))

    def test_reports_each_invalid_and_duplicated_id(self):
        found = checker.global_id_findings(["0" * 22, "0" * 22, "bad", "1" * 22])
        self.assertFalse(found["ok"])
        self.assertEqual((found["total"], found["invalid_count"], found["duplicate_count"]), (4, 1, 1))
        self.assertEqual(found["duplicates"], ["0" * 22])
        self.assertTrue(checker.global_id_findings(["0" * 22, "1" * 22])["ok"])


class CompareTest(TestCase):
    def test_counts_compare_only_what_the_file_can_be_counted_for(self):
        result = checker.compare_counts({"storeys": 4, "spaces": 30, "future": 1}, {"storeys": 4, "spaces": 29, "zones": 2})
        self.assertFalse(result["ok"])
        self.assertEqual(result["matched"], {"storeys": 4})
        self.assertEqual(result["mismatched"], [{"key": "spaces", "export": 30, "file": 29}])
        self.assertEqual(result["unchecked"], ["future"])

    def test_by_entity_compares_the_exports_keys_and_reads_a_missing_entity_as_zero(self):
        result = checker.compare_by_entity({"IfcWall": 12, "IfcDoor": 3}, {"IfcWall": 12, "IfcSlab": 9})
        self.assertEqual(result["mismatched"], [{"entity": "IfcDoor", "export": 3, "file": 0}])
        self.assertTrue(checker.compare_by_entity({"IfcWall": 12}, {"IfcWall": 12, "IfcSlab": 9})["ok"])

    def test_coverage_names_the_class_and_the_field_that_differ(self):
        expected = {"IfcWall": {"elements": 12, "withPropertySet": 12, "withQuantitySet": 12}}
        observed = {"IfcWall": {"elements": 12, "withPropertySet": 12, "withQuantitySet": 0}}
        result = checker.compare_coverage(expected, observed)
        self.assertEqual(result["mismatched"], [{"entity": "IfcWall", "field": "withQuantitySet", "export": 12, "file": 0}])
        self.assertTrue(checker.compare_coverage(expected, expected)["ok"])


class CaptureTest(TestCase):
    def test_reads_a_capture_whose_bytes_match_its_digest(self):
        with TemporaryDirectory() as directory:
            write_capture(directory, b"ISO-10303-21;", {"counts": {"storeys": 1}})
            path, capture = checker.read_capture(directory)
            self.assertEqual(path.name, "showcase.ifc")
            self.assertEqual(capture["metadata"]["counts"], {"storeys": 1})

    def test_refuses_a_file_that_is_not_the_one_captured(self):
        with TemporaryDirectory() as directory:
            write_capture(directory, b"ISO-10303-21;", {"counts": {}})
            (Path(directory) / "showcase.ifc").write_bytes(b"ISO-10303-21;changed")
            with self.assertRaisesRegex(checker.CaptureError, "sha384"):
                checker.read_capture(directory)

    def test_refuses_damaged_answers_instead_of_reading_them_as_empty(self):
        cases = [
            ({"counts": {"storeys": "4"}}, {}, "metadata.counts"),
            ({"counts": {"storeys": True}}, {}, "metadata.counts"),
            ({}, {}, "metadata.counts"),
            ({"counts": {}, "coverage": {"IfcWall": {"elements": -1}}}, {}, "coverage"),
            ({"counts": {}}, {"file": "../elsewhere.ifc"}, "same directory"),
            ({"counts": {}}, {"sha384": "abc"}, "sha384"),
        ]
        for metadata, overrides, message in cases:
            with self.subTest(message=message), TemporaryDirectory() as directory:
                write_capture(directory, b"x", metadata, **overrides)
                with self.assertRaisesRegex(checker.CaptureError, message):
                    checker.read_capture(directory)
        with TemporaryDirectory() as directory:
            (Path(directory) / checker.CAPTURE_FILE).write_text("{not json", encoding="utf-8")
            with self.assertRaises(checker.CaptureError):
                checker.read_capture(directory)


class SkipTest(TestCase):
    def test_without_ifcopenshell_it_says_skipped_and_passes(self):
        with TemporaryDirectory() as directory:
            report = Path(directory) / "report.json"
            code, output = run([directory, "--report", str(report)], loader=lambda: None)
            self.assertEqual(code, 0)
            self.assertIn("skipped", output)
            self.assertEqual(json.loads(report.read_text(encoding="utf-8"))["status"], "skipped")

    def test_with_require_a_missing_ifcopenshell_fails(self):
        with TemporaryDirectory() as directory:
            code, output = run([directory, "--require"], loader=lambda: None)
            self.assertEqual(code, 2)
            self.assertIn("not installed", output)

    def test_an_unreadable_capture_fails_before_any_reading(self):
        with TemporaryDirectory() as directory:
            code, _ = run([directory], loader=lambda: object())
            self.assertEqual(code, 2)


def tiny_model(ifcopenshell):
    """One project > site > building > storey, a wall with a property set and a quantity set, and a pipe with a port."""
    guid = ifcopenshell.guid.new
    model = ifcopenshell.file(schema="IFC4X3_ADD2")
    project = model.create_entity("IfcProject", GlobalId=guid(), Name="Tiny")
    site = model.create_entity("IfcSite", GlobalId=guid(), Name="Site")
    building = model.create_entity("IfcBuilding", GlobalId=guid(), Name="Building")
    storey = model.create_entity("IfcBuildingStorey", GlobalId=guid(), Name="Level 1")
    for parent, child in ((project, site), (site, building), (building, storey)):
        model.create_entity("IfcRelAggregates", GlobalId=guid(), RelatingObject=parent, RelatedObjects=[child])
    wall = model.create_entity("IfcWall", GlobalId=guid(), Name="W1")
    pipe = model.create_entity("IfcPipeSegment", GlobalId=guid(), Name="P1")
    port = model.create_entity("IfcDistributionPort", GlobalId=guid(), Name="P1 end")
    model.create_entity("IfcRelNests", GlobalId=guid(), RelatingObject=pipe, RelatedObjects=[port])
    model.create_entity("IfcRelContainedInSpatialStructure", GlobalId=guid(), RelatingStructure=storey, RelatedElements=[wall, pipe])
    text = model.create_entity("IfcLabel", "EXISTING")
    pset = model.create_entity("IfcPropertySet", GlobalId=guid(), Name="MutinyBIM_Organization",
                               HasProperties=[model.create_entity("IfcPropertySingleValue", Name="Status", NominalValue=text)])
    qset = model.create_entity("IfcElementQuantity", GlobalId=guid(), Name="Qto_WallBaseQuantities",
                               Quantities=[model.create_entity("IfcQuantityLength", Name="Length", LengthValue=4.0)])
    for definition in (pset, qset):
        model.create_entity("IfcRelDefinesByProperties", GlobalId=guid(), RelatedObjects=[wall], RelatingPropertyDefinition=definition)
    return model


TINY_EXPORT = {
    "counts": {"storeys": 1, "spaces": 0, "zones": 0, "systems": 0, "circuits": 0, "elements": 2, "openings": 0,
               "planned": 0, "ports": 1, "types": 0, "assemblies": 0, "propertySets": 1, "quantitySets": 1,
               "classificationSystems": 0, "classificationReferences": 0, "classifiedObjects": 0},
    "by_entity": {"IfcWall": 1, "IfcPipeSegment": 1, "IfcRelAggregates": 0},
    "coverage": {"IfcWall": {"elements": 1, "withPropertySet": 1, "withQuantitySet": 1},
                 "IfcPipeSegment": {"elements": 1, "withPropertySet": 0, "withQuantitySet": 0}},
    "warnings": [],
}


class EvidenceTest(TestCase):
    def test_duplicate_missing_ids_do_not_hide_real_duplicates(self):
        value = "0" * 22
        result = checker.global_id_findings([None, value, value, None])
        self.assertFalse(result["ok"])
        self.assertEqual((result["invalid_count"], result["duplicate_count"]), (2, 2))
        self.assertCountEqual(result["duplicates"], [None, value])

    def test_missing_known_count_is_not_a_zero(self):
        expected = dict(TINY_EXPORT["counts"])
        del expected["openings"]
        result = checker.compare_counts(expected, TINY_EXPORT["counts"])
        self.assertFalse(result["ok"])
        self.assertEqual(result["missing"], ["openings"])

    def test_missing_zero_coverage_is_not_evidence(self):
        expected = deepcopy(TINY_EXPORT["coverage"])
        del expected["IfcPipeSegment"]["withQuantitySet"]
        result = checker.compare_coverage(expected, TINY_EXPORT["coverage"])
        self.assertFalse(result["ok"])
        self.assertEqual(result["mismatched"], [
            {"entity": "IfcPipeSegment", "field": "withQuantitySet", "export": None, "file": 0}
        ])

    def test_required_sections_survive_to_the_overall_verdict(self):
        observed = tuple(TINY_EXPORT[k] for k in ("counts", "coverage", "by_entity"))
        model = SimpleNamespace(schema="IFC4X3_ADD2", by_type=lambda *a, **kw: [])
        reader = SimpleNamespace(open=lambda _: model)
        capture = {"file": "showcase.ifc", "size_bytes": 1, "sha384": "1" * 96}

        def check(metadata):
            return checker.crosscheck(reader, capture["file"], dict(capture, metadata=metadata), geometry=False)

        with patch.object(checker, "observe", return_value=observed), \
                patch.object(checker, "check_spatial", return_value={"ok": True}), \
                patch.object(checker, "check_schema", return_value={"ok": True}):
            self.assertEqual(check(TINY_EXPORT)["status"], "pass")
            for name, key in (("coverage", "set_coverage"), ("by_entity", "by_entity")):
                result = check({k: v for k, v in TINY_EXPORT.items() if k != name})
                self.assertEqual(result["status"], "fail", name)
                self.assertFalse(result["checks"][key]["ok"])
            self.assertEqual(check(dict(TINY_EXPORT, by_entity={}))["status"], "fail")

    def test_room_body_must_build_and_bodyless_elements_remain_visible(self):
        rep = SimpleNamespace(RepresentationIdentifier="Body")
        room = SimpleNamespace(Representation=SimpleNamespace(Representations=[rep]), id=lambda: 7,
                               is_a=lambda: "IfcSpace", GlobalId="1" * 22)
        wall = SimpleNamespace(is_a=lambda: "IfcWall")
        rows = {"IfcProduct": [room, wall], "IfcElement": [wall]}
        model = SimpleNamespace(by_type=lambda name, **kw: rows[name])
        shape = SimpleNamespace(id=7, guid=room.GlobalId, type="IfcSpace", geometry=SimpleNamespace(verts=[1, 2, 3]))
        it = SimpleNamespace(initialize=lambda: False, get=lambda: shape, next=lambda: False)
        geom = SimpleNamespace(settings=lambda: None, iterator=lambda *a, **kw: it)
        with patch.dict(sys.modules, {"ifcopenshell": SimpleNamespace(geom=geom), "ifcopenshell.geom": geom}):
            result = checker.check_geometry(model, [])
            self.assertFalse(result["ok"])
            self.assertEqual(result["failed"], ["IfcSpace " + room.GlobalId])
            self.assertEqual(result["no_body_by_class"], {"IfcWall": 1})
            it.initialize = lambda: True
            self.assertTrue(checker.check_geometry(model, [])["ok"])
            shape.geometry.verts[2] = float("nan")
            self.assertFalse(checker.check_geometry(model, [])["ok"])


@skipUnless(IFCOPENSHELL, "IfcOpenShell is not installed")
class TinyFixtureTest(TestCase):
    def capture(self, directory, metadata):
        path = Path(directory) / "tiny.ifc"
        tiny_model(IFCOPENSHELL).write(str(path))
        write_capture(directory, path.read_bytes(), metadata)

    def test_a_file_that_holds_what_its_export_says_passes(self):
        with TemporaryDirectory() as directory:
            self.capture(directory, TINY_EXPORT)
            report = Path(directory) / "report.json"
            code, output = run([directory, "--report", str(report)])
            result = json.loads(report.read_text(encoding="utf-8"))
            self.assertEqual(code, 0, output)
            self.assertEqual(result["status"], "pass")
            self.assertEqual(result["checks"]["spatial"]["contained_in"], {"IfcBuildingStorey": 2})
            self.assertEqual(result["checks"]["geometry"]["no_body_by_class"], {"IfcPipeSegment": 1, "IfcWall": 1})

    def test_each_disagreement_is_named(self):
        metadata = json.loads(json.dumps(TINY_EXPORT))
        metadata["counts"]["elements"] = 3
        metadata["by_entity"]["IfcWall"] = 2
        metadata["coverage"]["IfcPipeSegment"]["withQuantitySet"] = 1
        with TemporaryDirectory() as directory:
            self.capture(directory, metadata)
            report = Path(directory) / "report.json"
            code, output = run([directory, "--report", str(report), "--skip-geometry"])
            checks = json.loads(report.read_text(encoding="utf-8"))["checks"]
            self.assertEqual(code, 1)
            self.assertIn("counts: FAILED", output)
            self.assertEqual(checks["counts"]["mismatched"], [{"key": "elements", "export": 3, "file": 2}])
            self.assertEqual(checks["by_entity"]["mismatched"], [{"entity": "IfcWall", "export": 2, "file": 1}])
            self.assertEqual(checks["set_coverage"]["mismatched"][0]["entity"], "IfcPipeSegment")

    def test_an_element_attached_to_nothing_fails_the_spatial_check(self):
        model = tiny_model(IFCOPENSHELL)
        model.create_entity("IfcSlab", GlobalId=IFCOPENSHELL.guid.new(), Name="Loose")
        spatial = checker.check_spatial(model)
        self.assertFalse(spatial["ok"])
        self.assertEqual(spatial["unattached_count"], 1)
