# SPDX-License-Identifier: Apache-2.0
"""Synthetic mixed-air fixture for native replay and coupled tests."""
import json
import os
import subprocess
import sys
import unittest
from pathlib import Path

from energyplus_exchange import prepare
from live_hvac import IDEAL, OperatingPoint, OutdoorAir
from test_energyplus_exchange import conditioned_room

NODES = {"supplyNode": "Supply", "returnNode": "Return", "outdoorNode": "Intake"}


def mixed_room(**kwargs):
    model = conditioned_room(**kwargs)
    model["OutdoorAir:Node"] = {"Intake": {}}
    model["DesignSpecification:OutdoorAir"] = {"Vent": {
        "outdoor_air_method": "Flow/Zone", "outdoor_air_flow_per_zone": 0.016,
        "outdoor_air_schedule_name": "Fresh"}}
    model["Schedule:Compact"] = {"Fresh": {"data": [{"field": x} for x in [
        "Through: 12/31", "For: AllDays", "Until: 00:01", 0.25, "Until: 00:02", 0, "Until: 24:00", 1]]}}
    model[IDEAL]["Fan"].update(design_specification_outdoor_air_object_name="Vent",
                              outdoor_air_inlet_node_name="Intake")
    return model


class TestOutdoorAir(unittest.TestCase):
    def test_mixed_air_only(self):
        model = mixed_room()
        self.assertNotIn("mbx_vent", prepare(model, 0, [None], live_hvac=NODES)[0]["OtherEquipment"])
        for nodes in [{"supplyNode": "Supply", "returnNode": "Return"},
                      {**NODES, "outdoorNode": "AIR"}, {**NODES, "outdoorNode": "Other"}]:
            with self.assertRaises(ValueError):
                prepare(model, 0, [None], live_hvac=nodes)
        for bad in [{"OutdoorAir:Node": {"Other": {}}}, {"OutdoorAir:Node": {"Intake": {}, "New": {}}},
                    {"DesignSpecification:OutdoorAir": {}}, {"Schedule:Compact": {}},
                    {"ZoneVentilation:DesignFlowRate": {}}, {"ZoneInfiltration:DesignFlowRate": {}},
                    {"Schedule:File": {}}]:
            with self.assertRaises(ValueError):
                prepare({**model, **bad}, 0, [None], live_hvac=NODES)
        for controls in [{"heat_recovery_type": "Sensible"}, {"outdoor_air_economizer_type": "DifferentialDryBulb"},
                         {"demand_controlled_ventilation_type": "OccupancySchedule"},
                         {"design_specification_outdoor_air_object_name": "Other"}]:
            invalid = mixed_room()
            invalid[IDEAL]["Fan"].update(controls)
            with self.assertRaises(ValueError):
                prepare(invalid, 0, [None], live_hvac=NODES)
        with self.assertRaises(ValueError):
            prepare(model, 0, [None], live_hvac=NODES, terminal_loads=[None])

    def test_each_system_sample(self):
        point = OperatingPoint(0, OutdoorAir(True))
        sample = dict(supplyT=14, returnT=20, supplyFlow=0.1, returnFlow=0.1, heating=0, cooling=600,
                      outsideT=28, outsideFlow=0.02, outsideSystem=0.02, outsideSchedule=0.5,
                      outsideHeat=0, outsideCool=160, coilHeat=0, coilCool=760)
        for change in [{"outsideT": float("inf")}, {"outsideSystem": 0.01}, {"outsideFlow": -0.01},
                       {"outsideFlow": 0.12, "outsideSystem": 0.12}, {"outsideSchedule": 0},
                       {"outsideSchedule": 1.1}, {"coilCool": 600}]:
            with self.assertRaises(ValueError):
                point.sample(60, 60, {**sample, **change}.__getitem__)
        point.sample(60, 60, sample.__getitem__)
        second = {**sample, "outsideT": 23, "outsideFlow": 0.04, "outsideSystem": 0.04,
                  "outsideCool": 120, "coilCool": 720, "supplyFlow": 0.2, "returnFlow": 0.2}
        point.sample(180, 120, second.__getitem__)
        # 1.2 kg + 4.8 kg intake against 6 kg + 24 kg supply.
        measured = point.finish(NODES, 180)["outdoorAir"]
        self.assertAlmostEqual(measured["massFlowKgS"], 6/180)
        self.assertAlmostEqual(measured["reliefKgS"], 6/180)
        self.assertAlmostEqual(measured["recirculatedKgS"], 24/180)
        self.assertAlmostEqual(measured["fraction"], 0.2)
        self.assertAlmostEqual(measured["temperatureK"], 273.15+24)
        self.assertAlmostEqual(measured["conditioningW"], -(60*160+120*120)/180)
        self.assertAlmostEqual(measured["coilW"]-measured["conditioningW"], -600)

    def native(self, model):
        data = dict(model=model, start=0, loads=[None]*3, liveHVAC=NODES)
        return json.loads(subprocess.check_output(
            [sys.executable, Path(__file__).with_name("energyplus_exchange.py")],
            input=json.dumps(data), text=True, timeout=40))["steps"]

    @unittest.skipUnless(os.getenv("RUN_ENERGYPLUS"), "Put EnergyPlus 26.1 on PYTHONPATH")
    def test_native_ventilation_and_coil_loads(self):
        partial, closed, fresh = self.native(mixed_room())
        self.assertAlmostEqual(partial["hvac"]["outdoorAir"]["massFlowKgS"], 0.00481723, places=7)
        self.assertAlmostEqual(partial["hvac"]["outdoorAir"]["conditioningW"], -13.334, places=2)
        self.assertAlmostEqual(partial["hvac"]["outdoorAir"]["coilW"], -79.245, places=2)
        self.assertAlmostEqual(partial["hvac"]["sensibleW"], -65.911, places=2)
        self.assertEqual(closed["hvac"]["outdoorAir"]["fraction"], 0)
        self.assertEqual(fresh["hvac"]["outdoorAir"]["fraction"], 1)
        self.assertAlmostEqual(fresh["hvac"]["outdoorAir"]["massFlowKgS"],
                               4 * partial["hvac"]["outdoorAir"]["massFlowKgS"])
        self.assertGreater(fresh["hvac"]["temperatureK"], partial["hvac"]["temperatureK"])
        self.assertNotIn("terminalW", fresh)
        heating = self.native(mixed_room(heating=28, cooling=30))[0]["hvac"]
        self.assertGreater(heating["outdoorAir"]["coilW"], heating["sensibleW"])
        self.assertGreater(heating["outdoorAir"]["conditioningW"], 0)
