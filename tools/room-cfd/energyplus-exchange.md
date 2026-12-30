# Replaying EnergyPlus zone intervals

Run in a disposable, isolated host with the approved engine and a trusted passive-zone epJSON export. Use EnergyPlus 26.1.0 as pinned by the thermal worker. Put its installation directory on PYTHONPATH. The script must run in a fresh process per trial. The caller owns the deadline, input size limits, weather file and approval. Never forward project-supplied file paths. This is an internal adapter for #894.

From tools/room-cfd run `RUN_ENERGYPLUS=1 python -B -m unittest test_energyplus_exchange.py`. The synthetic occupied room checks a native interval, then +30 W and −30 W on one face. An independent zero-flux replay tests that the hot wall actually cools and the zone warms.

Send `energyplus_exchange.py` a JSON object on stdin with a model, a zero-based start index and a loads array. Without a host weather argument the driver runs design days. An optional EPW argument selects annual weather. Each entry is either null for native convection or six average rates in watts keyed by xMin through zMax. Use one environment per window. Supply all previously accepted loads before the candidate. Identical prefixes reproduce the same start state. Never accept a partial run.

The EnergyPlus 26.1 [runtime API](https://energyplus.readthedocs.io/en/latest/runtime.html) invokes the hook before zone heat balance initialization. The surface actuator disables the inside film once. SurfaceProperty:HeatBalanceSourceTerm receives −Q/A and a fuel-free, entirely convective OtherEquipment receives +Q via signed Schedule:Constant overrides. The latter is an internal transfer. Exclude it from external gains. End-of-zone reads verify both schedules took effect and native convection was zero. A positive native inside-face convection gain means heat **into** the solid, so the baseline reverses that sign. Warmup and the parent input remain untouched.

Only one sealed, unmultiplied world-coordinate box is supported. Reject windows, other commands, controls and external schedules. A missing handle, unsupported input or mismatch with the requested loads invalidates the trial. This adapter alone cannot establish coupled convergence.
