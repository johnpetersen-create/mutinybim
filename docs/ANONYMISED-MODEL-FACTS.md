# Anonymised Model Facts (Local Preview)

> **Status:** First slice (Part of #2299) — strictly local, read-only preview.
> MutinyBIM **never** uploads, transmits, or shares anonymised model facts automatically.

## Purpose

Design teams and researchers often want coarse, aggregate building benchmarks (for example, typical assembly counts or energy intensity bands by building typology, size class, and macro-region) without exposing client identities, floor plans, project locations, or commercial data.

`documents.anonymisedFacts(ctx, options?)` generates a deterministic, strictly anonymised **model fact sheet** locally on the user's machine so a person can inspect the exact JSON output, verify every withheld category, and review any re-identification refusal before any future human-initiated export or publication step exists.

## Non-Goals (This Slice)

- **No network transmission or telemetry:** Generating a fact sheet is a pure local read. Nothing leaves the process, model, or machine.
- **No automatic collection or opt-out defaults:** Participation is strictly opt-in and initiated explicitly by a human.
- **No model mutation:** Calling `documents.anonymisedFacts` leaves the model, revision, sheets, and notes untouched.
- **No hosted registry or submission API yet:** Future slices that introduce human-initiated export or community precedent pools must reuse this same fail-closed primitive and require explicit per-export human review of the exact JSON and SHA-384 digest.

## Privacy Boundary

### What Is Included (Coarse Bands & Fixed Allowlists Only)

Every value in `facts` comes from either a fixed allowlist or a coarse numeric band. No free-text string authored in the model is ever copied into `facts`.

| Field | Representation | Notes |
| --- | --- | --- |
| `schema` | `"mutinybim-anonymised-facts/1"` | Fixed schema identifier |
| `buildingType` | Fixed allowlist (`office`, `residential`, `multifamily`, `retail`, `warehouse`, `education`, `healthcare`, `civic`, `mixed_use`, `industrial`, `hospitality`, `other`, or `unspecified`) | Explicit option or coarse mapping from modeled occupancy/use tags; unrecognised tags never pass through |
| `region` | Fixed macro-region allowlist (`US-Northeast`, `US-Midwest`, `US-South`, `US-West`, `EU-North`, `EU-Central`, `EU-South`, `UK`, `CA`, `AU`, `APAC`) or `null` | Never inferred from site address, parcel, or CRS |
| `grossAreaBand` | Coarse area band (`<250_m2`, `250_to_1000_m2`, `1000_to_5000_m2`, `5000_to_15000_m2`, `15000_to_50000_m2`, `>=50000_m2`) | Derived from live measured floor slabs; exact area is withheld |
| `areaByUseBands` | Map of coarse allowlisted use category (`office`, `residential`, …, `other`, `untagged`) → coarse area band | Custom/free-text occupancy labels are collapsed into `other` |
| `storeyBand` | Coarse storey band (`1`, `2_to_3`, `4_to_6`, `7_to_12`, `13_to_19`, `>=20`) | Counts occupied building-story levels (excluding reference datums) |
| `assemblyTypeCountBand` | Coarse count band (`0`, `1_to_9`, `10_to_49`, `50_to_199`, `200_to_999`, `1000_to_4999`, `>=5000`) | Total distinct modeled assembly/type definitions |
| `assemblyCountsByCategory` | Map of neutral coarse assembly category → coarse count band | Type names, family names, and layer set names are withheld |
| `elementCountBandsByClass` | Map of neutral coarse physical element class → coarse count band | Document/record/note/workflow kinds are excluded; non-standard kinds collapse into `other_physical` |
| `siteEuiBand` | Coarse EUI band in `kWh/m²·yr` (`<50_kwh_m2_yr`, `50_to_100_kwh_m2_yr`, `100_to_150_kwh_m2_yr`, `150_to_250_kwh_m2_yr`, `250_to_400_kwh_m2_yr`, `>=400_kwh_m2_yr`) or `null` | Optional caller-supplied value (`Measure` or `kWh/m²·yr` number) or latest current recorded energy run; never runs a simulation |
| `findingsSummary` *(optional)* | `{ error, warning, info }` each as a coarse count band | Included only when `includeFindingsSummary: true`; never includes element IDs, rule lists, or messages |

### What Is Strictly Withheld

Every report returns a `withheld` array documenting every excluded category:

1. **`geometry_and_coordinates`** — Zero 2D/3D geometry, outlines, polylines, meshes, bounding boxes, coordinates, or elevations.
2. **`names_and_identities`** — Zero project, model, client, author, firm, level, space, room, sheet, view, assembly, or element names.
3. **`site_location_and_crs`** — Zero street addresses, postal/ZIP codes, city/county names, parcels, georeferencing, survey benchmarks, or coordinate reference systems.
4. **`identifiers_and_links`** — Zero model IDs, revision numbers, element IDs, IFC GlobalIds, file digests, cut-sheet URLs, or external links.
5. **`free_text_and_notes`** — Zero public notes, private notes, markup text, questions, descriptions, custom parameters, or raw unallowlisted occupancy labels.
6. **`pricing_and_cost_books`** — Zero unit costs, cost books, estimates, budgets, procurement records, or financial figures.
7. **`exact_quantities`** — Zero exact unbanded floor areas, storey counts, element counts, assembly counts, finding counts, or exact EUI figures.

## Re-Identification Risk Check (Fail-Closed)

Coarse attributes can still single out a landmark or rare project when combined. `documents.anonymisedFacts` runs a fail-closed risk check before emitting any payload:

- **Stub or empty models:** Refused when measurable gross floor area is `0` or physical element count is below `5`.
- **Specific or non-allowlisted `region`:** Refused whenever `region` is not `null` and not in the fixed macro-region allowlist (including street addresses, postal/ZIP codes, coordinates, or city/state strings). The rejected string is **never echoed** in `refusalReasons`.
- **Non-allowlisted `buildingType`:** Refused whenever `buildingType` is outside the fixed typology allowlist, preventing project names from entering via typology. The rejected string is **never echoed** in `refusalReasons`.
- **Megaproject + region:** Refused when gross floor area is `>= 50,000 m²` and a `region` is provided.
- **High-rise + region:** Refused when building storeys are `>= 20` and a `region` is provided.
- **Supertall:** Refused when building storeys are `>= 40`, even without a `region`.
- **Rare specialty building + region:** Refused when `buildingType` is `healthcare` or `civic`, gross floor area is `>= 10,000 m²`, and a `region` is provided.

When any rule triggers:

- `reidentificationRisk` is `"refused"`.
- `refusalReasons` lists every rule that fired in plain language (with no leaked inputs or model identifiers).
- `facts`, `json`, and `digest` are all `null` — the tool never emits a partial or unsafe fact sheet.

## Local Preview & Verification Workflow

1. Run a read-only script with `reads: { all: true }` calling `documents.anonymisedFacts(ctx, { region, buildingType, siteEui, includeFindingsSummary })`. Partial or area-filtered slices are refused because they would distort size, storey, and rarity checks.
2. Inspect `reidentificationRisk`, `refusalReasons`, `withheld`, and the full canonical pretty-printed `json`.
3. Record `digest` (`sha384:<hex>` of the exact UTF-8 bytes of `json`) as the verifiable fingerprint of the reviewed payload.

## Governance, Open Licensing & Withdrawal Notes (Future Slices)

Before any future slice adds human-initiated export or publication to an open precedent dataset, it must satisfy these governance requirements:

- **Explicit human review per export:** Any export or submission path must present the exact `json`, `withheld` list, and `sha384:` `digest` to the person and require an explicit confirmation tied to that digest.
- **Clear open licensing:** Published anonymised fact records should carry an unambiguous open dedication (such as `CC0-1.0`) confirmed by an authorized representative of the contributing organization, so downstream benchmarking corpora remain legally clear.
- **Withdrawal and its honest limits:** Because anonymised facts intentionally contain no model ID, account ID, or project identifier, any future submission receipt should rely on the contributor retaining the record's `sha384:` digest (and any server-issued withdrawal token) to request removal from a hosted index. Documentation must state honestly that once a bulk open dataset snapshot is downloaded by third parties, withdrawal removes the record from future snapshots and active indexes but cannot recall copies already distributed.
- **K-anonymity at publication time:** Any hosted precedent dataset should withhold small-cell aggregates (for example, publishing a typology × region × area-band cohort only once at least `k` distinct contributions exist in that cell) as a second layer of defense beyond this local fail-closed check.
