# SPDX-License-Identifier: Apache-2.0
"""EnergyPlus optical and convective terms for a selected BIM zone."""
import math


def require(test, message):
    if not test:
        raise ValueError(message)


def exposed(face):
    return face["outside_boundary_condition"] == "Outdoors" and face.get("sun_exposure") == "SunExposed"


def glass_area(window, wall):
    """Measure each flat rectangular insert in its host plane, including diagonal jambs."""
    a, b, c, d = [tuple(window[f"vertex_{i}_{k}_coordinate"] for k in "xyz") for i in range(1, 5)]
    require(window.get("number_of_vertices", 4) == 4 and all(math.isfinite(v) for p in (a, b, c, d) for v in p),
            "Check window vertices.")
    vertices = [tuple(p[f"vertex_{k}_coordinate"] for k in "xyz") for p in wall["vertices"]]
    edge = next((x, y) for x, y in zip(vertices, vertices[1:]+vertices[:1])
                if x[2] == y[2] == min(p[2] for p in vertices))
    base, end = edge
    length = math.dist(base, end)
    ux, uy = (end[0]-base[0])/length, (end[1]-base[1])/length
    for x, y, z in (a, b, c, d):
        dx, dy = x-base[0], y-base[1]
        # Project the compiler's half-unit coordinate rounding into
        # the wall plane. Check the unrounded BIM corners in the host.
        tolerance = math.sqrt(2)*0.000050001
        require(abs(ux*dy-uy*dx) <= tolerance and -tolerance <= dx*ux+dy*uy <= length+tolerance
                and base[2]-tolerance <= z <= max(p[2] for p in vertices)+tolerance, "Window lies outside its host.")
    require(a[2] == b[2] < c[2] == d[2] and a[:2] == d[:2] and b[:2] == c[:2]
            and (b[0]-a[0])*ux+(b[1]-a[1])*uy > 0, "Check the native window orientation.")
    return math.dist(a, b)*(d[2]-a[2])


class SolarMeter:
    @staticmethod
    def prepare(model, zone, mapped):
        walls = model["BuildingSurface:Detailed"]
        inserts = model.get("FenestrationSurface:Detailed", {})
        building, = model["Building"].values()
        require(building.get("solar_distribution") in ("FullExterior", "FullInteriorAndExterior")
                and any(exposed(walls[f["id"]]) for f in mapped.values()),
                "Review the building solar distribution and exterior exposure.")
        surfaces = [*walls, *inserts, *model.get("Shading:Building:Detailed", {})]
        require(len({key.strip().upper() for key in surfaces}) == len(surfaces),
                "Ambiguous native surface names.")
        by_id = {f["id"]: f for f in mapped.values()}
        count = 0
        for name, window in inserts.items():
            host = window["building_surface_name"]
            wall = walls[host]
            if wall["zone_name"] != zone:
                continue
            count += 1
            require(count <= 12 and exposed(wall) and wall["surface_type"] == "Wall"
                    and window["surface_type"] == "Window" and window.get("multiplier", 1) == 1
                    and not window.get("outside_boundary_condition_object")
                    and not window.get("frame_and_divider_name"),
                    "Use simple closed exterior windows for the solar exchange.")
            construction = model["Construction"][window["construction_name"]]
            require(set(construction) == {"outside_layer"}
                    and construction["outside_layer"] in model["WindowMaterial:SimpleGlazingSystem"],
                    "Resolve the simple glazing construction.")
            area = glass_area(window, wall)
            face = by_id[host]
            remaining = face.get("opaqueAreaM2", face["areaM2"])-area
            require(area > 0 and remaining > 1e-6, "Leave an opaque wall around the window.")
            face["opaqueAreaM2"] = remaining

    def __init__(self, model, mapped, variables):
        self.faces, self.windows = [], []
        by_id = {f["id"]: k for k, f in mapped.items()}
        walls = model["BuildingSurface:Detailed"]
        def incident(key, name):
            variables[key+"sun"] = ("Surface Outside Face Incident Solar Radiation Rate per Area", name)
            variables[key+"lit"] = ("Surface Outside Face Sunlit Fraction", name)

        for key, face in mapped.items():
            name = face["id"]
            front = exposed(walls[name])
            if front:
                incident(key, name)
            variables[key+"solar"] = ("Surface Inside Face Solar Radiation Heat Gain Rate", name)
            self.faces.append((key, front, face.get("opaqueAreaM2", face["areaM2"])))
        for name, window in model.get("FenestrationSurface:Detailed", {}).items():
            host = window["building_surface_name"]
            if host not in by_id:
                continue
            key = "glass"+str(len(self.windows))
            incident(key, name)
            variables[key+"through"] = ("Surface Window Transmitted Solar Radiation Rate", name)
            variables[key+"native"] = ("Surface Inside Face Convection Heat Gain Rate", name)
            variables[key+"t"] = ("Surface Inside Face Temperature", name)
            self.windows.append((key, name, by_id[host], glass_area(window, walls[host])))

    def finish(self, read):
        faces = {}
        for key, front, area in self.faces:
            faces[key] = {"opaqueAreaM2": area, "absorbedW": read(key+"solar")}
            if front:
                faces[key].update(incidentW=area*read(key+"sun"), sunlit=read(key+"lit"))
        # E+ inside-face convection is positive from air to surface.
        # Keep the glass native. Supply its opposite sign exactly once
        # to the CFD cells adjacent to the corresponding closed aperture.
        windows = [{"id": name, "host": patch, "areaM2": area, "incidentW": area*read(key+"sun"),
                    "sunlit": read(key+"lit"), "transmittedW": read(key+"through"),
                    "temperatureK": read(key+"t")+273.15, "toAirW": -read(key+"native")}
                   for key, name, patch, area in self.windows]
        return {"faces": faces, "windows": windows,
                "incidentW": sum(f.get("incidentW", 0) for f in faces.values())+sum(w["incidentW"] for w in windows),
                "transmittedW": sum(w["transmittedW"] for w in windows),
                "windowW": sum(w["toAirW"] for w in windows)}
