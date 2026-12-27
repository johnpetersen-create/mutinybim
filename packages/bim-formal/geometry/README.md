# Exact room coverage reference

This optional, off-path tool measures one flat slab outline against the rooms you supply. It uses exact rational numbers and does not change a MutinyBIM model. It is an independent way to check experiments with room-coverage code, not a second production geometry engine.

## Measure the worked example

From the repository root:

```sh
node packages/bim-formal/geometry/check.mjs packages/bim-formal/geometry/example.json
```

The example is a concave slab with a square opening and two rooms, one with a diagonal edge. Its floor area is 38 m², of which 33.5 m² is covered, 4.5 m² is unclaimed, and 18.5 m² is covered by more than one room. Overlap is part of the covered area. A triple overlap counts once. Touching only along an edge has zero overlap. All machine results are tagged **mm2** with an exact number string.

The input is JSON with `unit: "mm"`, one `slab`, and `rooms`. Shapes have `outer` and optional `holes` lists. Each ring is a list of coordinate pairs and each room has a unique `id`. Don't repeat the first vertex. Use strings for decimals or fractions, such as `"0.25"` or `"1/4"`. Safe integer coordinates can be JSON numbers. Rings can use either winding order.

The oracle partitions the slab's bounding rectangle by all supporting lines of the supplied edges. Within each convex cell, membership in every ring is constant. An exact interior sample labels the cell and the rational shoelace sum gives its area. This differs from the review branch's vertical sweep. The result also checks that the covered and unclaimed areas sum to the slab area, independently computed from the outer ring minus holes.

The reference accepts at most 16 rooms, 128 total edges, and 8,192 cells. Intersecting rings, repeated vertices, zero-area rings, and holes that touch or nest within a single outline return `not_checked` with no partial totals. Separately supplied room outlines may intersect each other. Curves, elevations, slopes, and room finding are outside scope. Exit 2 means no usable measurement, not a zero result. This checks expressly supplied footprint coverage only, not a building-code requirement or a clash.

## Check the reference and the proof

```sh
node --test packages/bim-formal/geometry/room-coverage.test.mjs
cd packages/bim-formal/geometry
lean Polygon.lean
```

Node 22 or newer and the optional [Lean 4.34.0 toolchain](https://github.com/leanprover/lean4/releases/tag/v4.34.0) are sufficient. Elan reads the pinned `lean-toolchain` in this folder. No production or npm dependency is added. Only the toolchain's standard library is needed.

`signedDoubleArea_advanceN` proves that moving the start of a cyclic vertex list any number of times does not change the sum of its rational directed edge determinants. The exact JS oracle uses the same sum and the tests check this correspondence on a fractional example. The Lean proof is not a proof of the JS implementation, area classification, or MutinyBIM floating-point clipping. The proof prints its transitive axioms for audit.

## Compare real MutinyBIM code and write an evidence packet

From the repository root, use a fresh destination outside the tracked sources:

```sh
node packages/bim-formal/geometry/verify.mjs /path/to/geometry-evidence
```

The default command runs the oracle tests, compares actual kernel signed-area and clipping primitives, and checks the Lean theorem. It emits `geometry-evidence.json` with source revision, scopes and output hashes for the parent verification report. It does not need test packages installed. It requires the retained geometry sources to be committed so the packet's revision identifies them.

Optional flags `--rectangle /path/to/rectangular-checkout` and `--diagonal /path/to/diagonal-checkout` exercise the real `floorRoomCoverage` function on review branches that have it. Run `npm ci` in those checkouts first. The review runs used [rectangular coverage](https://github.com/permitzip/mutinybim/pull/383) at `856154e5` and [diagonal coverage](https://github.com/ReverseZoom2151/mutinybim/pull/46) at `cce2bde6`. The latter was tested on a concave slab with a hole, a fractional crossing, separate diagonals, and the rectangular control. Rooms with their own holes are checked by the reference only. The optional JSON outputs pin the actual checkout revisions and state the floating-point comparison tolerance. Main's primitive comparisons don't claim that the full room-coverage feature is part of that checkout.

## Exact orientation and closed segment intersection (#52)

`segment-reference.mjs` exposes two more off-path predicates using the same rational arithmetic. Give every point as `[x, y]` in a common coordinate system. Coordinates may be safe integer numbers or exact decimal or fraction strings. Inexact numeric decimals and malformed points are rejected.

- `orientation(a, b, c)` returns `1` for left, `-1` for right, and `0` for a collinear point or a zero-length first edge.
- `segmentIntersection(a, b, c, d)` returns `disjoint`, `touch`, `cross`, or `overlap`. Both segments include their endpoints, and a zero-length segment is a point. Contact coordinates are reduced rational strings. An overlap is returned in a canonical order that does not change if the endpoints or the segments are swapped.

For example, `segmentIntersection([0, 0], [3, 3], [0, 3], [3, 0])` returns `{ kind: "cross", at: ["3/2", "3/2"] }`.

Run the reference checks from the repository root:

```sh
node --test packages/bim-formal/geometry/segment-reference.test.mjs
```

With the normal `npm ci` dependencies installed, compare with the kernel's vector cross product and drafting-line intersections:

```sh
node --import tsx --test packages/bim-formal/geometry/segment-kernel-conformance.test.mjs
```

The comparison checks ordinary crossings and endpoint hits for agreement. It also exposes two boundaries of that agreement: a near-collinear orientation whose floating-point determinant rounds to zero, and cases where drafting intentionally excludes collinear overlap or a very shallow crossing. The reference does not snap, pad, or apply a drafting tolerance. It checks planar input coordinates only, not arcs, 3D geometry, or the physical accuracy of a model. No kernel behavior changes.
