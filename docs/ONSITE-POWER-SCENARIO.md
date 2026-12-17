# On-site power scenario evidence

`electrical.powerScenario` is a saved-revision report for preliminary coordination. Describe PV strings, AC and DC inverter sides, storage, generators, transfer interfaces, grid and loads in the stated normal, backup or island modes. Declare links from a pinned interface drawing. A referenced link means the selected types, directions and source pointers agree. It is not approval, physical modeled connectivity, an operating sequence, or confirmation that an installation can carry a load.

Point at the named native equipment or connectors when known. A reference-only component can be audited without inventing a native part. Roof/module information names a modeled roof and a separate pinned record of its module area and conditions. Battery energy in kWh and continuous power in kW are separate typed inputs, and neither is derived from the other.

Supply a named calendar-year energy scenario with monthly production or consumption quantities and the saved source pointer. Missing, invalid or stale month values remain null, rather than being silently filled with zero. These are supplied assumptions, not simulated production, a guaranteed yield, or a commissioning result.

Run `npm run example -- power-scenario --showcase` for the worked missing-evidence example. The report makes no model edits and does not size, configure or operate equipment.

## Compare a selected load across two declared variants

Use `electrical.comparePowerVariants` on a saved model. Both variants use the
same named device, source and load port basis. Each variant gives its
operating mode, allowed sources for each load, declared connections and
separate document-pinned transfers between device ports. Nothing conducts
merely because two ports belong to the same part.

The report walks the declared paths, discards edges from other modes, and
separates a permitted evidence-backed path, a path blocked by unresolved
evidence and a prohibited path declared in the recipe. A prohibited path
is reported even if a separate permitted path is present. If a link is
blocked by the existing evidence rules, the witness says which step failed.
A missing declared path does not prove a disconnected physical installation.

The worked `power-variant-paths` example uses a synthetic source pin and the
Showcase load. Without that matching saved source the path stays unresolved.
No circuit, equipment rating, electrical behavior, capacity, switching
sequence, or regulatory compliance is inferred. No model changes are made.
