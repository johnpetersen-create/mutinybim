# SPDX-License-Identifier: Apache-2.0
"""Meter one explicitly selected ideal-loads system on its own clock."""
import math

IDEAL = "ZoneHVAC:IdealLoadsAirSystem"
HVAC_CLASSES = {IDEAL, "ZoneHVAC:EquipmentConnections", "ZoneHVAC:EquipmentList",
                "ZoneControl:Thermostat", "ThermostatSetpoint:DualSetpoint"}


def single(model, kind):
    group = model.get(kind)
    if not isinstance(group, dict) or len(group) != 1:
        raise ValueError("Supply exactly one "+kind+".")
    return next(iter(group.items()))


def validate_hvac(model, nodes):
    if not isinstance(nodes, dict) or set(nodes) != {"supplyNode", "returnNode"}:
        raise ValueError("Select the supply and return nodes for live HVAC.")
    supply, outlet = nodes["supplyNode"], nodes["returnNode"]
    _, connection = single(model, "ZoneHVAC:EquipmentConnections")
    zone_node = connection.get("zone_air_node_name")
    names = [supply, outlet, zone_node]
    if not all(isinstance(s, str) and 0 < len(s) <= 100 and s.strip() == s and s.isprintable()
               for s in names) or len({s.upper() for s in names}) != 3:
        raise ValueError("Select distinct, named HVAC nodes.")
    zone, _ = single(model, "Zone")
    system, ideal = single(model, IDEAL)
    equipment, listing = single(model, "ZoneHVAC:EquipmentList")
    _, thermostat = single(model, "ZoneControl:Thermostat")
    limits, _ = single(model, "ThermostatSetpoint:DualSetpoint")
    units = listing.get("equipment")
    if not (connection.get("zone_name") == thermostat.get("zone_or_zonelist_name") == zone
            and thermostat.get("control_1_object_type") == "ThermostatSetpoint:DualSetpoint"
            and thermostat.get("control_1_name") == limits
            and connection.get("zone_conditioning_equipment_list_name") == equipment
            and isinstance(units, list) and len(units) == 1
            and units[0].get("zone_equipment_object_type") == IDEAL
            and units[0].get("zone_equipment_name") == system
            and connection.get("zone_air_inlet_node_or_nodelist_name") == ideal.get("zone_supply_air_node_name") == supply
            and connection.get("zone_return_air_node_or_nodelist_name") == outlet
            and not connection.get("zone_air_exhaust_node_or_nodelist_name")
            and not connection.get("zone_return_air_node_1_flow_rate_fraction_schedule_name")
            and not connection.get("zone_return_air_node_1_flow_rate_basis_node_or_nodelist_name")
            and not ideal.get("zone_exhaust_air_node_name") and not ideal.get("system_inlet_air_node_name")
            and not ideal.get("outdoor_air_inlet_node_name") and not ideal.get("design_specification_outdoor_air_object_name")
            and ideal.get("dehumidification_control_type") == "None"
            and ideal.get("humidification_control_type", "None") == "None"):
        raise ValueError("Check the selected nodes, thermostat and recirculating sensible-only ideal loads system.")


def hvac_variables(model, nodes):
    system, _ = single(model, IDEAL)
    return {
        "supplyT": ("System Node Temperature", nodes["supplyNode"]),
        "returnT": ("System Node Temperature", nodes["returnNode"]),
        "supplyFlow": ("System Node Mass Flow Rate", nodes["supplyNode"]),
        "returnFlow": ("System Node Mass Flow Rate", nodes["returnNode"]),
        "heating": ("Zone Ideal Loads Zone Sensible Heating Rate", system),
        "cooling": ("Zone Ideal Loads Zone Sensible Cooling Rate", system),
    }


class OperatingPoint:
    """One zone interval. Check every HVAC substep before reducing the series."""
    def __init__(self, start_s):
        self.start = start_s
        self.elapsed = self.mass = self.energy = 0
        self.steps = 0
        self.by_mass = [0, 0]
        self.by_time = [0, 0]

    def sample(self, end_s, dt, read):
        if not (0 < dt <= 3600 and self.steps < 60
                and abs(end_s-self.start-self.elapsed-dt) <= 1e-6):
            raise ValueError("Missing or repeated HVAC system step.")
        flow, outlet = read("supplyFlow"), read("returnFlow")
        temperatures = [read("supplyT")+273.15, read("returnT")+273.15]
        heat, cool = read("heating"), read("cooling")
        if not (0 <= flow and 0 <= outlet and abs(flow-outlet) <= 1e-8
                and all(260 <= t <= 340 for t in temperatures)
                and 0 <= heat <= 1e6 and 0 <= cool <= 1e6
                and (flow > 0 or heat == cool == 0)):
            raise ValueError("Invalid HVAC temperature, sensible rate or flow balance.")
        self.steps += 1
        self.elapsed += dt
        self.mass += flow*dt
        self.energy += (heat-cool)*dt
        for i, temperature in enumerate(temperatures):
            self.by_mass[i] += flow*dt*temperature
            self.by_time[i] += dt*temperature

    def finish(self, nodes, duration_s):
        if not (self.steps and abs(self.elapsed-duration_s) <= 1e-6 and math.isfinite(self.mass)):
            raise ValueError("HVAC steps do not cover the zone interval.")
        # When the system was off throughout there is no transported mass. Keep
        # the time averages as diagnostics, never as an imposed thermal source.
        supply, outlet = ([t/self.mass for t in self.by_mass] if self.mass else
                          [t/self.elapsed for t in self.by_time])
        return {**nodes, "massFlowKgS": self.mass/duration_s, "temperatureK": supply, "returnK": outlet,
                "sensibleW": self.energy/duration_s, "systemSteps": self.steps}
