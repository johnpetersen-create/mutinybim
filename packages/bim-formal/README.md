# Formal verification pilots

These are opt-in developer checks. They do not change the editor, add MCP tools, gate a release, grade an agent, or certify a building. Use Station 9 for checks against a known building and MutinyBench for agent evaluations.

This is the bim-formal workspace package. It runs from a MutinyBIM checkout: some checks read the kernel, the editor, the IFC package and the model server's import code from the repository. The old `tools/formal-verification` paths still work through shims. The EnergyPlus and MutinyBench benchmarks stay in [tools/formal-verification/benchmarks](../../tools/formal-verification/benchmarks/README.md).

The package's own tests use `node:test`. Root Jest runs every `*.test.mjs` and `*.test.mts` file here through [`__tests__/node-tests.test.js`](__tests__/node-tests.test.js), so CI runs them with the other packages' tests. That runs no solver, Alloy or Java check: those stay opt-in.

## Relational checks (#4 and #9)

Get the standalone [Alloy 6.2.0 release jar](https://github.com/AlloyTools/org.alloytools.alloy/releases/tag/v6.2.0) and Java 17 or newer. The checkout does not install or include either. The runner checks the release jar's SHA-256 and uses its SAT4J solver. No network is needed for a run.

```text
node packages/bim-formal/run-alloy.mjs --jar path/to/org.alloytools.alloy.dist.jar --out path/to/new-evidence-directory
node packages/bim-formal/report.mjs --json path/to/new-evidence-directory/evidence.json
node --test packages/bim-formal/report.test.mjs
```

The output directory must not already exist. Each model gets a copy of the exact spec that ran, the raw solver receipts, and any satisfying examples. Checks expecting no counterexample are separate from witnesses of reachable behaviors and tests that deliberately weaken a rule. The tool exits nonzero for an unexpected result or a runner error.

- **Opening hosts.** In a pair of finite snapshots, three edit contracts require remaining editable openings to have one active host wall. Cascade deletion removes the dependants, a split may rehost them on either replacement, and an editable import must resolve the host. A linked or refused opening does not count as editable. A separate witness exercises each transition and each deliberately broken version. The model says nothing about where the opening should sit geometrically. Compare `packages/bim-kernel/src/hosting` and `packages/bim-kernel/src/import/rules.ts` for the live code.
- **Sharing.** The model checks listing of model and note data at the editor, history, and assistant projection boundary. Model rights require an owner, direct grant, or team grant scoped to the exact model. A branch relation or linked reference does not itself grant anything. Two hypothetical private-note policies are explicit model inputs, one based on named recipients and one based on the model's organization. A named recipient or organization member still needs model access. The model does **not** make either policy the product default. It checks a single atomic change of grants, not session caches or eventual revocation in deployed code. The separate hosted sharing test in #440 can help validate the model-grant assumption, but does not check note visibility.

## Claim registry and positive controls (#96 and #100)

The twelve pilot claims are registered in [claims.json](claims.json), with stable IDs, responsible product areas, intended code boundaries, and expected methods. Each listed assertion has a positive witness requirement. The registry rejects duplicate IDs, missing scope and boundaries, and an assertion with no witness definition. A named owner is the responsible area for review, not an assignment.

The reporter checks the witness artifact bytes after checking their declared hashes. A bounded Alloy assertion needs a satisfying run from the same model, packet, and scope. A TLC witness needs the corresponding reached predicate and matching model and configuration, apart from the checked invariants. Test and fixture assertions need their named positive outcomes, such as a parsed replay, an executed TAP subtest, or a passing IDS case with at least one applicable occurrence. Passing mutation controls are not witnesses. The sharing model includes explicit nonempty witnesses for isolation of branch and linked references, and for identical visible results on two surfaces.

A missing, skipped, empty, or mismatched witness leaves the registered assertion **not checked**. The report lists the missing controls. The original sharing packet predates two witnesses and must be replaced with a fresh Alloy packet to pass the stricter report. A positive control makes the claim non-vacuous in the checked scope. It does not authenticate the producer or broaden that scope.
## Evidence report (#11)

Supply any number of `mutinybim-verification/v1` JSON packets from actual runs. Each packet names the source Git revision and contains one or more check rows. It may be from a different branch than another packet. The reporter records the full revision, packet digest, declared scope and assumptions, and the name and version of the verifier. It also checks the SHA-256 of every attached artifact against the bytes in the packet directory. Use fail or not checked if a verifier did not establish the claim. An artifact hash is not a signature and the reporter does not interpret arbitrary tool output as a proof.

```json
{
  "format": "mutinybim-verification/v1",
  "sourceRevision": "0123456789abcdef0123456789abcdef01234567",
  "checks": [{
    "item": 4,
    "id": "DeleteKeepsHosts",
    "method": "model-checked",
    "role": "assertion",
    "outcome": "pass",
    "scope": "Two snapshots, at most five walls and five openings per top-level scope.",
    "assumptions": ["One edit and no geometry in this model."],
    "tool": { "name": "Alloy / SAT4J", "version": "6.2.0" },
    "artifacts": [{
      "path": "relationships/DeleteKeepsHosts/receipt.json",
      "sha256": "<the 64 lowercase hex characters of the digest>"
    }]
  }]
}
```

This example is illustrative, not evidence. Artifact paths are relative to the packet, with no parent traversal. Check IDs must be unique within an item across packets. A report that omits a registered assertion, provides a different kind of evidence, or omits a matching positive witness leaves that item **not checked**. A failed check is never hidden by a pass. Proof, bounded model checking, tests of the implementation, and validation of one fixture stay separate. `--require-all` checks that all registered assertions for the twelve items have appropriately labeled evidence and their listed positive witnesses. It does not check that every possible claim for any item has been verified.

The reporter returns 1 for a reported failure, 2 for missing evidence when `--require-all` is used, and 3 for unusable input. It never gives a percentage or a formal-verification seal.

## Evidence attestations (#105)

```text
node packages/bim-formal/attest.mjs pin evidence.json evidence.attestation.json
node packages/bim-formal/attest.mjs check evidence.json evidence.attestation.json
node packages/bim-formal/attest.mjs sign evidence.json /private/location/ml-dsa-87-private.pem evidence.attestation.json
node packages/bim-formal/attest.mjs check evidence.json evidence.attestation.json /trusted/location/ml-dsa-87-public.pem
```

An attestation pins the exact packet bytes by SHA-384, with the recorded source revision. That covers the tool versions, input hashes if present and output digests in the packet. Pinning, signing and checking all recheck the packet's output files first. `check` without a key compares the digest only and reports `digest-only`. That tells you the packet is the one that was pinned, not who pinned it.

Signing is optional. The shared `SignatureEnvelope` identifies a local key holder by public key fingerprint. The reader checks the signature format even in digest-only mode. Only the separately supplied trusted key enables authentication. It uses FIPS 204 ML-DSA-87 only, as [docs/CRYPTOGRAPHY.md](../../docs/CRYPTOGRAPHY.md) requires, and needs a Node.js runtime built with OpenSSL 3.5 or later. Older runtimes refuse to sign rather than fall back to another algorithm. Verification needs a trusted ML-DSA-87 public key supplied separately from the evidence. Keep private keys outside the repository. A valid signature authenticates the packet as signed by that key. It does not say how the packet was produced, who owns the key, whether it covers all inputs, or whether the claim is true. Run the evidence reporter separately to evaluate registered claim coverage. The CLI will not overwrite an attestation.

## Reproducible, opt-in runs (#106 and #107)

```text
node packages/bim-formal/run-tier.mjs --tier quick --out /path/to/quick-run
node packages/bim-formal/run-tier.mjs --tier review --out /path/to/review-run
node packages/bim-formal/run-tier.mjs --tier deep --alloy-jar /path/to/alloy-6.2.0.jar --out /path/to/deep-run
node packages/bim-formal/run-tier.mjs --replay /path/to/review-run/run.json --out /path/to/replayed-run
```

- **Quick** runs the Node packet, attestation and runner tests with the workspace dependencies installed. Unset `NODE_OPTIONS` before recording or replaying a tier so test selection cannot change.
- **Review** also creates an evidence packet and reads it back through the report tool. This is the command to run for an optional review check and attach its complete output directory.
- **Deep** adds the pinned Alloy/SAT4J checks. Supply the matching Alloy release jar for both a new run and a replay. The project does not download tools, schedule jobs or change required checks here.

Use a clean tracked checkout. `run.json` pins the Git revision and tree, the SHA-384 of every tracked file in this package, Node/V8/platform, and for deep runs the Alloy jar's published SHA-256 and the Java version. It records each executed job with the SHA-384 of its log. Replay checks those pins and the old job logs before running the same fixed tier again in a new directory. It compares test counts, job outcomes and reported claim statuses, not elapsed times or byte-identical solver witness ordering. It never uses a command from a receipt. A failed or unavailable job stops the run and cannot be reported as a successful tier.

## Opt-in GitHub Actions workflow (#2370)

`.github/workflows/formal-verification.yml` provides a strictly manual (`workflow_dispatch`-only, read-only permissions) CI workflow for running the `quick`, `review`, or `full` verification tiers, pinning every evidence packet by SHA-384 (with optional FIPS 204 `ML-DSA-87` signing via `attest-run.mjs`), writing a Markdown run summary, and uploading the evidence + attestation artifact. It never runs on pull requests or pushes and is never a required check. See [docs/FORMAL-VERIFICATION.md](../../docs/FORMAL-VERIFICATION.md) for dispatch inputs, security hardening, and local artifact verification commands.
