# SPDX-License-Identifier: Apache-2.0
"""Meter compiler-owned distribution units and their serving air loops."""

# Positive list only. No executable objects, file schedules, external controls,
# node overrides or alternate heating of the selected CFD room.
LOOP_CLASSES = {
    "AirLoopHVAC", "AirLoopHVAC:ControllerList", "AirLoopHVAC:OutdoorAirSystem",
    "AirLoopHVAC:OutdoorAirSystem:EquipmentList", "AirLoopHVAC:ReturnPath",
    "AirLoopHVAC:SupplyPath", "AirLoopHVAC:ZoneMixer", "AirLoopHVAC:ZoneSplitter",
    "AirTerminal:SingleDuct:VAV:Reheat", "AirTerminal:SingleDuct:ConstantVolume:NoReheat",
    "SetpointManager:SingleZone:Cooling", "AirLoopHVAC:UnitarySystem", "Fan:OnOff",
    "AvailabilityManager:Scheduled", "AvailabilityManagerAssignmentList", "Branch", "BranchList",
    "Coil:Cooling:DX:TwoSpeed", "Coil:Cooling:DX:SingleSpeed", "Coil:Heating:Electric",
    "Coil:Heating:Fuel", "CoilSystem:Cooling:DX", "Controller:OutdoorAir",
    "Curve:Biquadratic", "Curve:Quadratic", "Curve:Cubic", "DesignSpecification:AirTerminal:Sizing",
    "Fan:VariableVolume", "Fan:ConstantVolume", "NodeList", "OutdoorAir:Mixer", "OutdoorAir:NodeList",
    "SetpointManager:MixedAir", "SetpointManager:Scheduled", "Site:GroundTemperature:BuildingSurface",
    "Sizing:Parameters", "Sizing:System", "Sizing:Zone", "WindowMaterial:SimpleGlazingSystem",
    "ZoneHVAC:AirDistributionUnit", "ZoneInfiltration:DesignFlowRate",
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def one(model, kind, key, value):
    result, = (s for s in model[kind].values() if s[key] == value)
    return result


def nodes(model, connection, name):
    value = connection[name]
    group = model.get("NodeList", {}).get(value)
    return [n["node_name"] for n in group["nodes"]] if group else [value]


def loop_variables(model, selection):
    """Check all selected supply and return paths before requesting readings."""
    zone, loops = selection["zone"], selection["airLoops"]
    require(1 <= len(loops) <= 4 and zone in model["Zone"], "Select the served zone and air loops.")
    require(all(r["zone_or_zonelist_or_space_or_spacelist_name"] != zone
                for r in model.get("ZoneInfiltration:DesignFlowRate", {}).values()),
            "Check infiltration in the coupled room.")
    connection = one(model, "ZoneHVAC:EquipmentConnections", "zone_name", zone)
    listing = model["ZoneHVAC:EquipmentList"][connection["zone_conditioning_equipment_list_name"]]["equipment"]
    require(not connection.get("zone_air_exhaust_node_or_nodelist_name")
            and all(r["zone_equipment_object_type"] == "ZoneHVAC:AirDistributionUnit" for r in listing)
            and len(listing) == len(loops)
            and {r["zone_equipment_name"] for r in listing} == {b["adu"] for b in loops}
            and set(nodes(model, connection, "zone_air_inlet_node_or_nodelist_name")) == {b["supplyNode"] for b in loops}
            and set(nodes(model, connection, "zone_return_air_node_or_nodelist_name")) == {b["returnNode"] for b in loops},
            "Check all selected zone distribution units and returns.")
    variables = {"delivery": ("Zone Air Heat Balance System Air Transfer Rate", zone)}
    for i, b in enumerate(loops):
        loop = model["AirLoopHVAC"][b["name"]]
        unit = model["ZoneHVAC:AirDistributionUnit"][b["adu"]]
        terminal_type = "AirTerminal:SingleDuct:" + ("VAV:Reheat" if b.get("vavId") else "ConstantVolume:NoReheat")
        terminal = model[terminal_type][b["terminal"]]
        splitter = one(model, "AirLoopHVAC:ZoneSplitter", "inlet_node_name", loop["demand_side_inlet_node_names"])
        mixer = one(model, "AirLoopHVAC:ZoneMixer", "outlet_node_name", loop["demand_side_outlet_node_name"])
        controller = one(model, "Controller:OutdoorAir", "return_air_node_name", loop["supply_side_inlet_node_name"])
        require(unit["air_terminal_object_type"] == terminal_type and unit["air_terminal_name"] == b["terminal"]
                and unit["air_distribution_unit_outlet_node_name"] == terminal["air_outlet_node_name"] == b["supplyNode"]
                and terminal["air_inlet_node_name"] in {n["outlet_node_name"] for n in splitter["nodes"]}
                and b["returnNode"] in {n["inlet_node_name"] for n in mixer["nodes"]}
                and controller["actuator_node_name"] == b["outdoorNode"]
                and controller["relief_air_outlet_node_name"] == b["reliefNode"]
                and controller["economizer_control_type"] == b["economizer"],
                "Air path differs from the approved equipment.")
        meters = {
            "heating": ("Zone Air Terminal Sensible Heating Rate", b["adu"]),
            "cooling": ("Zone Air Terminal Sensible Cooling Rate", b["adu"]),
            "economizer": ("Air System Outdoor Air Economizer Status", b["name"]),
            "intake": ("Air System Outdoor Air Mass Flow Rate", b["name"]),
            "supplyT": ("System Node Temperature", b["supplyNode"]),
            "returnT": ("System Node Temperature", b["returnNode"]),
            "outsideT": ("System Node Temperature", b["outdoorNode"]),
        }
        if b.get("vavId"):
            require(terminal["reheat_coil_object_type"] == "Coil:Heating:Electric" and
                    terminal["reheat_coil_name"] == b["reheat"], "Check electric reheat mapping.")
            meters["reheat"] = ("Heating Coil Heating Rate", b["reheat"])
            meters["damper"] = ("Zone Air Terminal VAV Damper Position", b["terminal"])
        streams = {"supply": b["supplyNode"], "return": b["returnNode"], "outside": b["outdoorNode"],
                   "relief": b["reliefNode"], "loop": loop["supply_side_outlet_node_names"],
                   "loopReturn": loop["supply_side_inlet_node_name"]}
        for n, row in enumerate(splitter["nodes"]):
            streams["branch"+str(n)] = row["outlet_node_name"]
        for n, row in enumerate(mixer["nodes"]):
            streams["back"+str(n)] = row["inlet_node_name"]
        meters.update({k: ("System Node Mass Flow Rate", v) for k, v in streams.items()})
        variables.update({(i, k): v for k, v in meters.items()})
    return variables


class AirLoopBalanceError(ValueError):
    """The native supply, return or outside air measurements disagree."""


def follows_outlet(outlet, other):
    return abs(outlet-other) <= max(1e-5, outlet*0.001)


def sample_branch(values):
    v = values
    m, loop = v["supply"], v["loop"]
    oa = v["outside"]
    # EnergyPlus iterates the air handler and zone equipment separately.
    # Check both demand totals and the upstream interface residual.
    demand = sum(x for k, x in v.items() if k.startswith("branch"))
    back = sum(x for k, x in v.items() if k.startswith("back"))
    balanced = (all(x >= 0 for k, x in v.items() if k.startswith(("branch", "back")))
                and 0 <= m and 0 <= loop and abs(m-v["return"]) <= 1e-8 and m <= demand+1e-8
                and abs(back-demand) <= 1e-8 and abs(back-v["loopReturn"]) <= 1e-8
                and follows_outlet(loop, demand)
                and 0 <= oa <= loop+1e-8 and abs(oa-v["relief"]) <= 1e-8 and abs(oa-v["intake"]) <= 1e-8)
    if not balanced:
        raise AirLoopBalanceError("Check supply, return, intake and relief on each air loop.")
    require(all(260 <= v[k]+273.15 <= 340 for k in ("supplyT", "returnT"))
            and 180 <= v["outsideT"]+273.15 <= 350, "Check air loop temperatures.")
    require(0 <= v["economizer"] <= 1 and 0 <= v.get("damper", 0) <= 1
            and 0 <= v.get("reheat", 0) <= 1e6 and 0 <= v["heating"] <= 1e6 and 0 <= v["cooling"] <= 1e6
            and (m > 0 or v["heating"] == v["cooling"] == v.get("reheat", 0) == 0),
            "Check damper, economizer, terminal delivery and reheat.")
    # One mixed-air fraction at the central system. No separate zone source.
    return dict(massFlowKgS=m, loopKgS=loop, outdoorKgS=oa, reliefKgS=v["relief"],
                roomOutdoorKgS=m*min(1, oa/loop) if loop else 0, outdoorK=v["outsideT"]+273.15,
                temperatureK=v["supplyT"]+273.15, returnK=v["returnT"]+273.15,
                sensibleW=v["heating"]-v["cooling"], economizerFraction=v["economizer"],
                **({"reheatW": v["reheat"], "damper": v["damper"]} if "reheat" in v else {}))


class LoopMeter:
    """Duration means for power and flow, mass means for transported temperatures."""
    def __init__(self, start_s, variables):
        self.start = start_s
        self.variables = [k for k in variables if isinstance(k, tuple)]
        self.steps = []
        self.elapsed = 0
        self.iterations = 0
        self.outlets = {}

    def observe(self, read):
        # The callback runs before each native solve. Keep only the last
        # pre-solve outlet, not the startup guess or a time average.
        self.iterations += 1
        self.outlets = {i: read((i, key)) for i, key in self.variables if key == "loop"}

    def sample(self, end_s, dt, read):
        require(0 < dt <= 3600 and len(self.steps) < 60 and abs(end_s-self.start-self.elapsed-dt) < 1e-6,
                "Check the detailed air loop clock.")
        branches = {}
        for i, key in self.variables:
            branches.setdefault(i, {})[key] = read((i, key))
        # EnergyPlus 26.1 calls once before the first equipment pass and
        # again before each of at least three HVAC iterations. Require a
        # settled outlet AND independent post-reporting mass balances.
        if self.iterations < 4 or any(not follows_outlet(b["loop"], self.outlets[i])
                                      for i, b in branches.items()):
            raise AirLoopBalanceError("The air handler outlet has not settled.")
        reports = [sample_branch(b) for b in branches.values()]
        require(abs(sum(r["sensibleW"] for r in reports)-read("delivery")) <= 0.1,
                "Summed terminal heat differs from native zone air delivery.")
        self.steps.append((dt, reports))
        self.elapsed += dt
        self.iterations = 0
        self.outlets = {}

    def finish(self, nodes, duration):
        require(self.steps and abs(self.elapsed-duration) < 1e-6, "Incomplete air loop interval.")
        results = []
        for i, selection in enumerate(nodes["airLoops"]):
            rows = [(dt, b[i]) for dt, b in self.steps]
            result = {**selection}
            for key in rows[0][1]:
                weight = "outdoorKgS" if key == "outdoorK" else "massFlowKgS" if key.endswith("K") else None
                denominator = sum(dt*r[weight] for dt, r in rows) if weight else 0
                result[key] = sum(dt*r[key]*(r[weight] if denominator else 1) for dt, r in rows)/(denominator or duration)
            results.append(result)
        mass = sum(r["massFlowKgS"] for r in results)

        def mean(key):
            return sum(r[key]*(r["massFlowKgS"] if mass else 1) for r in results)/(mass or len(results))

        return dict(airLoops=results, zone=nodes["zone"], massFlowKgS=mass, systemSteps=len(self.steps),
                    temperatureK=mean("temperatureK"), returnK=mean("returnK"),
                    sensibleW=sum(r["sensibleW"] for r in results))
