# SPDX-License-Identifier: Apache-2.0
import json
import os
import subprocess
import sys
import unittest
from pathlib import Path

from energyplus_exchange import PATCHES, prepare


def room(width=3, depth=3, height=2.5, occupants=1, steps=60):
    corners = [(0, 0, 0), (width, 0, 0), (width, depth, 0), (0, depth, 0),
               (0, 0, height), (width, 0, height), (width, depth, height), (0, depth, height)]
    surfaces = {}
    for i, indices in enumerate(["0473", "1265", "0154", "3762", "0321", "4567"]):
        surfaces["Panel "+str(i)] = {
            "construction_name": "slab", "zone_name": "Study",
            "surface_type": "Floor" if i == 4 else "Roof" if i == 5 else "Wall",
            "outside_boundary_condition": "Outdoors", "sun_exposure": "NoSun",
            "wind_exposure": "NoWind", "vertices": [
                {f"vertex_{a}_coordinate": value for a, value in zip("xyz", corners[int(k)])}
                for k in indices]}
    return {
        "Version": {"Version 1": {"version_identifier": "26.1"}},
        "Timestep": {"Clock": {"number_of_timesteps_per_hour": steps}},
        "Building": {"Lab": {"solar_distribution": "MinimalShadowing"}},
        "GlobalGeometryRules": {"Geometry": {"coordinate_system": "World",
            "vertex_entry_direction": "Counterclockwise", "starting_vertex_position": "LowerLeftCorner"}},
        "Site:Location": {"Site": {"latitude": 40, "longitude": 0, "time_zone": 0, "elevation": 0}},
        "SizingPeriod:DesignDay": {"Day": {"day_of_month": 21, "month": 6, "day_type": "SummerDesignDay",
            "maximum_dry_bulb_temperature": 25, "daily_dry_bulb_temperature_range": 4,
            "wetbulb_or_dewpoint_at_maximum_dry_bulb": 16, "wind_direction": 0, "wind_speed": 1,
            "sky_clearness": 1}},
        "Zone": {"Study": {}}, "BuildingSurface:Detailed": surfaces,
        "Material": {"solid": {"roughness": "Rough", "thickness": 0.15, "conductivity": 1.2,
                               "density": 2100, "specific_heat": 900}},
        "Construction": {"slab": {"outside_layer": "solid"}},
        "Schedule:Constant": {"full": {"hourly_value": 1}, "activity": {"hourly_value": 100}},
        "People": {"seated": {"zone_or_zonelist_or_space_or_spacelist_name": "Study",
            "number_of_people_schedule_name": "full", "number_of_people": occupants,
            "activity_level_schedule_name": "activity", "fraction_radiant": 0.4, "sensible_heat_fraction": 1}}}


class TestExchange(unittest.TestCase):
    def test_refusals(self):
        for bad in ["PythonPlugin:Instance", "SurfaceProperty:HeatBalanceSourceTerm", "FenestrationSurface:Detailed"]:
            with self.assertRaises(ValueError):
                prepare({**room(), bad: {}}, 0, [None])
        with self.assertRaises(ValueError):
            prepare(room(), 0, [{"xMin": 2}])
        model = room()
        model["BuildingSurface:Detailed"]["Panel 2"]["vertices"].reverse()
        with self.assertRaises(ValueError):
            prepare(model, 0, [None])

    @unittest.skipUnless(os.getenv("RUN_ENERGYPLUS"), "Set RUN_ENERGYPLUS with EnergyPlus 26.1 on PYTHONPATH")
    def test_actual_exchange(self):
        q = dict.fromkeys(PATCHES, 0)
        q["xMin"] = 30
        data = dict(model=room(), start=2, loads=[None, q, {**q, "xMin": -30}])
        result = subprocess.check_output([sys.executable, Path(__file__).with_name("energyplus_exchange.py")],
                                         input=json.dumps(data), text=True, timeout=40)
        first, hot, cold = json.loads(result)["steps"]
        self.assertGreater(first["faces"]["xMin"]["coefficient"], 0)
        for step, watts in [(hot, 30), (cold, -30)]:
            surface = step["faces"]["xMin"]
            self.assertEqual(surface["nativeToAirW"], 0)
            self.assertEqual(surface["toSolidW"], -watts)
            self.assertEqual(surface["toAirW"], watts)
            self.assertAlmostEqual(step["internalW"], 60)
            self.assertEqual(step["durationS"], 60)
        control = {**data, "loads": [None, dict.fromkeys(PATCHES, 0)]}
        baseline = json.loads(subprocess.check_output(
            [sys.executable, Path(__file__).with_name("energyplus_exchange.py")],
            input=json.dumps(control), text=True, timeout=40))["steps"]
        self.assertEqual(baseline[0], first)
        self.assertGreater(hot["airK"], baseline[1]["airK"])
        self.assertLess(hot["faces"]["xMin"]["temperatureK"], baseline[1]["faces"]["xMin"]["temperatureK"])
