"""Read a whole-model IFC export back with IfcOpenShell and compare it with what the export says it wrote.

Optional: IfcOpenShell is not a MutinyBIM dependency, and this check is never part of the default test run.
Without IfcOpenShell it says it was skipped and exits 0, unless --require is given. The CI job passes
--require, so a broken install fails the job instead of passing quietly.

    python crosscheck.py <capture dir> [--report report.json] [--summary summary.txt] [--skip-geometry] [--require]

The capture dir is what capture.ts writes: showcase.ifc and showcase.export.json. Exit codes: 0 every check
passed (or skipped), 1 a check failed, 2 the capture is unreadable or IfcOpenShell is required and missing.
"""
from argparse import ArgumentParser
from hashlib import sha384
from pathlib import Path
import json
import math
import multiprocessing
import sys

CAPTURE_FILE = "showcase.export.json"
GLOBAL_ID_CHARS = frozenset("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$")
# How many examples a list in the report keeps; its count is always whole.
SHOWN = 20


class CaptureError(ValueError):
    """The capture directory does not hold a file and an export answer this checker can read."""


# ---------------------------------------------------------------- pure parts (no IfcOpenShell)

def valid_global_id(value):
    """A GlobalId is 22 characters of IFC base64; the first carries only 2 of the 128 bits, so it is 0-3."""
    return isinstance(value, str) and len(value) == 22 and value[0] in "0123" and all(c in GLOBAL_ID_CHARS for c in value)


def global_id_findings(ids):
    seen, duplicates, invalid = set(), [], []
    for value in ids:
        if not valid_global_id(value):
            invalid.append(value)
        if value in seen:
            duplicates.append(value)
        seen.add(value)
    return {
        "ok": not invalid and not duplicates,
        "total": len(ids),
        "invalid_count": len(invalid), "invalid": invalid[:SHOWN],
        "duplicate_count": len(duplicates), "duplicates": sorted(set(duplicates), key=lambda v: (v is not None, str(v)))[:SHOWN],
    }


def _is_count(value):
    return isinstance(value, int) and not isinstance(value, bool) and value >= 0


def _counts(value, where):
    if not isinstance(value, dict) or not all(isinstance(k, str) and _is_count(v) for k, v in value.items()):
        raise CaptureError(f"{where} is not a map of names to whole numbers")
    return value


def read_capture(directory):
    """The IFC path and the export answer, checked once here: the rest of the checker trusts them."""
    directory = Path(directory)
    source = directory / CAPTURE_FILE
    try:
        capture = json.loads(source.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise CaptureError(f"{source}: {error}") from error
    if not isinstance(capture, dict):
        raise CaptureError(f"{source} is not a JSON object")
    name, size, digest, metadata = (capture.get(k) for k in ("file", "size_bytes", "sha384", "metadata"))
    if not isinstance(name, str) or Path(name).name != name or not name:
        raise CaptureError(f"{source}: file must name a file in the same directory")
    if not _is_count(size) or not isinstance(digest, str) or len(digest) != 96:
        raise CaptureError(f"{source}: size_bytes and a 96-character sha384 are required")
    if not isinstance(metadata, dict):
        raise CaptureError(f"{source}: metadata is missing")
    _counts(metadata.get("counts"), f"{source}: metadata.counts")
    if "by_entity" in metadata:
        _counts(metadata["by_entity"], f"{source}: metadata.by_entity")
    coverage = metadata.get("coverage", {})
    if not isinstance(coverage, dict) or not all(isinstance(row, dict) for row in coverage.values()):
        raise CaptureError(f"{source}: metadata.coverage is not a map of classes")
    for entity, row in coverage.items():
        _counts(row, f"{source}: metadata.coverage.{entity}")
    warnings = metadata.get("warnings", [])
    if not isinstance(warnings, list) or not all(isinstance(w, str) for w in warnings):
        raise CaptureError(f"{source}: metadata.warnings is not a list of strings")
    ifc = directory / name
    try:
        data = ifc.read_bytes()
    except OSError as error:
        raise CaptureError(f"{ifc}: {error}") from error
    if len(data) != size or sha384(data).hexdigest() != digest:
        raise CaptureError(f"{ifc} is not the file the capture describes (size or sha384 differs)")
    return ifc, capture


def compare_counts(expected, observed):
    """Every key the file can be counted for, matched or not; keys the checker has no rule for are listed apart."""
    matched, mismatched = {}, []
    for key in sorted(observed):
        if key not in expected:
            continue
        if expected[key] == observed[key]:
            matched[key] = observed[key]
        else:
            mismatched.append({"key": key, "export": expected[key], "file": observed[key]})
    missing = sorted(set(observed) - set(expected))
    return {
        "ok": not mismatched and not missing,
        "missing": missing,
        "matched": matched,
        "mismatched": mismatched,
        "unchecked": sorted(set(expected) - set(observed)),
    }


def compare_by_entity(expected, observed):
    """by_entity lists only what the export chose to count, so only its keys are compared."""
    mismatched = [{"entity": k, "export": v, "file": observed.get(k, 0)} for k, v in sorted(expected.items()) if observed.get(k, 0) != v]
    missing = ["by_entity"] if observed and not expected else []
    return {"ok": not mismatched and not missing, "missing": missing, "entities": len(expected), "mismatched": mismatched}


def compare_coverage(expected, observed):
    mismatched = []
    for entity in sorted(set(expected) | set(observed)):
        want, have = expected.get(entity, {}), observed.get(entity, {})
        for field in ("elements", "withPropertySet", "withQuantitySet"):
            if want.get(field) != have.get(field):
                mismatched.append({"entity": entity, "field": field, "export": want.get(field), "file": have.get(field)})
    return {"ok": not mismatched, "classes": len(observed), "mismatched": mismatched}


def summarize(report):
    """A few plain lines for the job summary; the JSON report has the detail."""
    lines = [f"IFC export cross-check: {report['status']}"]
    if "reason" in report:
        return "\n".join(lines + [report["reason"]]) + "\n"
    lines.append(f"IfcOpenShell {report['ifcopenshell']}, {report['schema']}, {report['size_bytes']} bytes, sha384 {report['sha384'][:16]}...")
    for name, check in report["checks"].items():
        if check.get("skipped"):
            lines.append(f"- {name}: skipped ({check['skipped']})")
            continue
        detail = ""
        if check.get("missing"):
            detail = ": missing from the export: " + ", ".join(check["missing"])
        elif check.get("mismatched"):
            first = check["mismatched"][0]
            label = first.get("key") or first.get("entity")
            extra = f" {first['field']}" if "field" in first else ""
            detail = f": {len(check['mismatched'])} differ, e.g. {label}{extra} export {first['export']}, file {first['file']}"
        elif name == "global_ids":
            detail = f": {check['total']} ids, {check['invalid_count']} invalid, {check['duplicate_count']} duplicated"
        elif name == "spatial" and check.get("unattached_count"):
            detail = f": {check['unattached_count']} elements attached to nothing"
        elif name == "geometry":
            detail = f": {check['built']} of {check['bodies']} bodies built, {check['failed_count']} failed, {check['no_body_count']} elements with no body"
        elif name == "schema":
            detail = f": {check['issue_count']} issues"
        lines.append(f"- {name}: {'ok' if check['ok'] else 'FAILED'}{detail}")
    return "\n".join(lines) + "\n"


def status_of(checks):
    return "pass" if all(check["ok"] for check in checks.values()) else "fail"


# ---------------------------------------------------------------- IfcOpenShell parts

def load_ifcopenshell():
    try:
        import ifcopenshell  # noqa: PLC0415 (optional, read only when present)
    except ImportError:
        return None
    return ifcopenshell


def _all(model, entity, subtypes=True):
    try:
        return model.by_type(entity, include_subtypes=subtypes)
    except RuntimeError:  # not in this schema
        return []


def _set_owners(model):
    """Which products carry a property set and which a quantity set of their own (not their type's)."""
    psets, qsets = set(), set()
    for rel in _all(model, "IfcRelDefinesByProperties"):
        definition = rel.RelatingPropertyDefinition
        target = psets if definition.is_a("IfcPropertySet") else qsets if definition.is_a("IfcElementQuantity") else None
        if target is not None:
            target.update(row.id() for row in rel.RelatedObjects)
    return psets, qsets


def _planned(model):
    planned = 0
    for rel in _all(model, "IfcRelDefinesByProperties"):
        definition = rel.RelatingPropertyDefinition
        if not definition.is_a("IfcPropertySet") or definition.Name != "MutinyBIM_Placement":
            continue
        for prop in definition.HasProperties or []:
            if prop.Name == "State" and prop.is_a("IfcPropertySingleValue") and prop.NominalValue and prop.NominalValue.wrappedValue == "PLANNED":
                planned += len(rel.RelatedObjects)
    return planned


def _with_pset(model, name):
    """Ids of the objects that carry a property set of this name of their own."""
    owners = set()
    for rel in _all(model, "IfcRelDefinesByProperties"):
        definition = rel.RelatingPropertyDefinition
        if definition.is_a("IfcPropertySet") and definition.Name == name:
            owners.update(row.id() for row in rel.RelatedObjects)
    return owners


def observe(model):
    """Count what the file holds by the rules `IfcExportCounts` states, and each class's set coverage.

    The export counts as elements every product it writes for a model record: IfcElement and the alignments
    (IfcLinearPositioningElement), less feature elements and the typical-layout assemblies, which it counts apart
    and marks with a MutinyBIM_Typical set.
    """
    features = {row.id() for row in _all(model, "IfcFeatureElement")}
    typical = {row.id() for row in _all(model, "IfcElementAssembly")} & _with_pset(model, "MutinyBIM_Typical")
    elements = [row for row in _all(model, "IfcElement") + _all(model, "IfcLinearPositioningElement") if row.id() not in features]
    systems = [row for row in _all(model, "IfcSystem") if not row.is_a("IfcZone") and not row.is_a("IfcDistributionCircuit")]
    classified = set()
    for rel in _all(model, "IfcRelAssociatesClassification"):
        classified.update(row.id() for row in rel.RelatedObjects)
    counts = {
        "storeys": len(_all(model, "IfcBuildingStorey")),
        "spaces": len(_all(model, "IfcSpace")),
        "zones": len(_all(model, "IfcZone")) + len(_all(model, "IfcSpatialZone")),
        "systems": len(systems),
        "circuits": len(_all(model, "IfcDistributionCircuit")),
        "elements": sum(1 for row in elements if row.id() not in typical),
        "openings": len(_all(model, "IfcOpeningElement")),
        "planned": _planned(model),
        "ports": len(_all(model, "IfcDistributionPort")),
        "types": len(_all(model, "IfcTypeObject")),
        "assemblies": len(typical),
        "propertySets": len(_all(model, "IfcPropertySet")),
        "quantitySets": len(_all(model, "IfcElementQuantity")),
        "classificationSystems": len(_all(model, "IfcClassification")),
        "classificationReferences": len(_all(model, "IfcClassificationReference")),
        "classifiedObjects": len(classified),
    }
    psets, qsets = _set_owners(model)
    coverage = {}
    for row in elements:
        entry = coverage.setdefault(row.is_a(), {"elements": 0, "withPropertySet": 0, "withQuantitySet": 0})
        entry["elements"] += 1
        entry["withPropertySet"] += row.id() in psets
        entry["withQuantitySet"] += row.id() in qsets
    by_entity = {}
    for row in model:
        by_entity[row.is_a()] = by_entity.get(row.is_a(), 0) + 1
    # by_entity counts the aggregations the model's records ask for (a roof and its slabs, a stair and its flights),
    # not the project > site > building > storey tree or an alignment's layout, which the writer adds itself.
    by_entity["IfcRelAggregates"] = sum(1 for rel in _all(model, "IfcRelAggregates") if rel.RelatingObject.is_a("IfcElement"))
    return counts, dict(sorted(coverage.items())), by_entity


def _parent(row):
    for rel in getattr(row, "Decomposes", None) or []:
        return rel.RelatingObject
    return None


def check_spatial(model):
    projects, sites, buildings, storeys = (_all(model, k) for k in ("IfcProject", "IfcSite", "IfcBuilding", "IfcBuildingStorey"))
    breaks = []
    if len(projects) != 1:
        breaks.append(f"{len(projects)} IfcProject, expected one")
    for row, parent in [(s, "IfcProject") for s in sites] + [(b, "IfcSite") for b in buildings] + [(s, "IfcBuilding") for s in storeys]:
        up = _parent(row)
        if up is None or not up.is_a(parent):
            breaks.append(f"{row.is_a()} {row.GlobalId} is not aggregated into an {parent}")
    if not sites or not buildings or not storeys:
        breaks.append(f"{len(sites)} sites, {len(buildings)} buildings, {len(storeys)} storeys: the chain is incomplete")
    contained_in, unattached = {}, []
    for row in _all(model, "IfcElement"):
        holders = [rel.RelatingStructure for rel in getattr(row, "ContainedInStructure", None) or []]
        if holders:
            key = holders[0].is_a()
            contained_in[key] = contained_in.get(key, 0) + 1
            continue
        links = ("Decomposes", "Nests", "VoidsElements", "ProjectsElements", "CoversElements")
        if any(getattr(row, name, None) for name in links):
            contained_in["(part of another element)"] = contained_in.get("(part of another element)", 0) + 1
            continue
        unattached.append(f"{row.is_a()} {row.GlobalId}")
    return {
        "ok": not breaks and not unattached,
        "projects": len(projects), "sites": len(sites), "buildings": len(buildings), "storeys": len(storeys),
        "breaks": breaks[:SHOWN],
        "contained_in": dict(sorted(contained_in.items())),
        "unattached_count": len(unattached), "unattached": unattached[:SHOWN],
    }


def _has_body(row):
    shape = getattr(row, "Representation", None)
    return bool(shape) and any(rep.RepresentationIdentifier == "Body" for rep in shape.Representations or [])


def check_geometry(model, warnings):
    import ifcopenshell.geom as geom  # noqa: PLC0415 (optional)

    elements = _all(model, "IfcElement")
    # IfcSpace can have a Body but is not an IfcElement. The separate no-body inventory is for elements.
    with_body = [row for row in _all(model, "IfcProduct") if _has_body(row)]
    no_body = {}
    for row in elements:
        if not _has_body(row):
            no_body[row.is_a()] = no_body.get(row.is_a(), 0) + 1
    built, bad = set(), []
    if with_body:
        settings = geom.settings()
        iterator = geom.iterator(settings, model, max(1, multiprocessing.cpu_count()), include=with_body)
        if iterator.initialize():
            while True:
                shape = iterator.get()
                verts = shape.geometry.verts
                if not verts or not all(math.isfinite(v) for v in verts):
                    bad.append(f"{shape.type} {shape.guid}: {'empty' if not verts else 'non-finite vertices'}")
                built.add(shape.id)
                if not iterator.next():
                    break
    failed = [f"{row.is_a()} {row.GlobalId}" for row in with_body if row.id() not in built]
    return {
        "ok": not failed and not bad,
        "bodies": len(with_body), "built": len(built),
        "failed_count": len(failed), "failed": failed[:SHOWN],
        "bad_count": len(bad), "bad": bad[:SHOWN],
        "no_body_count": sum(no_body.values()), "no_body_by_class": dict(sorted(no_body.items())),
        # The writer's own words, beside the classes above, so a reader can tell a known gap from a new one.
        "export_warnings": warnings[:SHOWN],
    }


def check_schema(model):
    import ifcopenshell.validate as validate  # noqa: PLC0415 (optional)

    logger = validate.json_logger()
    validate.validate(model, logger)
    issues = [str(statement.get("message", statement)) for statement in logger.statements]
    return {"ok": not issues, "issue_count": len(issues), "issues": issues[:SHOWN]}


def crosscheck(ifcopenshell, ifc_path, capture, geometry=True):
    model = ifcopenshell.open(str(ifc_path))
    metadata = capture["metadata"]
    counts, coverage, by_entity = observe(model)
    checks = {
        "counts": compare_counts(metadata["counts"], counts),
        "global_ids": global_id_findings([row.GlobalId for row in _all(model, "IfcRoot")]),
        "spatial": check_spatial(model),
    }
    checks["by_entity"] = compare_by_entity(metadata.get("by_entity", {}), by_entity)
    checks["set_coverage"] = compare_coverage(metadata.get("coverage", {}), coverage)
    checks["geometry"] = check_geometry(model, metadata.get("warnings", [])) if geometry else {"ok": True, "skipped": "--skip-geometry"}
    checks["schema"] = check_schema(model)
    return {
        "status": status_of(checks),
        "ifcopenshell": getattr(ifcopenshell, "version", "unknown"),
        "schema": model.schema_identifier if hasattr(model, "schema_identifier") else model.schema,
        "file": capture["file"], "size_bytes": capture["size_bytes"], "sha384": capture["sha384"],
        "checks": checks,
    }


def _write(report, args):
    text = json.dumps(report, indent=2) + "\n"
    if args.report:
        Path(args.report).write_text(text, encoding="utf-8")
    summary = summarize(report)
    if args.summary:
        Path(args.summary).write_text(summary, encoding="utf-8")
    sys.stdout.write(summary)


def main(argv=None, loader=load_ifcopenshell):
    parser = ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("capture", help="the directory capture.ts wrote")
    parser.add_argument("--report", help="write the JSON report here")
    parser.add_argument("--summary", help="write the short text summary here")
    parser.add_argument("--skip-geometry", action="store_true", help="don't build bodies (the slow part)")
    parser.add_argument("--require", action="store_true", help="fail (exit 2) instead of skipping when IfcOpenShell is missing")
    args = parser.parse_args(argv)
    ifcopenshell = loader()
    if ifcopenshell is None:
        reason = "IfcOpenShell is not installed here, so nothing was read back. Install the pinned requirements.txt to run it."
        _write({"status": "not run" if args.require else "skipped", "reason": reason, "checks": {}}, args)
        return 2 if args.require else 0
    try:
        ifc_path, capture = read_capture(args.capture)
    except CaptureError as error:
        sys.stderr.write(f"crosscheck: {error}\n")
        return 2
    report = crosscheck(ifcopenshell, ifc_path, capture, geometry=not args.skip_geometry)
    _write(report, args)
    return 0 if report["status"] == "pass" else 1


if __name__ == "__main__":
    sys.exit(main())
