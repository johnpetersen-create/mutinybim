# Curved electrified high-speed railway corridor demo

One synthetic 360 m curved 25 kV AC railway corridor built clean (zero findings), followed by one check scenario at a time for each of the four `rail.*` lint rules — including a cross-discipline overbridge pier fouling the UIC GC kinematic structure gauge.

## The baseline corridor

- **Alignment (`rail-al-up`):** 120 m tangent -> 120 m clothoid -> 120 m circular arc (`R = 2500 m`), `+0.4%` vertical grade, and Bloss cant transition to `95 mm`.
- **Track & S&C:** 360 m ballasted `UIC60` Up Main corridor (`200 km/h`, `I = 93.8 mm <= 110 mm`) and `1:18.5` right-hand simple turnout `PTS-421`.
- **Electrification (25 kV AC):** Four single OLE masts (`OLE-42/01`..`OLE-42/04`) at `+3.2 m` lateral offset and a staggered contact/catenary wire span (`5080 mm` height, `±200 mm` stagger).
- **Signaling & clearance:** Two ETCS Level 2 balise groups (`BG-4210`, `BG-4220`), lineside signal `SIG-4230`, and a `UIC_GC` kinematic clearance envelope.

Built clean, the corridor raises zero lint findings.

## Check scenarios (one defect at a time)

| # | Scenario | Rule caught |
| --- | --- | --- |
| 1 | Overbridge pier placed `1.2 m` from track centreline, fouling the UIC GC envelope | `rail.kinematic_clearance` (error) |
| 2 | Track corridor speeds up to `280 km/h` on `R = 2500 m` with `95 mm` cant (`I = 275 mm > 110 mm`) | `rail.cant_deficiency` (error) |
| 3 | 25 kV OLE wire span has `±420 mm` stagger (> `±300 mm` pantograph limit) | `rail.ole_stagger_height` (error) |
| 4 | ETCS balise requires ISO 19650 asset data with a malformed Uniclass 2015 code | `rail.uniclass_asset_data` (error) |

## Run it

From the repository root (after `npm ci`):

```bash
node node_modules/tsx/dist/cli.mjs packages/bim-pack-rail/examples/run-demo.ts
```

Pass `--out <folder>` to also write `rail-corridor-demo.model.json` and `rail-corridor-demo.ifc` (IFC 4.3 `IfcRailway`):

```bash
node node_modules/tsx/dist/cli.mjs packages/bim-pack-rail/examples/run-demo.ts --out mutinybim-examples
```

## What this is and isn't

All geometry, speeds, and clearance envelopes are synthetic demonstration values. Have the project’s railway engineer verify speeds, cant and clearance limits against the infrastructure manager’s requirements before design, permitting or construction.
