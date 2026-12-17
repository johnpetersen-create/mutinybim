"""Independent readback for the synthetic ifc-interchange-architecture example.

Run with IfcOpenShell 0.9.0 (optional verifier, not a product dependency).
The expected dimensions are the script's authored witness inputs, expressed in
metres here. Neither Mutiny's IFC parser nor its placement or geometry code is used.
"""
from argparse import ArgumentParser
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
import json

import ifcopenshell
import ifcopenshell.geom
import ifcopenshell.validate
from ifcopenshell.util import element, geolocation, placement, shape, unit
import numpy as np


class Unverified(ValueError):
    """The file could not support a declared witness."""


def require(condition, subject):
    if not condition:
        raise Unverified(subject)


def vector(actual, expected, subject):
    require(np.allclose(actual, expected, atol=1e-6, rtol=0), f"{subject}: {actual} instead of {expected}")


def one(items, subject):
    require(len(items) == 1, f"{subject}: expected one, found {len(items)}")
    return items[0]


def verify(model, schema):
    require(model.schema_identifier == schema, f"schema: expected {schema}, found {model.schema_identifier}")
    logger = ifcopenshell.validate.json_logger()
    ifcopenshell.validate.validate(model, logger, express_rules=True)
    require(not logger.statements, f"EXPRESS: {logger.statements[:3]}")
    ids = [row.GlobalId for row in model.by_type("IfcRoot")]
    require(len(set(ids)) == len(ids), "identity: duplicate GlobalIds")

    project = one(model.by_type("IfcProject"), "project")
    site = one(model.by_type("IfcSite"), "site")
    building = one(model.by_type("IfcBuilding"), "building")
    storey = one(model.by_type("IfcBuildingStorey"), "storey")
    world = one([ctx for ctx in project.RepresentationContexts if ctx.ContextType == "Model"], "context")
    scale = unit.calculate_unit_scale(model)
    vector(scale, 0.001, "project length unit in metres")
    vector(world.TrueNorth.DirectionRatios, [1, 0], "true north (local)")
    map_conversion = one(model.by_type("IfcMapConversion"), "shared frame")
    require(map_conversion.SourceCRS == world, "shared frame references a different context")
    require(map_conversion.TargetCRS.MapUnit.Name == "METRE" and map_conversion.TargetCRS.MapUnit.Prefix is None, "shared frame uses the wrong map unit")
    vector([map_conversion.Eastings, map_conversion.Northings, map_conversion.OrthogonalHeight, map_conversion.Scale], [123, 456, 7, 0.001], "shared frame")
    pairs = {(rel.RelatingObject.id(), child.id()) for rel in model.by_type("IfcRelAggregates") for child in rel.RelatedObjects}
    require(pairs == {(project.id(), site.id()), (site.id(), building.id()), (building.id(), storey.id())}, "project/site/building/storey ancestry")
    vector(storey.Elevation * scale, 3.2, "storey elevation")
    vector(placement.get_local_placement(storey.ObjectPlacement)[:3, 3] * scale, [0, 0, 3.2], "storey placement")

    # Exact instance classes; no specialized proxies and no extra products.
    products = [one(model.by_type(k, include_subtypes=False), k) for k in ("IfcWall", "IfcDoor", "IfcWindow")]
    wall, door, window = products
    require(len(model.by_type("IfcElement")) == len(products) + 2, "unexpected physical elements")
    require(door.Tag == "D-IFC-WITNESS" and window.Tag == "W-IFC-WITNESS", "native marks")
    contained = [(rel.RelatingStructure.id(), row.id()) for rel in model.by_type("IfcRelContainedInSpatialStructure") for row in rel.RelatedElements]
    require(sorted(contained) == sorted((storey.id(), p.id()) for p in products), "exact storey containment")

    voids = model.by_type("IfcRelVoidsElement")
    fills = model.by_type("IfcRelFillsElement")
    require(len(voids) == len(fills) == 2, "opening relationships: expected two voids and two fills")
    require(all(rel.RelatingBuildingElement == wall for rel in voids), "an opening voids a wall other than the authored host")
    opening_by_fill = {rel.RelatedBuildingElement.id(): rel.RelatingOpeningElement for rel in fills}
    require(set(opening_by_fill) == {door.id(), window.id()}, "door/window not both filling a void")
    require({rel.RelatedOpeningElement.id() for rel in voids} == {opening.id() for opening in opening_by_fill.values()}, "host/void/fill chain disagrees")

    settings = ifcopenshell.geom.settings()
    settings.set("use-world-coords", True)
    read_products = {}
    no_body = []
    geometry = [
        (wall, [0.3, 0.2, 3.2], [0.2, 0.2, 3.2], [0.4, 6.2, 6.2]),
        (door, [0.3, 1.6, 3.2], [0.2, 1.15, 3.2], [0.4, 2.05, 5.3]),
        (window, [0.3, 4.3, 4], [0.2, 3.7, 4], [0.4, 4.9, 5.1]),
    ]
    for row, origin, lo, hi in geometry + [(opening_by_fill[p.id()], origin, lo, hi) for p, origin, lo, hi in geometry[1:]]:
        key = f"{row.is_a()}:{row.Name}"
        require(key not in read_products, f"duplicate product key: {key}")
        local = placement.get_local_placement(row.ObjectPlacement)
        vector(local[:3, 3] * scale, origin, key + " origin (m)")
        vector(local[:3, 0], [0, 1, 0], key + " local x axis")
        if not row.Representation:
            no_body.append(key)
            continue
        mesh = ifcopenshell.geom.create_shape(settings, row)
        vertices = np.asarray(mesh.geometry.verts).reshape(-1, 3)
        require(len(vertices) > 0, key + " has an empty independent mesh")
        vector(vertices.min(axis=0), lo, key + " tessellated minimum (m)")
        vector(vertices.max(axis=0), hi, key + " tessellated maximum (m)")
        if row == wall:
            vector(shape.get_volume(mesh.geometry), 2.958, "wall volume after both openings (m³)")
        read_products[key] = {"global_id": row.GlobalId, "origin_m": origin, "bounds_m": [lo, hi]}
    require(not no_body, f"missing body: {no_body}")
    vector(geolocation.auto_xyz2enh(model, 300, 1600, 3200), [121.4, 456.3, 10.2], "door origin in shared coordinates (m)")
    vector([door.OverallWidth * scale, door.OverallHeight * scale, window.OverallWidth * scale, window.OverallHeight * scale], [0.9, 2.1, 1.2, 1.1], "opening sizes (m)")
    require(door.OperationType == "SINGLE_SWING_RIGHT" and window.PartitioningType == "DOUBLE_PANEL_VERTICAL", "opening operation metadata")
    wall_sets = element.get_psets(wall, should_inherit=False)
    require(wall_sets["Pset_WallCommon"]["IsExternal"] is True, "authored wall external flag")
    require(wall_sets["MutinyBIM_Organization"]["Status"] == "EXISTING", "authored wall phase status")
    require(element.get_psets(door, should_inherit=False)["MutinyBIM_Organization"]["Status"] == "NEW", "new opening phase metadata")
    return {
        "schema": model.schema_identifier,
        "express_issues": 0,
        "unit_scale_to_metres": scale,
        "placement": "read from product placement chain, not inferred from bounds",
        "shared_door_origin_m": [121.4, 456.3, 10.2],
        "relationships": {"spatial_ancestry": len(pairs), "contained": len(contained), "voids": len(voids), "fills": len(fills)},
        "missing_bodies": no_body,
        "wall_volume_m3_after_voids": 2.958,
        "products": read_products,
    }


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path)
    parser.add_argument("--schema", choices=["IFC4", "IFC4X3_ADD2"], required=True)
    parser.add_argument("--compare", type=Path, help="Also verify the other schema from the same native example and compare product identities.")
    parser.add_argument("--negative-controls", action="store_true")
    args = parser.parse_args()
    # Keep the exact bytes the reader saw for the digest and every negative control.
    with TemporaryDirectory() as directory:
        primary = Path(directory) / "primary.ifc"
        primary.write_bytes(args.file.read_bytes())
        paired = None
        if args.compare:
            paired = Path(directory) / "paired.ifc"
            paired.write_bytes(args.compare.read_bytes())
        check_files(parser, args, primary, paired)


def check_files(parser, args, primary, paired):
    model = ifcopenshell.open(str(primary))
    try:
        witness = verify(model, args.schema)
        if paired is not None:
            other_schema = "IFC4X3_ADD2" if args.schema == "IFC4" else "IFC4"
            other = verify(ifcopenshell.open(str(paired)), other_schema)
            require(witness["products"] == other["products"], "pair disagrees on the verified product identities, positions or bounds")
            witness["paired"] = {"schema": other_schema, "sha256": sha256(paired.read_bytes()).hexdigest(), "matching_products": len(other["products"])}
        if args.negative_controls:
            def no_fill(m):
                m.remove(m.by_type("IfcRelFillsElement")[0])

            def no_body(m):
                definition = m.by_type("IfcWindow")[0].Representation
                representations = list(definition.Representations)
                m.remove(definition)
                for representation in representations:
                    m.remove(representation)

            def duplicate_opening_name(m):
                first, second = m.by_type("IfcOpeningElement")
                second.Name = first.Name

            def wrong_unit(m):
                next(row for row in m.by_type("IfcProject")[0].UnitsInContext.Units if row.UnitType == "LENGTHUNIT").Prefix = None

            controls = {}
            for name, mutate, reason in [
                ("duplicate_opening_name", duplicate_opening_name, "duplicate product key"),
                ("missing_fill", no_fill, "opening relationships"),
                ("missing_body", no_body, "missing body"),
                ("wrong_unit", wrong_unit, "project length unit"),
            ]:
                faulty = ifcopenshell.open(str(primary))
                mutate(faulty)
                try:
                    verify(faulty, args.schema)
                except Unverified as error:
                    require(reason in str(error), f"unexpected {name} control result: {error}")
                    controls[name] = str(error)
                else:
                    raise Unverified(f"{name} negative control passed")
            witness["negative_controls"] = controls
    except (Unverified, KeyError, ValueError, RuntimeError) as error:
        parser.exit(1, f"Not verified: {error}\n")
    print(json.dumps({**witness, "reader": f"IfcOpenShell {ifcopenshell.version}", "sha256": sha256(primary.read_bytes()).hexdigest()}, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
