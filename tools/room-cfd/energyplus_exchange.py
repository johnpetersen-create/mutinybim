# SPDX-License-Identifier: Apache-2.0
"""One isolated EnergyPlus 26.1 run. Host-owned epJSON only. No project writes."""
import copy
import itertools
import json
import math
import sys
import tempfile
from pathlib import Path

from air_loops import LOOP_CLASSES, AirLoopBalanceError, LoopMeter, loop_variables
from solar_exchange import SolarMeter
from live_hvac import HVAC_CLASSES, OUTDOOR_CLASSES, OperatingPoint, OutdoorAir, hvac_variables, validate_hvac

COEFFICIENT = "Interior Surface Convection Heat Transfer Coefficient"
SKIN = "Surface Inside Face "
PATCHES = ("xMin", "xMax", "yMin", "yMax", "zMin", "zMax")


def require(test, message):
    if not test:
        raise ValueError(message)


def box(model, target=None):
    """Identify complete, opaque, world-coordinate rectangular faces without guessing from names."""
    zones = model["Zone"]
    rules, = model["GlobalGeometryRules"].values()
    require((target in zones if target else len(zones) == 1) and rules["coordinate_system"].lower() == "world"
            and rules["vertex_entry_direction"].lower() == "counterclockwise",
            "Select one zone with world coordinates and outward winding.")
    zone = target or next(iter(zones))
    require(zones[zone].get("multiplier", 1) == 1, "Resolve zone multipliers first.")
    surfaces = {k: v for k, v in model["BuildingSurface:Detailed"].items() if not target or v["zone_name"] == target}
    require(len(surfaces) == 6, "Supply all six box faces.")
    points = {name: [tuple(v[f"vertex_{a}_coordinate"] for a in "xyz") for v in face["vertices"]]
              for name, face in surfaces.items()}
    bounds = [sorted({p[i] for vertices in points.values() for p in vertices}) for i in range(3)]
    require(all(len(b) == 2 and all(math.isfinite(x) for x in b) for b in bounds),
            "Expected an axis-aligned room.")
    sizes = [hi-lo for lo, hi in bounds]
    mapped = {}
    for name, vertices in points.items():
        face = surfaces[name]
        require(face["zone_name"].upper() == zone.upper() and len(vertices) == 4,
                "Check surface zone and vertices.")
        for k, patch in enumerate(PATCHES):
            axis, side = divmod(k, 2)
            corners = [b if i != axis else [b[side]] for i, b in enumerate(bounds)]
            if set(vertices) != set(itertools.product(*corners)):
                continue
            a, b, c, _ = vertices
            j, l = (axis+1) % 3, (axis+2) % 3
            normal = (b[j]-a[j])*(c[l]-b[l]) - (b[l]-a[l])*(c[j]-b[j])
            require(normal*(2*side-1) > 0 and all(
                sum(x != y for x, y in zip(u, v)) == 1
                for u, v in zip(vertices, vertices[1:]+vertices[:1])), "Check surface winding.")
            area = sizes[j]*sizes[l]
            require(math.isfinite(area) and area > 0, "Check face area.")
            mapped[patch] = {"id": name, "areaM2": area}
    require(set(mapped) == set(PATCHES), "Missing or duplicate box face.")
    return zone, sizes, mapped


def domain_surfaces(model, faces, target=None):
    """Independently check the mapped IDs, planarity and 3D area of each wall or horizontal polygon."""
    zones = model["Zone"]
    rules, = model["GlobalGeometryRules"].values()
    all_surfaces = model["BuildingSurface:Detailed"]
    require((target in zones if target else len(zones) == 1)
            and all(len({name.strip().upper() for name in group}) == len(group)
                    for group in (zones, all_surfaces))
            and all(row["zone_name"] in zones for row in all_surfaces.values()),
            "Match the fitted room to one compiled zone.")
    zone = target or next(iter(zones))
    require(zones[zone].get("multiplier", 1) == 1 and rules["coordinate_system"].lower() == "world"
            and rules["vertex_entry_direction"].lower() == "counterclockwise", "Check the CFD zone coordinates.")
    surfaces = {k: v for k, v in all_surfaces.items() if v["zone_name"] == zone}
    require(5 <= len(surfaces) <= 258 and len(faces) == len(surfaces)
            and {f["id"] for f in faces.values()} == set(surfaces), "Check the coupled surface IDs.")
    points = []
    mapped = {}
    for i in range(len(surfaces)):
        key = "face"+str(i)
        require(key in faces, "Check the CFD face key.")
        face = faces[key]
        surface = surfaces[face["id"]]
        vertices = [tuple(v[f"vertex_{d}_coordinate"] for d in "xyz") for v in surface["vertices"]]
        require(surface["zone_name"].upper() == zone.upper() and 3 <= len(vertices) <= 256
                and all(math.isfinite(x) for p in vertices for x in p), "Check zone surface coordinates.")
        points.extend(vertices)
        # Vector area by the Newell formula. Translate first to avoid
        # cancellation when the zone is far from the model origin.
        local = [tuple(a-b for a, b in zip(p, vertices[0])) for p in vertices]
        pairs = list(zip(local, local[1:]+local[:1]))
        normal = [sum(p[a]*q[b]-p[b]*q[a] for p, q in pairs)
                  for a, b in ((1, 2), (2, 0), (0, 1))]
        length = math.hypot(*normal)
        require(math.isfinite(length) and length > 0, "Check coupled face size.")
        require(all(abs(sum(v*n for v, n in zip(p, normal))) <= 1e-7*length for p in local)
                and (all(abs(p[2]) <= 1e-7 for p in local)
                     or (abs(normal[2]) <= 1e-7*length and len(local) == 4)), "Check the surface plane.")
        area = length/2
        require(area > 0 and math.isclose(area, face["areaM2"], abs_tol=1e-7), "Check coupled surface area.")
        mapped[key] = {"id": face["id"], "areaM2": area}
    sizes = [max(col)-min(col) for col in zip(*points)]
    return zone, sizes, mapped


def prepare(source, start, loads, terminal_loads=None, live_hvac=None, opening_loads=None, faces=None, with_solar=False):
    # Never let a case load plugins,
    # file schedules, external interfaces or a second owner of convection.
    allowed = {"Version", "Building", "Timestep", "SimulationControl", "Site:Location",
               "SizingPeriod:DesignDay", "RunPeriod", "GlobalGeometryRules", "Zone",
               "BuildingSurface:Detailed", "Material", "Material:NoMass", "Construction",
               "HeatBalanceAlgorithm", "SurfaceConvectionAlgorithm:Inside",
               "SurfaceConvectionAlgorithm:Outside", "ScheduleTypeLimits", "Schedule:Constant",
               "Schedule:Compact", "People", "Lights", "ElectricEquipment", "OtherEquipment"}
    detailed = isinstance(live_hvac, dict) and "airLoops" in live_hvac
    require(type(with_solar) is bool and (not with_solar or detailed), "Use detailed HVAC for solar exchange.")
    if with_solar:
        allowed.add("Shading:Building:Detailed")
    if live_hvac is not None:
        require(terminal_loads is None, "Do not add imposed terminal heat to live HVAC.")
        if detailed:
            loop_variables(source, live_hvac)
            allowed.update(LOOP_CLASSES)
            # Native selected-room glass requires its own metered thermal path.
            # Other zones retain their glazing in all modes.
            allowed.add("FenestrationSurface:Detailed")
            for row in source.get("FenestrationSurface:Detailed", {}).values():
                host = source["BuildingSurface:Detailed"][row["building_surface_name"]]
                require(with_solar or host["zone_name"].upper() != live_hvac["zone"].upper(),
                        "Do not couple both native and scheduled openings.")
        else:
            validate_hvac(source, live_hvac)
        allowed.update(HVAC_CLASSES)
        if detailed or "outdoorNode" in live_hvac:
            allowed.update(OUTDOOR_CLASSES)
    if opening_loads is not None:
        require(live_hvac is not None and (detailed or "outdoorNode" in live_hvac) and terminal_loads is None,
                "Only add separate opening heat to a mixed-air system.")
        terminal_loads = opening_loads
    require(not set(source)-allowed, "Supply an isolated zone without other controls or openings.")
    require(all(not name.lower().startswith("mbx_") for group in source.values() for name in group),
            "Reserved exchange name.")
    require(type(start) is int and 0 <= start < 1440 and 1 <= len(loads) <= 48, "Check interval limits.")
    model = copy.deepcopy(source)
    target = live_hvac["zone"] if detailed else None
    zone, sizes, mapped = box(model, target) if faces is None else domain_surfaces(model, faces, target)
    if with_solar:
        SolarMeter.prepare(model, zone, mapped)
    for row in loads:
        if row is not None:
            require(set(row) == set(mapped) and all(type(q) in (float, int) and math.isfinite(q)
                    and abs(q) <= 1e6 for q in row.values()), "Expected finite wall-to-air rates in W.")
    if terminal_loads is not None:
        require(isinstance(terminal_loads, list) and len(terminal_loads) == len(loads)
                and all(q is None if row is None else
                        type(q) in (float, int) and math.isfinite(q) and abs(q) <= 1e6
                        for row, q in zip(loads, terminal_loads)),
                "Supply one signed terminal rate in W per coupled interval and null for native intervals.")
        model.setdefault("Schedule:Constant", {})["mbx_vent"] = {"hourly_value": 0}
        model.setdefault("OtherEquipment", {})["mbx_vent"] = convective_load(zone, "mbx_vent")
    for patch, face in mapped.items():
        sid = "mbx_"+patch
        for key in (sid, sid+"_air"):
            model.setdefault("Schedule:Constant", {})[key] = {"hourly_value": 0}
        model.setdefault("SurfaceProperty:HeatBalanceSourceTerm", {})[sid] = {
            "surface_name": face["id"], "inside_face_heat_source_term_schedule_name": sid}
        # The signed schedule multiplies a 1 W, all-convective, fuel-free load.
        model.setdefault("OtherEquipment", {})[sid] = convective_load(zone, sid+"_air")
    return model, zone, sizes, mapped


def convective_load(zone, schedule):
    return {"zone_or_zonelist_or_space_or_spacelist_name": zone, "schedule_name": schedule,
            "design_level": 1, "fuel_type": "None", "fraction_latent": 0,
            "fraction_radiant": 0, "fraction_lost": 0}


def replay(source, start, loads, weather=None, terminal_loads=None, live_hvac=None, opening_loads=None, faces=None,
           humidity_loads=None, with_solar=False, return_loads=None):
    """Replay the entire accepted prefix, then one candidate, in a fresh process."""
    model, zone, sizes, mapped = prepare(source, start, loads, terminal_loads, live_hvac, opening_loads, faces, with_solar)
    if opening_loads is not None:
        terminal_loads = opening_loads
    # CFD measures the leaving stream separately from the well-mixed
    # return. Only the signed difference is applied to the zone. The
    # native terminal and outdoor-air system continue to operate.
    if return_loads is not None:
        require(live_hvac and live_hvac.get("airLoops") and isinstance(return_loads, list)
                and len(return_loads) == len(loads) and all(
                    q is None if row is None else
                    type(q) in (float, int) and math.isfinite(q) and abs(q) <= 1e6
                    for row, q in zip(loads, return_loads)), "Check signed return heat and clock.")
        model.setdefault("Schedule:Constant", {})["mbx_return"] = {"hourly_value": 0}
        model.setdefault("OtherEquipment", {})["mbx_return"] = convective_load(zone, "mbx_return")
    from pyenergyplus.api import EnergyPlusAPI
    api = EnergyPlusAPI()
    state = api.state_manager.new_state()
    runtime, exchange = api.runtime, api.exchange
    runtime.set_console_output_status(state, False)
    variables = {"air": ("Zone Mean Air Temperature", zone),
                 "internal": ("Zone Total Internal Convective Heating Rate", zone)}
    actuators = {}
    operating = None
    detailed = live_hvac is not None and "airLoops" in live_hvac
    if live_hvac is not None:
        variables.update(loop_variables(model, live_hvac) if detailed else hvac_variables(model, live_hvac))
    if return_loads is not None:
        variables["returnW"] = ("Other Equipment Convective Heating Rate", "mbx_return")
        actuators["mbx_return"] = ("Schedule:Constant", "Schedule Value", "mbx_return")
    if terminal_loads is not None:
        variables["terminal"] = ("Other Equipment Convective Heating Rate", "mbx_vent")
        actuators["mbx_vent"] = ("Schedule:Constant", "Schedule Value", "mbx_vent")
    for patch, face in mapped.items():
        name, sid = face["id"], "mbx_"+patch
        for key, var in [("t", "Temperature"), ("h", "Convection Heat Transfer Coefficient"),
                         ("native", "Convection Heat Gain Rate"), ("wall", "Heat Source Gain Rate per Area")]:
            variables[patch+key] = (SKIN+var, name)
        variables[patch+"air"] = ("Other Equipment Convective Heating Rate", sid)
        actuators[patch] = ("Surface", COEFFICIENT, name)
        for key in (sid, sid+"_air"):
            actuators[key] = ("Schedule:Constant", "Schedule Value", key)
    solar = SolarMeter(model, mapped, variables) if with_solar else None
    moisture = None
    if humidity_loads is not None:
        from humidity import ZoneHumidity
        moisture = ZoneHumidity(model, zone, live_hvac, loads, humidity_loads, variables, actuators)
    for args in variables.values():
        exchange.request_variable(state, *args)
    handles, output, errors = {}, [], []
    index = 0
    pending = False
    initial = None

    def read(key):
        v = exchange.get_variable_value(state, handles[key])
        require(math.isfinite(v), "Invalid EnergyPlus reading.")
        return v

    def begin():
        nonlocal pending, initial, operating
        require(not pending, "Repeated zone start.")
        pending = True
        if not handles:
            for group, lookup in [(variables, exchange.get_variable_handle),
                                  (actuators, exchange.get_actuator_handle)]:
                for key, args in group.items():
                    handles[key] = lookup(state, *args)
                    require(handles[key] >= 0, "Missing exchange handle for "+str(key))
        if index < start:
            return
        if live_hvac is not None:
            start_h = exchange.hour(state)+(exchange.zone_time_step_number(state)-1)*exchange.zone_time_step(state)
            meter = OutdoorAir("outsideSchedule" in variables) if "outdoorNode" in live_hvac else None
            operating = LoopMeter(start_h*3600, variables) if detailed else OperatingPoint(start_h*3600, meter)
        initial = read("air")+273.15
        row = loads[index-start]
        if moisture:
            moisture.begin(index-start, read, lambda key, value: exchange.set_actuator_value(state, handles[key], value))
        if return_loads is not None:
            exchange.set_actuator_value(state, handles["mbx_return"], return_loads[index-start] or 0)
        if terminal_loads is not None:
            exchange.set_actuator_value(state, handles["mbx_vent"], terminal_loads[index-start] or 0)
        for patch, face in mapped.items():
            sid = "mbx_"+patch
            if row is None:
                exchange.reset_actuator(state, handles[patch])
                # EnergyPlus has already evaluated schedules for this timestep. Resetting
                # them here can retain the last pulse. Both schedules belong to us.
                for key in (sid, sid+"_air"):
                    exchange.set_actuator_value(state, handles[key], 0)
                continue
            q = row[patch]
            area = face.get("opaqueAreaM2", face["areaM2"])
            for key, value in [(patch, 0), (sid, -q/area), (sid+"_air", q)]:
                exchange.set_actuator_value(state, handles[key], value)

    def observe_outlets():
        if index >= start:
            require(pending, "Unexpected air loop iteration.")
            operating.observe(read)

    def sample():
        require(pending, "Unexpected HVAC system step.")
        if index >= start:
            operating.sample(exchange.current_time(state)*3600, exchange.system_time_step(state)*3600, read)
            if moisture:
                moisture.sample(exchange.system_time_step(state)*3600, read)

    def finish():
        nonlocal index, pending
        require(pending, "Missing zone start.")
        pending = False
        index += 1
        if index <= start:
            return
        row = loads[index-start-1]
        faces = {}
        for patch, face in mapped.items():
            wall = read(patch+"wall")*face.get("opaqueAreaM2", face["areaM2"])
            air = read(patch+"air")
            native = read(patch+"native")
            h = read(patch+"h")
            if row is None:
                # Resetting an actuator is not a measurement of the restored native film.
                require(h > 0 and max(abs(air), abs(wall)) < 1e-6,
                        f"Unconfirmed native convection on {patch}: {h}, {air}, {wall}.")
            else:
                require(max(abs(h), abs(native), abs(air-row[patch]), abs(wall+row[patch])) < 1e-6,
                        f"Unconfirmed convection replacement on {patch}: {h}, {native}, {air}, {wall}.")
            faces[patch] = {**face, "temperatureK": read(patch+"t")+273.15, "nativeToAirW": -native,
                            "coefficient": h, "toSolidW": wall, "toAirW": air}
        extra = {}
        if solar:
            extra["solar"] = solar.finish(read)
        if moisture:
            extra["humidity"] = moisture.finish(exchange.zone_time_step(state)*3600, read)
        if live_hvac is not None:
            extra["hvac"] = operating.finish(live_hvac, exchange.zone_time_step(state)*3600)
        return_w = 0
        if return_loads is not None:
            return_w = read("returnW")
            require(abs(return_w-(return_loads[index-start-1] or 0)) < 1e-6, "Unconfirmed return heat.")
            extra["returnW"] = return_w
        terminal = 0
        if terminal_loads is not None:
            terminal = read("terminal")
            require(abs(terminal-(terminal_loads[index-start-1] or 0)) < 1e-6,
                    "Unconfirmed terminal sensible heat.")
            extra["openingW" if opening_loads is not None else "terminalW"] = terminal
        output.append({**extra, "index": index-1, "durationS": exchange.zone_time_step(state)*3600,
                       "environment": exchange.current_environment_num(state),
                       "initialK": initial, "airK": read("air")+273.15, "faces": faces,
                       "internalW": read("internal")-return_w-terminal-sum(f["toAirW"] for f in faces.values())})
        if len(output) == len(loads):
            runtime.stop_simulation(state)

    def protect(fn):
        # Exceptions crossing ctypes callbacks are otherwise silently discarded.
        def callback(_):
            try:
                if errors or exchange.warmup_flag(state):
                    return
                if detailed and (not exchange.api_data_fully_ready(state) or
                                 exchange.kind_of_sim(state) != (3 if weather else 1)):
                    return  # Never actuate the sizing pass.
                require(exchange.api_data_fully_ready(state), "API unavailable.")
                fn()
                require(not exchange.api_error_flag(state), "EnergyPlus data exchange error.")
            except Exception as error:
                errors.append(error)
                runtime.stop_simulation(state)
        return callback

    runtime.callback_begin_zone_timestep_before_init_heat_balance(state, protect(begin))
    if detailed:
        # EnergyPlus 26.1 HVACManager::SimHVAC re-solves the air side after
        # each of the first two iteration callbacks. This read-only meter
        # lets VAV demand propagate to the supply fan without changing flows.
        runtime.callback_inside_system_iteration_loop(state, protect(observe_outlets))
    if live_hvac is not None:
        runtime.callback_end_system_timestep_after_hvac_reporting(state, protect(sample))
    runtime.callback_end_zone_timestep_after_zone_reporting(state, protect(finish))
    try:
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)/"room.epJSON"
            path.write_text(json.dumps(model, allow_nan=False))
            options = ["-w", str(weather), "-a"] if weather else ["-D"]
            status = runtime.run_energyplus(state, ["-d", folder, *options, str(path)])
            if errors:
                raise errors[0]
            require(status == 0 and len(output) == len(loads), "EnergyPlus did not complete all intervals.")
            require(len({v["environment"] for v in output}) == 1, "Do not cross environment boundaries.")
            return {"zone": zone, "dimensionsM": sizes, "steps": output}
    finally:
        api.state_manager.delete_state(state)


if __name__ == "__main__":
    request = json.load(sys.stdin)
    try:
        result = replay(request["model"], request["start"], request["loads"], *sys.argv[1:],
                        terminal_loads=request.get("terminalLoads"), live_hvac=request.get("liveHVAC"),
                        opening_loads=request.get("openingLoads"), faces=request.get("faces"),
                        humidity_loads=request.get("humidityLoads"), with_solar=request.get("withSolar", False),
                        return_loads=request.get("returnLoads"))
    except AirLoopBalanceError:
        # Reserved status for coupled-window.mjs. Keep meter names and logs private.
        sys.exit(65)
    print(json.dumps(result, allow_nan=False))
