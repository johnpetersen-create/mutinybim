# Review ordered saved design variants

Use `readOrderedVariantPrefix` from `@permitzip/bim-sync` when the owner has specified an order, such as a tender that allows deduct A first, then B, then C. The caller still chooses the candidate. A, A + B, A + B + C and no deductions are the only legal prefixes. B alone, A + C and B + A are rejected before asking the server.

1. Save a named base. Model each deduction in its own copy, branching from the exact previous named revision. Save a named head for every candidate copy. Keep the base unchanged.
2. Give the helper the already admitted native readers on the same host and model family. An open root or previous copy does not give access to a private next copy. Only the base and selected prefix are queried.
3. Pass the original order and the list currently chosen for review. The result verifies the named version IDs, revision pin, selected copy's exact parent and previous revision. The selected copy must still be at its named revision. This prevents a historic version from being assigned newer parent metadata after a rebase. A historical base is fine if it remains named and the first candidate was copied from exactly that revision.

```ts
const receipt = await readOrderedVariantPrefix(readers, {
  modelId: "terminal-study",
  base: { lineageId: "main", versionId: "named-base", revision: 14 },
  order: [
    { id: "deduct-a", saved: { lineageId: "case-a", versionId: "named-a", revision: 15 } },
    { id: "deduct-b", saved: { lineageId: "case-b", versionId: "named-b", revision: 16 } },
  ],
  selected: ["deduct-a"],
});
```

This proves the lineage and chosen order at the time of review, not that the modeled changes follow the commercial brief, meet a budget, or are advisable. It returns no element records or private notes and does not create, edit, publish, share, or merge copies. Drafting a deduction can still use the ordinary scripting API and approval path. There is no new core tool.

## Check the sequence with BIMScript

Open the `ordered-variants` example. G-975 compares two independent energy options.
To review those choices in a fixed order, save the base, make and save a glazing
copy, then make and save the heat pump copy from that glazing revision. Replace
the example ids and revisions with the three saved versions. Set
`reads.orderedVariants.selected` to `[]`, `["triple-glazing"]` or
`["triple-glazing", "heat-pump-b"]`. Choosing only the heat pump skips a step.

`branches.orderedVariants(ctx)` returns the verdict and a purpose or reason.
The model host opens just the base and selected copies with the caller's access
and checks again before releasing the report. The caller cannot select a different
project or model through this read. A host without this read returns
`not_reviewed` with reason `unavailable`. Run edits and exports separately.
