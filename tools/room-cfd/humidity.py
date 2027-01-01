# SPDX-License-Identifier: Apache-2.0
"""Meter EnergyPlus zone moisture and apply only the signed aperture latent rate."""
import math


def require(condition, message):
    if not condition:
        raise ValueError(message)


class ZoneHumidity:
    """One vapor balance for the same zone as the reviewed distribution units."""

    def __init__(self, model, zone, live, loads, latent, variables, actuators):
        require(live and live.get("zone") == zone and live.get("airLoops"),
                "Use measured air loop supplies and returns for zone humidity.")
        require(isinstance(latent, list) and len(latent) == len(loads)
                and all(q is None if row is None else
                        type(q) in (float, int) and math.isfinite(q) and abs(q) <= 1e6
                        for q, row in zip(latent, loads)), "Check signed aperture latent rates and clock.")
        require("mbx_vent" in actuators or not any(latent),
                "A signed latent transfer requires an approved opening exchange.")
        self.loops = live["airLoops"]
        self.latent = latent
        model.setdefault("Schedule:Constant", {})["mbx_water"] = {"hourly_value": 0}
        model.setdefault("OtherEquipment", {})["mbx_water"] = {
            "zone_or_zonelist_or_space_or_spacelist_name": zone,
            "schedule_name": "mbx_water", "design_level": 1, "fuel_type": "None",
            "fraction_latent": 1, "fraction_radiant": 0, "fraction_lost": 0}
        actuators["mbx_water"] = ("Schedule:Constant", "Schedule Value", "mbx_water")
        variables.update({
            "zoneRatio": ("Zone Mean Air Humidity Ratio", zone),
            "zoneRH": ("Zone Air Relative Humidity", zone),
            "siteRatio": ("Site Outdoor Air Humidity Ratio", "Environment"),
            "sitePressure": ("Site Outdoor Air Barometric Pressure", "Environment"),
            "latent": ("Zone Total Internal Latent Gain Rate", zone),
            "water": ("Other Equipment Latent Gain Rate", "mbx_water"),
            "waterSensible": ("Other Equipment Convective Heating Rate", "mbx_water"),
        })
        for i, loop in enumerate(self.loops):
            for side in ("supply", "return"):
                # Keep these apart from LoopMeter's indexed, sensible-heat readings.
                variables[side+"Ratio"+str(i)] = ("System Node Humidity Ratio", loop[side+"Node"])

    def begin(self, index, read, apply):
        self.opening = self.latent[index] or 0
        self.elapsed = 0
        self.steps = 0
        self.rows = [{"handlerId": loop["handlerId"], "dryKg": 0.0,
                      "supplyWaterKg": 0.0, "returnWaterKg": 0.0} for loop in self.loops]
        # Always overwrite the preceding interval, even on a native predictor.
        apply("mbx_water", self.opening)

    def sample(self, dt, read):
        require(0 < dt <= 3600 and self.steps < 60, "Check moisture sampling.")
        for i, row in enumerate(self.rows):
            supply = read((i, "supply"))
            out = read((i, "return"))
            require(supply >= 0 and out >= 0 and abs(supply-out) <= 1e-8, "Unbalanced dry air.")
            row["dryKg"] += supply*dt
            for side, mass in [("supply", supply), ("return", out)]:
                ratio = read(side+"Ratio"+str(i))
                require(0 <= ratio <= 0.2, "Check air loop humidity ratio.")
                row[side+"WaterKg"] += mass*ratio*dt
        self.elapsed += dt
        self.steps += 1

    def finish(self, duration, read):
        actual = read("water")
        require(self.steps and abs(self.elapsed-duration) < 1e-6, "Incomplete moisture interval.")
        require(abs(actual-self.opening) < 1e-6 and abs(read("waterSensible")) < 1e-6,
                "Unconfirmed aperture latent source.")
        # The HVAC callback sees the previous return-node state. Preserve
        # its meter but use the corrected zone humidity for the exhaust
        # term in the fully mixed EnergyPlus moisture equation.
        zone_ratio = read("zoneRatio")
        return dict(humidityRatio=zone_ratio, relativeHumidityPct=read("zoneRH"),
                    pressurePa=read("sitePressure"), outdoorHumidityRatio=read("siteRatio"),
                    openingLatentW=actual, internalLatentW=read("latent")-actual,
                    mechanicalWaterKgS=sum(r["supplyWaterKg"]-r["dryKg"]*zone_ratio for r in self.rows)/duration,
                    systemSteps=self.steps, airLoops=self.rows)
