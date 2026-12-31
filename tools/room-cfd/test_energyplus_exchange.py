# SPDX-License-Identifier: Apache-2.0
import json
import os
import subprocess
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from energyplus_exchange import PATCHES, prepare, replay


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

    def test_nonfinite_area(self):
        with self.assertRaisesRegex(ValueError, "area"):
            prepare(room(width=1e200, depth=1e200), 0, [None])

    def trial(self, *, stale=False, disabled=False, warmup_error=False):
        # Mimic two metered zone intervals. The first uses +30 W on xMin.
        # The second is a native control and must restore convection without residual loads.
        api = Mock()
        api.exchange.api_data_fully_ready.return_value = True
        api.exchange.api_error_flag.return_value = False
        api.exchange.warmup_flag.return_value = False
        if warmup_error:
            api.exchange.warmup_flag.side_effect = RuntimeError("bad warmup flag")
        api.exchange.current_environment_num.return_value = 1
        api.exchange.zone_time_step.return_value = 1 / 60
        names = []

        def handle(_, *parts):
            names.append(parts)
            return len(names)-1

        api.exchange.get_variable_handle.side_effect = handle
        api.exchange.get_actuator_handle.side_effect = handle
        step = 0

        def meter(_, key):
            name, owner = names[key]
            active = step == 0 or stale
            if "Temperature" in name:
                return 22
            if "Coefficient" in name:
                return 0 if step == 0 or disabled else 3
            if "Heat Source Gain" in name:
                return -4 if active and owner == "Panel 0" else 0
            if name.startswith("Other Equipment"):
                return 30 if active and owner == "mbx_xMin" else 0
            if name.startswith("Zone Total Internal"):
                return 90 if active else 60
            return 0

        def run(state, _):
            nonlocal step
            for step in range(2):
                for callback in (api.runtime.callback_begin_zone_timestep_before_init_heat_balance,
                                 api.runtime.callback_end_zone_timestep_after_zone_reporting):
                    try:
                        callback.call_args.args[1](state)
                    except RuntimeError:
                        # Like a ctypes callback, an escaped exception is not returned to the caller.
                        return 1
                    if api.runtime.stop_simulation.called:
                        return 0
            return 0

        api.exchange.get_variable_value.side_effect = meter
        api.runtime.run_energyplus.side_effect = run
        row = dict.fromkeys(PATCHES, 0)
        row["xMin"] = 30
        with patch.dict(sys.modules, {"pyenergyplus.api": SimpleNamespace(EnergyPlusAPI=lambda: api)}):
            result = replay(room(), 0, [row, None])
        released = [names[call.args[1]][2] for call in api.exchange.reset_actuator.call_args_list
                    if names[call.args[1]][0] == "Surface"]
        self.assertCountEqual(released, [f"Panel {i}" for i in range(6)])
        return result["steps"]

    def test_native_confirmation(self):
        first, native = self.trial()
        self.assertEqual(first["internalW"], 60)
        self.assertEqual(native["internalW"], 60)
        with self.assertRaisesRegex(ValueError, "native convection"):
            self.trial(stale=True)

    def test_native_film(self):
        with self.assertRaisesRegex(ValueError, "native convection"):
            self.trial(disabled=True)

    def test_warmup_callback_errors(self):
        with self.assertRaisesRegex((RuntimeError, ValueError), "bad warmup flag"):
            self.trial(warmup_error=True)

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
        restored = json.loads(subprocess.check_output(
            [sys.executable, Path(__file__).with_name("energyplus_exchange.py")],
            input=json.dumps({**data, "loads": [None, q, None]}), text=True, timeout=40))["steps"]
        self.assertEqual(restored[:2], [first, hot])
        for surface in restored[2]["faces"].values():
            self.assertGreater(surface["coefficient"], 0)
            self.assertAlmostEqual(surface["toSolidW"], 0)
            self.assertAlmostEqual(surface["toAirW"], 0)

    def test_terminal_rates_refusals(self):
        for bad in ([0], [None, True], [0, 0], [None, None], [None, float("inf")], [None, 1e7]):
            with self.assertRaisesRegex(ValueError, "terminal"):
                prepare(room(), 0, [None, dict.fromkeys(PATCHES, 0)], terminal_loads=bad)

    @unittest.skipUnless(os.getenv("RUN_ENERGYPLUS"), "Set RUN_ENERGYPLUS with EnergyPlus 26.1 on PYTHONPATH")
    def test_actual_terminal_exchange(self):
        q = dict.fromkeys(PATCHES, 0)
        q["xMin"] = 12
        data = dict(model=room(), start=2, loads=[q, q, None], terminalLoads=[30, -30, None])

        def run(request):
            return json.loads(subprocess.check_output(
                [sys.executable, Path(__file__).with_name("energyplus_exchange.py")],
                input=json.dumps(request), text=True, timeout=40))["steps"]

        hot, cold, restored = run(data)
        control = run({**data, "terminalLoads": [0, 0, None]})
        self.assertGreater(hot["airK"], control[0]["airK"])
        for step, watts in [(hot, 30), (cold, -30), (restored, 0)]:
            self.assertAlmostEqual(step["terminalW"], watts)
            self.assertAlmostEqual(step["internalW"], 60)
        self.assertEqual(hot["faces"]["xMin"]["toAirW"], 12)
