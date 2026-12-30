# `@permitzip/bim-pack-fire-sprinkler`

Standalone, opt-in MutinyBIM add-on for fire sprinkler layout and NFPA 13 coordination, built strictly through `@permitzip/bim-pack/runtime` with zero kernel edits.

## What it provides

1. **Sprinkler heads (`fire_sprinkler.head`)**: typed part types, 3D geometry, 2D plan symbols, and parameters for orientation (`pendent`, `upright`, `sidewall`, `concealed`), K-factor (`K-5.6`, `K-8.0`, `K-11.2`, `K-14.0`, ESFR), temperature rating and class (`155 °F` ordinary, `200 °F` intermediate, `286 °F` high, `360 °F` extra high), response type (`standard`, `quick`, `esfr`), coverage type (`standard`, `extended`), and listed spacing/area limits.
2. **Branch lines and mains on the shared pipe network**: adds `fire_sprinkler.preaction` (`FPP`) and `fire_sprinkler.deluge` (`FPX`) alongside the first-party `fire_protection_wet` (`FP`) and `fire_protection_dry` (`FPD`) services, plus pipe role metadata (`branch_line`, `cross_main`, `feed_main`, `riser`, `armover`), Hazen-Williams C-factor, connectivity tracing, and pipe-schedule screening over the kernel's shared `run_segment` / `run_fitting` / `mep_system` graph.
3. **Occupancy hazard classifications per space**: parameters and derived schedule fields on `arch.room` and `gen.space` for NFPA 13 hazard classes (`light`, `ordinary_1`, `ordinary_2`, `extra_1`, `extra_2`, `unprotected_exempt`), ceiling construction (`unobstructed`, `obstructed`), design density, remote area, and maximum spacing/coverage limits.
4. **Spacing and coverage coordination rules (`LINT_RULE_POINT`)**:
   - `fire_sprinkler.max_head_spacing` — NFPA 13 Table 10.2.4.2.1(a)/(b)/(c) & §10.2.4.2
   - `fire_sprinkler.min_head_spacing` — NFPA 13 §10.2.5.4 (6 ft / 1.8 m minimum to prevent cold soldering)
   - `fire_sprinkler.wall_distance` — NFPA 13 §10.2.5.2.1 (max S/2 from wall) & §10.2.5.3.1 (min 4 in. / 102 mm from wall)
   - `fire_sprinkler.max_coverage_area` — NFPA 13 Table 10.2.4.2.1(a)/(b)/(c) (max protection area per sprinkler)
   - `fire_sprinkler.unprotected_space` — NFPA 13 §9.1.1 (classified space with zero sprinklers)
   - `fire_sprinkler.missing_hazard_class` — NFPA 13 §4.3.1 (sprinklered or required space missing hazard classification)
   - `fire_sprinkler.unrated_head` — NFPA 13 §7.2.2, §7.2.5 & §8.2.2 (unrated sprinkler head or non-dry pendent on dry system)
   - `fire_sprinkler.pipe_network_sizing` — NFPA 13 §16.3.9.2 (min 1 in. branch line), Table 23.7.2.2.1 / Table 23.7.3.2.1 (pipe-schedule head count screening), and unconnected head inlets

## Opt in

```bash
MUTINYBIM_OPT_IN_ADDONS=@permitzip/bim-pack-fire-sprinkler npm run mcp
```

Or seed the MutinyBIM Showcase with sheet `FP-620` via `fire_sprinkler.showcase_commands`:

```ts
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { addOnPack } from "@permitzip/bim-pack-fire-sprinkler";

const model = createShowcaseDemoModel("fire-sprinkler-showcase", { optIn: [addOnPack] });
```

## Script reads

| Read | Input | Output |
| --- | --- | --- |
| `fire_sprinkler.hazard_summary` | `{ levelId? }` | Per-room/space hazard classifications, NFPA 13 limits, head counts, and design demand screening |
| `fire_sprinkler.head_schedule` | `{ levelId?, systemId? }` | Sprinkler head schedule with K-factor, temperature, response, minimum discharge, room, and connected pipe |
| `fire_sprinkler.network_summary` | `{ systemId? }` | Connected fire sprinkler systems, mains, branch lines, downstream head counts, and unconnected heads |
| `fire_sprinkler.coverage_report` | `{ levelId? }` | Per-room spacing, wall-distance, area-per-head, and coverage diagnostics citing NFPA 13 sections |
| `fire_sprinkler.showcase_commands` | `{ levelId, idPrefix?, origin? }` | `{ commands }` — builds synthetic sheet `FP-620` with classified rooms, connected mains/branch lines, and rated heads |

## Interpreting the reports

An engineering space follows the modeled rooms. A room with no heads remains
visible even if another room in its group has extra heads. Include levels,
rooms, spaces, parts and part types in BIMScript reads. For the network and
head schedule also include MEP systems, run segments and run fittings.

For each complete rectangular standard-spray array, `coverage_report.gridAreas`
(on each room row) gives the protection area **S × L**. Each span uses the
larger adjacent spacing or twice the end-wall distance. In a 20 × 10 ft
room with heads at 4 and 13 ft along the centerline, the room average is
100 ft² per head, but the end head covers 14 × 10 = 140 ft². At 0.15 gpm/ft²
it needs 21 gpm. A K-5.6 head needs (21 / 5.6)² = 14.06 psi there. The report
honors a higher minimum pressure. This is the demand at the head, before
friction, elevation changes and simultaneous demand on the supply.

The standard spacing screen uses [upright, pendent and sidewall criteria](https://blog.qrfs.com/214-maximum-and-minimum-sprinkler-distance-rules-part-1-standard-spray-fire-sprinklers/)
and checks [extended coverage](https://blog.qrfs.com/380-sprinkler-head-spacing-extended-coverage-fire-sprinklers-part-1/)
against entered listings. Verify baffles, small-room exceptions, obstructions
and nonstandard layouts separately. For new-system demand, see the
[2022 density and design-area change](https://blog.qrfs.com/479-fire-sprinkler-hydraulic-calculations-what-happened-to-density-area-curves/).
For looped pipework the flow split needs hydraulic analysis. The report
shows the connected heads and leaves the downstream count unset. It never
uses a steel schedule to size copper or CPVC.

> Screening check only. Built-in NFPA 13 (2022) standard-spray defaults and pipe-schedule tables do not replace project hydraulic calculations, obstruction rules, or manufacturer listing sheets. Compare all selections against the governing edition of NFPA 13 and the manufacturer's listing data.
