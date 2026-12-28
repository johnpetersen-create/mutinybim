"""Read a deliberately limited IDS 1.0 profile and run it against a local IFC file."""

import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import xml.etree.ElementTree as ET

IDS = "{http://standards.buildingsmart.org/IDS}"
XSI = "{http://www.w3.org/2001/XMLSchema-instance}"
FIXED_OCCURRENCES = {"IFCWALL", "IFCDOOR", "IFCWINDOW", "IFCSLAB"}
MAX_IDS_BYTES = 64 * 1024


def require(condition, reason):
    if not condition:
        raise ValueError(f"Unsupported IDS profile or malformed IDS: {reason}")


def exact_children(node, *tags):
    require([child.tag for child in node] == [IDS + tag for tag in tags], f"{node.tag}: expected exactly {', '.join(tags)}")
    require(not (node.text or "").strip() and all(not (child.tail or "").strip() for child in node), f"{node.tag}: unexpected text")
    return list(node)


def simple_value(node):
    require(not node.attrib, f"{node.tag}: attributes are unsupported")
    child, = exact_children(node, "simpleValue")
    require(not child.attrib and len(child) == 0 and bool((child.text or "").strip()), f"{node.tag}: expected a non-empty literal")
    require(child.text.strip() == child.text, f"{node.tag}: leading and trailing spaces are unsupported")
    return child.text


def parse_profile(data):
    require(len(data) <= MAX_IDS_BYTES, "input exceeds 64 KiB")
    text = data.decode("utf-8-sig")
    require("<!DOCTYPE" not in text.upper() and "<!ENTITY" not in text.upper(), "document type and entity declarations are not allowed")
    root = ET.fromstring(text)
    require(root.tag == IDS + "ids" and set(root.attrib) <= {XSI + "schemaLocation"}, "expected an IDS 1.0 document")
    info, definitions = exact_children(root, "info", "specifications")
    title, = exact_children(info, "title")
    require(not info.attrib and not title.attrib and len(title) == 0 and bool((title.text or "").strip()), "expected one title")
    require(not definitions.attrib and not (definitions.text or "").strip() and len(definitions) > 0, "missing or invalid specifications")
    rules = []
    identifiers = set()
    for spec in definitions:
        require(spec.tag == IDS + "specification" and set(spec.attrib) == {"name", "identifier", "ifcVersion"}, "expected a named IFC4X3_ADD2 specification with an identifier")
        require(not (spec.tail or "").strip(), "unexpected text after specification")
        identifier = spec.attrib["identifier"]
        require(bool(spec.attrib["name"].strip()) and bool(identifier.strip()) and identifier not in identifiers, "empty or duplicate specification identifier")
        identifiers.add(identifier)
        require(spec.attrib["ifcVersion"] == "IFC4X3_ADD2", "only IFC4X3_ADD2 supported")
        applicability, requirements = exact_children(spec, "applicability", "requirements")
        require(applicability.attrib == {"minOccurs": "1", "maxOccurs": "unbounded"}, "applicability must require at least one match")
        entity, = exact_children(applicability, "entity")
        require(not entity.attrib, "entity attributes are unsupported")
        name, = exact_children(entity, "name")
        entity_name = simple_value(name)
        require(entity_name in FIXED_OCCURRENCES, "supported exact classes are IFCWALL, IFCDOOR, IFCWINDOW, IFCSLAB")
        prop, = exact_children(requirements, "property")
        require(not requirements.attrib, "requirements attributes are unsupported")
        require(prop.attrib == {"dataType": "IFCBOOLEAN", "cardinality": "required"}, "only required IFCBOOLEAN properties are supported")
        pset, base = exact_children(prop, "propertySet", "baseName")
        rules.append({"id": identifier, "entity": entity_name, "pset": simple_value(pset), "property": simple_value(base)})
    return rules


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ids", type=Path)
    parser.add_argument("ifc", type=Path)
    args = parser.parse_args()
    try:
        if args.ids.stat().st_size > MAX_IDS_BYTES:
            raise ValueError("IDS exceeds 64 KiB")
        ids = args.ids.read_bytes()
        rules = parse_profile(ids)
        verifier = Path(__file__).with_name("check-ids.mts")
        result = subprocess.run(
            ["node", "--import", "tsx", str(verifier), str(args.ifc.resolve())],
            input=json.dumps({"idsSha256": hashlib.sha256(ids).hexdigest(), "rules": rules}),
            text=True,
            encoding="utf-8",
            timeout=60,
            check=False,
        )
        return result.returncode if result.returncode in (0, 1, 2) else 2
    except (OSError, ValueError, ET.ParseError, subprocess.SubprocessError) as error:
        print(f"IDS check could not run: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
