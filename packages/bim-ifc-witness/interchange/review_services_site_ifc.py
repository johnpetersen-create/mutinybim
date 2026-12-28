"""Independent IFC4/IFC4.3 readback of ifc-interchange-services-site.

IfcOpenShell checks the bytes, EXPRESS, placements and meshes. Expectations
are the authored test dimensions and paths, not the exporter report.
"""
from argparse import ArgumentParser
from hashlib import sha384
from pathlib import Path
import json

import ifcopenshell
import ifcopenshell.geom
import ifcopenshell.validate
from ifcopenshell.util import element, geolocation, placement, shape, unit
import numpy as np


class Unverified(ValueError):
    """The named fixture observation did not match."""


def require(condition, subject):
    if not condition:
        raise Unverified(subject)


def vector(actual, expected, subject, tol=1e-6):
    require(np.allclose(actual, expected, atol=tol, rtol=0), f"{subject}: {actual} instead of {expected}")


def one(items, subject):
    require(len(items) == 1, f"{subject}: expected one, found {len(items)}")
    return items[0]


SUPPLY = "Witness supply air"
WATER = "Witness heating water"
STORM = "Witness site stormwater"
EXPECTED = {
    SUPPLY: ("AIRCONDITIONING", "supply_air", "IfcDuctSegment", "IfcDuctFitting", "DUCT",
             [(0, 0, 4.2), (2.4, 0, 4.2), (3, 0, 4.8), (6, 0, 4.8)]),
    WATER: ("HEATING", "heating_water_supply", "IfcPipeSegment", "IfcPipeFitting", "PIPE",
            [(0, 2.5, 4), (2, 2.5, 4), (2, 4.5, 4)]),
    STORM: ("STORMWATER", "civil.storm", "IfcPipeSegment", "IfcPipeFitting", "PIPE",
            [(10, 12, -1), (14, 12, -1)]),
}
TERRAIN = [[10, 10, 1], [16, 10, 1.3], [16, 15, 1.6], [10, 15, 1.2]]


def verify(file, schema):
    require(file.schema_identifier == schema, f"schema: expected {schema}, found {file.schema_identifier}")
    logger = ifcopenshell.validate.json_logger()
    ifcopenshell.validate.validate(file, logger, express_rules=True)
    require(not logger.statements, f"EXPRESS: {logger.statements[:3]}")
    ids = [row.GlobalId for row in file.by_type("IfcRoot")]
    require(len(set(ids)) == len(ids), "duplicate GlobalIds")

    # Project geometries are millimetres. Survey east, north and height are metres.
    scale = unit.calculate_unit_scale(file)
    vector(scale, 0.001, "project unit")
    site = one(file.by_type("IfcMapConversion"), "map transform")
    require(site.TargetCRS.MapUnit.Name == "METRE" and site.TargetCRS.MapUnit.Prefix is None, "survey map unit")
    require(site.SourceCRS.ContextType == "Model", "survey transform is not attached to the model context")
    vector(site.SourceCRS.TrueNorth.DirectionRatios, [1, 0], "true north")
    vector([site.XAxisAbscissa, site.XAxisOrdinate], [0, 1], "project-to-map rotation")
    vector(geolocation.auto_xyz2enh(file, 2000, 1000, 500), [123, 456, 7], "survey base point remains anchored")
    if schema == "IFC4":
        require(site.TargetCRS.Name == "LOCAL:SYNTHETIC" and site.TargetCRS.GeodeticDatum == "Synthetic horizontal datum" and
                site.TargetCRS.VerticalDatum == "Synthetic vertical datum", "authored IFC4 projected CRS and datum names")
        vector(site.Scale, 0.001, "unit horizontal grid scale")
        vector(geolocation.auto_xyz2enh(file, 10000, 12000, -1000), [112, 464, 5.5], "storm pipe in shared frame")
        vector(geolocation.auto_xyz2enh(file, 0, 0, 4200), [124, 454, 10.7], "duct start in shared frame")
    else:
        require(site.TargetCRS.Name == "MutinyBIM shared site", "default 4.3 frame changed")
        vector(site.Scale, 0.001, "default legacy map scale")
        vector(geolocation.auto_xyz2enh(file, 0, 0, 4200), [124, 454, 10.7], "default 4.3 shared frame")

    spatial = {r.Name: r for r in file.by_type("IfcBuildingStorey")}
    deck = spatial["Synthetic services deck"]
    grade = spatial["Synthetic survey level"]
    vector(placement.get_local_placement(deck.ObjectPlacement)[:3, 3] * scale, [0, 0, 3.2], "services storey")
    vector(placement.get_local_placement(grade.ObjectPlacement)[:3, 3] * scale, [0, 0, 0], "survey storey")
    groups = {r.RelatingGroup.Name: (r.RelatingGroup, r.RelatedObjects) for r in file.by_type("IfcRelAssignsToGroup")
              if r.RelatingGroup.is_a("IfcDistributionSystem")}
    require(set(groups) == set(EXPECTED) and len(file.by_type("IfcDistributionSystem")) == 3, "missing or extra distribution systems")
    ports = {r.RelatingObject.id(): r.RelatedObjects for r in file.by_type("IfcRelNests")}
    contain = {child.id(): r.RelatingStructure for r in file.by_type("IfcRelContainedInSpatialStructure") for child in r.RelatedElements}
    relations = file.by_type("IfcRelConnectsPorts")
    require(len(relations) == 6, "expected six reciprocal port relationships")
    require(len(ports) == 9 and len(file.by_type("IfcDistributionPort")) == 18, "expected 18 ports on nine products")

    def matrix(port):
        return placement.get_local_placement(port.ObjectPlacement)

    def coordinates_mm(port):
        return tuple(np.round(matrix(port)[:3, 3] * scale, 6))

    settings = ifcopenshell.geom.settings()
    settings.set("use-world-coords", True)

    def mesh_for(row):
        require(row.Representation is not None, f"missing body on {row.is_a()} {row.Name}")
        wrapped = ifcopenshell.geom.create_shape(settings, row)
        vertices = np.asarray(wrapped.geometry.verts).reshape(-1, 3)
        require(len(vertices) >= 3, f"empty mesh on {row.Name}")
        return wrapped, vertices

    layout = {}
    global_ports = {}
    solids = 0
    open_meshes = 0
    for name, (predefined, kind, segment_type, fitting_type, connector_type, stations) in EXPECTED.items():
        system, members = groups[name]
        require(system.PredefinedType == predefined and element.get_psets(system)["MutinyBIM_System"]["Kind"] == kind, f"{name} type or native service metadata")
        require(len(members) == 2 * len(stations) - 3, f"{name} route member count")
        expected_segments = {tuple(sorted((a, b))) for a, b in zip(stations[:-1], stations[1:])}
        expected_elbows = set(stations[1:-1])
        used_guids = []
        for member in members:
            require(contain.get(member.id()) == (grade if name == STORM else deck), f"{name} member storey")
            ends = ports[member.id()]
            require(len(ends) == 2 and all(p.PredefinedType == connector_type and p.SystemType == predefined for p in ends), f"{name} port type")
            emitted_points = tuple(sorted(coordinates_mm(p) for p in ends))
            for p in ends:
                require(p.id() not in global_ports, "a port is nested on multiple products")
                global_ports[p.id()] = (name, member.id())
            require(member.Representation is not None, f"missing body on {member.Name}")
            rep = one(member.Representation.Representations, f"{name} body")
            geo, vertices = mesh_for(member)
            if member.is_a() == segment_type:
                require(emitted_points in expected_segments, f"{name} wrong segment endpoints {emitted_points}")
                expected_segments.remove(emitted_points)
                solid = one(rep.Items, f"{name} extruded segment")
                require(solid.is_a("IfcExtrudedAreaSolid") and rep.RepresentationType == "SweptSolid", f"{name} segment body type")
                length_m = np.linalg.norm(np.subtract(*emitted_points))
                vector(solid.Depth * scale, length_m, f"{name} swept length")
                if name == SUPPLY:
                    vector(sorted([solid.SweptArea.XDim * scale, solid.SweptArea.YDim * scale]), [.1, .2], "duct physical rectangle")
                    vector(shape.get_volume(geo.geometry), length_m * .02, "duct measured mesh volume")
                else:
                    nominal_mm, od_m, material = (101.6, .1143, "PVC DWV, schedule 40") if name == STORM else (25.4, .028575, "Copper tube, type L")
                    radius = solid.SweptArea.Radius * scale
                    vector(radius * 2, od_m, f"{name} outside diameter")
                    vector(element.get_psets(member)["Pset_PipeSegmentTypeCommon"]["NominalDiameter"], nominal_mm, f"{name} nominal diameter")
                    require(element.get_material(member).Name == material, f"{name} material association")
                    if name == STORM:
                        require(member.PredefinedType == "CULVERT", "site storm pipe changed classification")
                    vector((vertices.max(axis=0) - vertices.min(axis=0)).max(), length_m, f"{name} measured mesh length")
                solids += 1
            elif member.is_a() == fitting_type:
                require(emitted_points[0] == emitted_points[1] and emitted_points[0] in expected_elbows and member.PredefinedType == "BEND",
                        f"{name} elbow positions/type")
                expected_elbows.remove(emitted_points[0])
                native_position = placement.get_local_placement(member.ObjectPlacement)[:3, 3] * scale
                vector(native_position, emitted_points[0], f"{name} elbow placement")
                tessellation = one(rep.Items, f"{name} elbow mesh")
                require(tessellation.is_a("IfcTriangulatedFaceSet") and tessellation.Closed is False, f"{name} elbow should be open tessellation, not a closed solid")
                require(np.all(vertices.min(axis=0) < native_position) and np.all(vertices.max(axis=0) > native_position),
                        f"{name} elbow surface does not straddle its authored point")
                open_meshes += 1
            else:
                raise Unverified(f"{name} has unexpected member class {member.is_a()}")
            used_guids.append(member.GlobalId)
        require(not expected_segments and not expected_elbows, f"{name} path not fully represented")
        layout[name] = {"paths_m": stations, "guids": sorted(used_guids), "system_guid": system.GlobalId}

    used_connections = set()
    for rel in relations:
        a, b = rel.RelatingPort, rel.RelatedPort
        require(a.id() not in used_connections and b.id() not in used_connections and a.id() != b.id(), "a port was reused")
        used_connections.update([a.id(), b.id()])
        host_a, host_b = global_ports[a.id()], global_ports[b.id()]
        require(host_a[0] == host_b[0] and host_a[1] != host_b[1], "joint crosses systems or the same product")
        vector(matrix(a)[:3, 3] * scale, matrix(b)[:3, 3] * scale, "port joint position")
        vector(matrix(a)[:3, 2], -matrix(b)[:3, 2], "opposed port directions", 2e-6)

    terrain = one(file.by_type("IfcGeographicElement"), "terrain")
    require(terrain.PredefinedType == "TERRAIN" and contain.get(terrain.id()) == grade, "terrain class/storey")
    geo, corners = mesh_for(terrain)
    terrain_items = one(terrain.Representation.Representations, "terrain tessellation").Items
    require(len(terrain_items) == 2 and all(row.is_a("IfcTriangulatedFaceSet") and row.Closed is True for row in terrain_items), "terrain has no complete closed triangle-prism bodies")
    for value in TERRAIN:
        require(np.any(np.all(np.isclose(corners, value, atol=1e-6, rtol=0), axis=1)), f"missing authored terrain vertex {value}")
    vector(corners.min(axis=0), [10, 10, .7], "terrain minimum")
    vector(corners.max(axis=0), [16, 15, 1.6], "terrain maximum")
    vector(shape.get_volume(geo.geometry), 17.5, "terrain volume under two independently authored triangles")
    point_arity = 1 if schema == "IFC4" else 2
    require(all(len(row) == point_arity for row in file.by_type("IfcCartesianPointList3D")), "wrong point list layout for selected schema")
    return {
        "schema": schema, "express_issues": 0, "project_metres_per_unit": scale, "survey_scale": site.Scale, "point_list_slots": point_arity,
        "services": layout, "ports": len(global_ports), "joints": len(relations), "solid_segments": solids, "open_tessellated_elbows": open_meshes,
        "terrain": {"guid": terrain.GlobalId, "source_triangles": len(terrain_items), "vertices_m": TERRAIN, "solid_volume_m3": 17.5},
    }


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path)
    parser.add_argument("--compare", type=Path, help="Compare the authored geometry and identities in the default IFC4.3 export.")
    parser.add_argument("--negative-controls", action="store_true")
    args = parser.parse_args()
    try:
        witness = verify(ifcopenshell.open(str(args.file)), "IFC4")
        if args.compare:
            default = verify(ifcopenshell.open(str(args.compare)), "IFC4X3_ADD2")
            require(default["services"] == witness["services"] and default["terrain"] == witness["terrain"], "pair disagrees on service or terrain observations")
            witness["paired"] = {"schema": default["schema"], "express_issues": default["express_issues"], "sha384": sha384(args.compare.read_bytes()).hexdigest()}
        if args.negative_controls:
            faulty = ifcopenshell.open(str(args.file))
            faulty.remove(faulty.by_type("IfcRelConnectsPorts")[0])
            try:
                verify(faulty, "IFC4")
            except Unverified as error:
                require("six reciprocal port relationships" in str(error), f"unexpected missing-joint control result: {error}")
                witness["negative_control"] = str(error)
            else:
                raise Unverified("missing joint control passed")
    except (ValueError, KeyError, RuntimeError) as error:
        parser.exit(1, f"Not verified: {error}\n")
    print(json.dumps({**witness, "reader": f"IfcOpenShell {ifcopenshell.version}", "sha384": sha384(args.file.read_bytes()).hexdigest()}, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
