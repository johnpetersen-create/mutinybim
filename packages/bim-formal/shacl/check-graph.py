"""Validate a local IFC projection against the bundled SHACL Core shapes."""

import argparse
import hashlib
from importlib.metadata import version
import json
from pathlib import Path
import sys

INPUT_LIMIT = 32 * 1024 * 1024


def check_graph(path):
    # This optional, external developer tool is never imported by the app.
    from pyshacl import validate
    from rdflib import Graph, RDF, SH, URIRef

    if path.stat().st_size > INPUT_LIMIT:
        raise ValueError("graph exceeds 32 MiB")
    data_bytes = path.read_bytes()
    shapes_bytes = Path(__file__).with_name("wall-hosted-fillers.ttl").read_bytes()
    data = Graph().parse(data=data_bytes, format="nt")
    shapes = Graph().parse(data=shapes_bytes, format="turtle")
    pass_, report, _ = validate(data, shacl_graph=shapes, inference="none", do_owl_imports=False,
                                advanced=False, js=False, meta_shacl=True)
    if not isinstance(report, Graph):
        raise ValueError("SHACL engine did not return a validation graph")
    reports = list(report.subjects(RDF.type, SH.ValidationReport))
    if len(reports) != 1 or report.value(reports[0], SH.conforms).toPython() is not pass_:
        raise ValueError("SHACL engine returned an inconsistent validation report")

    def get_iri(subject, predicate):
        value = report.value(subject, predicate)
        return str(value) if isinstance(value, URIRef) else None

    details = [
        {"focus": get_iri(result, SH.focusNode), "shape": get_iri(result, SH.sourceShape),
         "constraint": get_iri(result, SH.sourceConstraintComponent)}
        for result in report.subjects(RDF.type, SH.ValidationResult)
    ]
    details.sort(key=lambda result: tuple(str(field) for field in result.values()))
    if pass_ == bool(details):
        raise ValueError("SHACL result and returned violations do not agree")
    return {
        "format": "mutiny-formal-shacl/1", "scope": "wall-hosted door/window profile, IFC4X3_ADD2 graph",
        "tool": {"name": "pySHACL", "version": version("pyshacl")},
        "graphSha256": hashlib.sha256(data_bytes).hexdigest(),
        "shapesSha256": hashlib.sha256(shapes_bytes).hexdigest(),
        "triples": len(data), "pass": pass_, "violations": details,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("graph", type=Path)
    try:
        result = check_graph(parser.parse_args().graph)
        print(json.dumps(result, indent=2))
        return 0 if result["pass"] else 1
    except Exception as error:
        # Keep setup / parser / engine errors distinct from non-conformance.
        print(f"SHACL check could not run: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
