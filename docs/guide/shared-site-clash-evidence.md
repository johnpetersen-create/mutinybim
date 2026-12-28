# Inspect clashes across two saved site frames

`mutiny site-clashes` compares selected native bodies from two saved model
snapshots. It reopens only the two exact files you select. Both must declare
the same saved projected CRS, horizontal and vertical datums, and units at
scale 1. The check uses their saved origins and true north to express both
sets of geometry in the first model's local millimetres. It does not reproject
or verify that a survey was accurate.

```sh
mutiny site-clashes architecture.model.json structure.model.json \
  --first-sha256 "$ARCH_SOURCE_DIGEST" --second-sha256 "$STRUCT_SOURCE_DIGEST" \
  --first-ids wall-a,wall-b --second-ids beam-a,wall-c --search-mm 100 --json
```

Give each file's saved byte hash as `sha256:<lowercase hex>`. The selected
element IDs are scoped to their source model. The same ID can occur in two
different models. The report names both model IDs, native revisions, and exact
file hashes.

The report distinguishes three levels of evidence:

- **Native solids** for supported plain walls, straight, level rectangular
  ducts, round pipes and ducts, saved framing parts, trusses, and components
  whose class gives every piece at a known section, such as wood framing. A
  round run is measured as a many-sided prism round it. These can report measured overlap depth or the nearest
  gap inside the selected search distance.
- **Bounds only** for other supported bounds, including walls with openings.
  Their proximity is a candidate for review, not a clash finding.
- **Unavailable** when the selected body is missing or cannot be read.

Name a wood wall, floor or roof framing set by its own id and each member it
works out is measured. The report gives the set's id, not the member's. An
I-joist is measured as an I where its hole rows state the flange depth and web
thickness, and as the block round it where they don't. A set saved as parts is
measured by those parts. Each source says how close its solids are:
`approximate_solids` marks one that isn't exact, and `approximation` says why.

Each file is read as it was saved, and its hash has to match. If a model has
changed since, export it again and compare again: nothing here follows a link.

The search covers only the named elements and distance. No result, including
an empty candidate list, is a clearance certificate. The command never
changes the model, opens its linked files, or adds an issue.

Use --section-z-mm to label which source bounds reach a horizontal plane in
the first model's local frame. The report retains the complete candidate list
and measurements. This view does not clip bodies or prove solid intersection
at that elevation. Source bounds and omission reasons are included alongside
the versioned element IDs for locating an observation.
