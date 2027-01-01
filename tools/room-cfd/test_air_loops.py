# SPDX-License-Identifier: Apache-2.0
"""Independent HVAC-iteration and system-step mass balance controls."""
import unittest

from air_loops import AirLoopBalanceError, LoopMeter


def readings():
    # This handler serves two zones. The selected room receives a quarter
    # of the airflow. Use disjoint readings for every conservation check.
    branch = {
        "supply": 0.005, "return": 0.005, "loop": 0.02, "loopReturn": 0.02,
        "branch0": 0.005, "branch1": 0.015, "back0": 0.005, "back1": 0.015,
        "outside": 0.002, "intake": 0.002, "relief": 0.002,
        "supplyT": 14, "returnT": 22, "outsideT": 25, "heating": 0,
        "cooling": 40, "economizer": 0, "reheat": 0, "damper": 0.25,
    }
    return {"delivery": -40, **{(0, key): value for key, value in branch.items()}}


def observe(meter, *outlets):
    for outlet in outlets:
        meter.observe({(0, "loop"): outlet}.__getitem__)


class AirLoopTest(unittest.TestCase):
    def test_native_iteration_is_separate_from_the_system_clock(self):
        values = readings()
        meter = LoopMeter(0, values)
        # Startup and prior guesses cannot be averaged into the report.
        observe(meter, 0, 0.08, 0.01993, 0.02)
        meter.sample(60, 60, values.__getitem__)
        result = meter.finish({"airLoops": [{}], "zone": "room"}, 60)
        self.assertEqual(result["systemSteps"], 1)
        self.assertEqual(result["airLoops"][0]["loopKgS"], 0.02)
        self.assertAlmostEqual(result["airLoops"][0]["roomOutdoorKgS"], 0.0005)
        # A second sample needs its own complete iteration history.
        observe(meter, 0.02, 0.02, 0.02)
        with self.assertRaises(AirLoopBalanceError):
            meter.sample(120, 60, values.__getitem__)

    def test_unsettled_outlet_despite_balanced_final_nodes(self):
        values = readings()
        meter = LoopMeter(0, values)
        observe(meter, 0, 0.08, 0.01990, 0.01993)
        with self.assertRaises(AirLoopBalanceError):
            meter.sample(60, 60, values.__getitem__)

    def test_settled_outlet_cannot_hide_an_unbalanced_system(self):
        for key, flow in [("loop", 0.01993), ("return", 0.00499), ("relief", 0.00199),
                          ("intake", 0.00201), ("back1", 0.01499), ("loopReturn", 0.01999)]:
            with self.subTest(key=key):
                values = readings()
                values[0, key] = flow
                meter = LoopMeter(0, values)
                observe(meter, 0, 0.08, 0.02001, values[0, "loop"])
                with self.assertRaises(AirLoopBalanceError):
                    meter.sample(60, 60, values.__getitem__)
