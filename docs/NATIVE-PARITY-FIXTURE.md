# Check parity on a fixed native model

Run `npx jest packages/bim-bench/__tests__/native-drafting-parity.test.ts --runInBand`.
The fixture starts all three paths from the same synthetic detail view. It
asks the editor's drafting command builder for a line, runs the worked script
in the local script runner, and checks, previews and applies the same script
through the local MCP server.

The line must land under the same ID with the same owner, kind and two
coordinates. The preview must not save anything, existing records must be
unchanged, and only the server apply advances its revision. An independent
expected result means three matching no-ops cannot pass.

This tests one native operation, not a collection of model scores, a browser
input event, foreign IFC fidelity or full editor equivalence. No model API
key, provider call or scored agent trial is involved.
