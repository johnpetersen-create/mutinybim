# MutinyBench v3.4 two-case bank

This opt-in bank contains RJ-21 and FR-12. It is not a full release and does not change the default v3.3 bank or its recorded results. The rows use the fixed `mutinybench.v34/1` check profile. A saved run keeps that request line, so the ordinary `check` command activates the corresponding checks and never has to run a sidecar script.

- RJ-21 requires the new range and its branch. The checker recomputes the product's gas calculation on both saved model snapshots, compares new errors, and only allows a fourth fitting if it is the directly attached size transition. The existing pipe edits must be at the branch attachment.
- FR-12 asks for waste only. The checker compares the fixture's non-waste links and other fields against the starting model and rejects edits to other run systems.

These are synthetic product checks, not engineering approval. They require evidence. A missing required check cannot become a pass, and the reference gate still exempts only the reference script's raw reply wording.

## Run locally

Use a fresh output directory so no saved run is rewritten. Both agents are built in and make no model API calls.

```sh
npm run mutinybench -- --agent reference --requests tools/mutinybench/requests/v34/requests.jsonl --out .mutinybench/v34-local --run-id reference
npm run mutinybench -- check reference --out .mutinybench/v34-local
npm run mutinybench -- --agent noop --requests tools/mutinybench/requests/v34/requests.jsonl --out .mutinybench/v34-local --run-id noop
npm run mutinybench -- check noop --out .mutinybench/v34-local
```

This bank was developed using the archived RJ-21 and FR-12 contrast pairs. Those are check-validation controls, not held-out performance or revised historical scores.
