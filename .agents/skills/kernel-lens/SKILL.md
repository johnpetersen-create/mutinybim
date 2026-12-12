---
name: kernel-lens
description: "Use when reviewing work, bugs, perf or features. Kernel/OS."
version: 1.0.0
author: permitzip
license: Apache-2.0
metadata:
  hermes:
    tags: ["kernel", "primitives", "architecture", "performance", "mcp", "showcase", "refactor"]
    related_skills: ["bedrock", "pr-queue-triage", "mutinybim-engine-dev"]
---

# Kernel & OS-Layer Lens (/kernel-lens)

Use alongside PR reviews, bug and performance investigations, quality-gate failures and feature design or implementation in any repository. Prefer early refactors where shared invariants belong. Don't leave trade patches, caller workarounds or showcase cheats.

## Before editing or approving

Output all five findings, distinguishing planned checks from completed proof.

- **Layer verdict** — REFACTOR DOWN with the shared primitive or invariant to repair, or EDGE IS RIGHT with why the lower layer is clean.
- **Generalization gain** — which trades, callers, importers, panels and future add-ons benefit automatically.
- **Complexity & perf** — asymptotics and spatial or reverse index check.
- **Showcase & visual proof** — changes, PDF and inspected screenshots, or why inapplicable.
- **Real MCP & discoverability proof** — live server, round trip and progressive disclosure results. Never simulate proof.

## Execution

1. Check open and merged PRs for duplicate work. Check for intentional refusals. Preserve invariants by fixing layout, hints, reference instructions or shared contracts as appropriate. Audit sibling paths.
2. For multi-package diffs and whole features, start parallel read-only audits with disjoint scopes such as kernel/contracts, packs/Showcase and scripting/MCP/editor. Check recent origin/main commits immediately after creating a fresh branch or worktree.
3. Implement shared contracts in the parent first. Dispatch at most two parallel fix agents with disjoint files. Require sequential .ts edits and no builds or tests in children. Keep showcase.ts, reference.ts, manifests, generated docs and sequential tsc, lint, Jest and live MCP verification in the parent.
4. Diagnose scaling first. Replace quadratic loops, full-model scans and redundant rebuilds with incremental indexed primitives. Never loosen timeouts, budgets or checks. Use typed registries and versioned extension points so new trades and outside add-ons require no kernel edits.
5. For MutinyBIM unify the entire applicable Showcase model, sheets, schedules and views with the real feature. Export and inspect affected PDFs and 3D and sheet screenshots. No UI-only fixes, test stubs or showcase-only seeds.
6. Implement in @permitzip/bim-script and regenerate docs/reference/. Run local bim-devserver and mutinybim-mcp. Exercise bim_script_reference, bim_run_script, bim_check_output, bim_apply_output and fresh read-back. Check natural discovery queries and existing search regressions. Keep core tools at ten or fewer within schema budget. Put detailed guidance in on-demand reference or case-specific outputs.
7. Follow $feature-qc for end-to-end verification before review or PR.
