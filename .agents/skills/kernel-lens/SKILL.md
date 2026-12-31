---
name: kernel-lens
description: Review MutinyBIM designs, fixes, performance regressions and pull requests. Find the primitive that owns the rule and check its callers, cost and permissions.
license: Apache-2.0
metadata:
  version: "1.1.0"
  author: permitzip
  hermes:
    tags: ["kernel", "primitives", "architecture", "performance", "mcp", "showcase", "refactor"]
    related_skills: ["feature-qc"]
---

# Kernel Lens

Read the [contribution rules](../../../CONTRIBUTING.md) and the
[MutinyBIM layer guide](references/mutiny-os.md). Before editing, explain
where the rule belongs. List the callers that could disagree and the
smallest real check that would expose each disagreement. Carry those
checks into the [QC scope](../feature-qc/references/evidence.md).
Before approval, refresh the target and identify which results still apply.

**Refactor down early.** Changing a shared primitive is cheap while it has
few callers. Each workaround adds another caller to migrate later. If a
rule lives in the wrong place, move it now, update affected callers and
add a regression. If blocked, name the obstacle, exposed callers and next
fix. A passing demo alone leaves the question open.

## Trace the rule

1. Check the target branch, recent commits, open and merged PRs for overlap.
   Reproduce the failure. State the invariant, an example that breaks it
   and a case the system should still refuse. Preserve intentional refusals.
2. Follow two callers, such as the editor and a script or an importer and
   a sheet. Find the first place their results can diverge. Choose the
   lowest layer that has enough information to enforce the invariant.
3. Test a second trade or independent add-on. Show what it can reuse and
   what varies by configuration. Prefer a typed, versioned extension point
   for real variation. Keep trade names and demo shortcuts out of the kernel.
4. Require [headless API parity](../../../CONTRIBUTING.md#headless-api-parity).
   Map each UI action and displayed result to an authorized script operation.
   Trace both callers to the same source and calculation. Identify what
   invalidates the result and how a fresh client reads it after an edit.
   Flag any missing operation before approval. Provide a composable kit
   function, searchable reference and runnable example. Batch work in bounded
   scripts. Keep the default MCP list at **ten tools or fewer**, including
   pack controls. Put detail in on-demand reference instead of adding a
   tool for each feature.
5. Follow an allowed, unrelated and revoked actor from discovery to storage
   and back. Check derived outputs, approvals, retry and reconnect.
   The host verifies identity and authority. A client assertion proves neither.
6. Estimate the work per edit at realistic scale. Look for repeated scans,
   duplicate rebuilds, unbounded results and stale indexes. Compare measured
   calls, bytes and time with the baseline. Preserve budgets and timeouts.

For larger changes, split read-only reviews across contracts, consumers
and delivery surfaces when parallel work is authorized. Agree on the
contract first. Keep fixes disjoint and serialize shared TypeScript edits.
One integrator owns registries, manifests, Showcase, reference generation
and the final sequence of type checks, lint, tests and live verification.

## Report five findings

- **Layer verdict** — REFACTOR DOWN and name the shared fix, or EDGE IS RIGHT
  and cite evidence that the lower layer already behaves correctly.
  Leave an unproved verdict open.
- **Reuse and isolation** — name a second consumer, what varies and who
  must remain excluded.
- **Complexity and performance** — give the cost, index strategy and measurements.
- **Product evidence** — link inspected Showcase, editor and export artifacts
  or explain why a surface is unaffected.
- **Live MCP evidence** — give tool count, discovery, script round trip,
  access results and gaps.

Run the repository's [Feature QC](../feature-qc/SKILL.md) before handoff.
Use the checked-out instructions if a personal skill differs.
