# Drawing verification fixtures

Run the opt-in implementation checks with the repo's dependencies installed.

```sh
node --import tsx --test packages/bim-formal/drawings/*.test.mts
```

- **FVR #90, PDF underlay calibration.** PDF.js reads generated two-axis PDF pages with a nonzero CropBox origin and rotations of 0°, 90°, 180° and 270°. The test checks the displayed page coordinates against a hand-derived table, then runs the actual `calibrate_underlay` commit and editor linework transforms. The independently known horizontal and vertical spans must agree, at both a two-point distance and a 1:50 stated scale. Refusals include coincident points. A wrong-rotation control keeps the exact length but fails the axis check.
- **FVR #93, schedule reconciliation.** The real sheet writer prints a native filtered schedule. An independent raw-record projection supplies the sorted marks, load values and total, which are compared to the cells read from the generated PDF bytes. The control queries two revisions after one selected load changes and shows that stale totals and an excluded row cannot pass.

These are synthetic fixture tests, not a proof of all PDF readers, hosted underlay providers, browser pointer picking, or schedule profiles. They do not change production code, add dependencies, or run in the default Jest suite.
