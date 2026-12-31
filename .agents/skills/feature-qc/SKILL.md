---
name: feature-qc
description: Verify MutinyBIM features and fixes before review. Exercise scripts through real local MCP, check access, click the editor and inspect Showcase screenshots and exported sheets.
license: Apache-2.0
metadata:
  version: "1.1.0"
  author: permitzip
  hermes:
    tags: ["qc", "verification", "mcp", "showcase", "screenshots", "ui", "end-to-end"]
    related_skills: ["kernel-lens"]
---

# Feature QC

Use [Kernel Lens](../kernel-lens/SKILL.md) to identify the rule and callers.
Follow the [MutinyBIM runbook](references/mutiny-bim.md) for commands and
visual checks. Run this workflow before opening a feature PR or handing
off for review.

## Choose evidence before testing

Use the [scope checklist](references/evidence.md) first. Trace the changed
rule to its callers. Choose a real action that could disprove each claim,
a synthetic fixture, an independent expected value and a refusal or control.
Pin the reviewed head, target SHA and tested tree or bundle. Split backends,
actors and revisions if one can fail independently.

Keep the [repository requirements](../../../AGENTS.md) for features and
user-facing fixes, including Showcase, scripting and live MCP. Supplement
them with the path that owns the defect. For example, a CLI export guard
needs the real CLI, file read-back and a refusal that preserves existing
bytes. A window in Showcase cannot establish that guarantee. For a
documentation-only change, check the links and replay changed instructions.

Use disposable local data and free loopback ports. Leave hosted models,
credentials, shared dependencies and other sessions untouched. Keep existing
type, lint, docs, test, boundary and performance thresholds.

## Prove the script path

1. Start the **real local development MCP server** connected to that model.
   Use a separate MCP client through the product transport. Initialize and
   enumerate every `tools/list` page. Record names, serialized size and latency.
   Fail the default budget above **10 advertised tools** including pack controls.
2. Write **8–12 natural queries**. Before searching, mark must-find queries,
   the acceptable API or example for each and how far a user should have to
   look. Call `bim_script_reference` without coaching the query. Record the
   first result, expected rank or absence, and misses over required queries.
   A missing or too-low result fails that row even if a direct lookup works.
   Inspect the signature and example, exercise the handler and rerun prior
   search cases. See the [worked example](references/discovery.md).
3. Check and run a script exercising the change **through MCP**. Inspect
   protocol errors, tool errors and application results even on HTTP 200.
   Match IDs, values, operation counts and units. Measure calls, bytes and
   time. Reads and previews must leave persisted state unchanged.
4. For writes, inspect the exact preview and follow the required approval
   path. Apply only authorized changes. Reconnect with a fresh client and
   read independently. Check stale decisions, retries and revocation where
   relevant. A demo run cannot establish a human approval claim.
5. Verify [headless API parity](../../../CONTRIBUTING.md#headless-api-parity).
   Start with the editor closed. Read back the authorized inputs and computed
   outputs, including all pages. Change a source value and compare a fresh
   read with the editor on the same account, branch and revision. For example,
   change a quantity and check the new labor hours and ribbon total. Confirm
   another account cannot read the private rates. Record separate results
   for BIMScript, authenticated hosted MCP and CLI wherever supported.
6. Direct imports, mocks, a standalone script runner and a test-only server
   cannot satisfy this gate. An unrelated example proves connectivity only.
   Missing discovery fails exposure. A missing prerequisite blocks the check.
   Leave the affected claim open.

## Check access and visible results

- On an authorized local fixture with real authentication, compare a permitted
  actor with limited, unrelated and revoked actors. Change firm or project,
  retry on a reused session and reconnect. Check reads, lists, search, counts,
  previews, files, exports and writes for leaks or side effects. Verify the
  intended denial and an allowed control. A broken endpoint proves nothing
  about permissions. Record blocked checks on a single-user fixture.
- In a real browser at **1440 × 900**, click the changed workflow, inspect
  visible changes and reload. Match the model, branch, revision and element
  IDs with the script. Check affected views, schedules and Showcase sheets.
  Capture and reopen before, after, reload and denial screenshots as applicable.
  Export and open actual PDFs. A tool inspector alone cannot prove the UI.

## Hand off the evidence

Refresh the target and identify affected rows to rerun. Use the
[evidence template](references/evidence.md). Separate PR readiness
from whole-feature readiness. Link the actual artifacts and label earlier
runs by commit. Inspect and sanitize before sharing. Stop only processes
you launched, verify their ports closed and record what persisted.
