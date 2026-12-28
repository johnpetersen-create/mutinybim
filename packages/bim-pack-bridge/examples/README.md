# Curved 3-span viaduct demo

One synthetic 120 m curved viaduct built clean (zero findings), followed by one check scenario at a time for each of the seven `bridge.*` lint rules.

## The baseline viaduct

- **Alignment (`brg-al-main`):** 40 m tangent -> 40 m clothoid -> 40 m circular arc (`R = 800 m`), parabolic vertical crest at `+10 m`, and Bloss cant transition to `75 mm`.
- **Superstructure:** Span 1 & Span 3 haunched precast hollow box girders (`C50/60`) and Span 2 double-composite weathering-steel + concrete girder (`S355J2W` + `C50/60`).
- **Substructure & foundations:** Abutments `A0`/`A3`, battered piers `P1`/`P2`, and four Ø1500 mm bored piles (`P1-01`..`P2-02`) socketed 4.1–4.5 m into rockhead at `-18 m`.
- **Bearings & post-tensioning:** Four pot bearings (`fixed`, `transverse_guided`, `longitudinal_guided` with `+15 mm` preset, `free`) and two draped 19-strand `Y1860S7` tendons (`T1-A`, `T3-A`).

Built clean, the viaduct raises zero lint findings.

## Check scenarios (one defect at a time)

| # | Scenario | Rule caught |
| --- | --- | --- |
| 1 | Pile `P1-01` driven short (`1.5 m` rock socket vs `4.0 m` required) | `bridge.pile_rock_socket` (error) |
| 2 | Fixed bearing `BRG-P1-W` given a `+25 mm` temperature preset offset | `bridge.bearing_seating_level` (error) |
| 3 | Tendon `T-DEMO-01` fillet bend radius `1800 mm` < `5000 mm` minimum | `bridge.tendon_min_radius` (error) |
| 4 | Approach deck soffit headroom `4500 mm` < `5500 mm` required clearance | `bridge.deck_clearance` (error) |
| 5 | Composite approach span soffit deviates `-350 mm` from design precamber (`±25 mm`) | `bridge.precamber_soffit` (warning) |
| 6 | Pier requires ISO 19650 asset data with a malformed Uniclass 2015 code | `bridge.uniclass_asset_data` (error) |
| 7 | Tendon `T-DEMO-02` has an estimated radius of `4250 mm` through three stations, below the `5000 mm` minimum | `bridge.tendon_curvature` (warning) |

## Run it

From the repository root (after `npm ci`):

```bash
node node_modules/tsx/dist/cli.mjs packages/bim-pack-bridge/examples/run-demo.ts
```

Pass `--out <folder>` to also write `bridge-viaduct-demo.model.json` and `bridge-viaduct-demo.ifc` (IFC 4.3 `IfcBridge`):

```bash
node node_modules/tsx/dist/cli.mjs packages/bim-pack-bridge/examples/run-demo.ts --out mutinybim-examples
```

## What this is and isn't

All geometry, loads, and limits are synthetic demonstration values. Have the project’s structural and geotechnical engineers verify the loads, bearing reactions and rock data before using a result for design, permitting, bidding or construction.
