# Governance

MutinyBIM is maintained by PermitZIP with its contributors. This page says who
decides what, and how that changes.

## Roles

**Contributors.** Anyone who opens an issue, reviews a pull request, writes
docs or sends code. Every commit carries a DCO sign-off.

**Reviewers (Triage).** Trusted contributors invited with GitHub's built-in
`Triage` repository role, who help keep the pull request queue moving without
holding direct merge access to `main`. Anyone with `Triage` (or higher) access
on the repository is automatically recognized by the triage workflow; optional
path-based auto-assignment is configured in
[`.github/pr-governance.json`](.github/pr-governance.json). Reviewers:

- triage issues and pull requests (labels, duplicates, stale checks);
- review pull requests for bedrock compliance, script/showcase parity, tests,
  and clarity;
- approve pull requests to move them to `ready-to-merge` for final maintainer
  review and merge (or request changes with clear feedback).

Thoughtful code reviews count as active project contributions alongside merged
pull requests.

**Maintainers.** The core team. Maintainers:

- review and merge pull requests;
- approve every change to the shared kernel (`packages/bim-kernel`), the sync
  layer (`packages/bim-sync`), the model server (`services/bim-authority`), CI
  workflows and lint configuration;
- keep the add-on contract stable and versioned;
- triage issues and security reports;
- close, lock or remove issues, discussions and pull requests at their discretion.

The PR workflow reads the maintainer list from
[`.github/pr-governance.json`](.github/pr-governance.json). GitHub uses
[`.github/CODEOWNERS`](.github/CODEOWNERS) on the target branch for required
reviews. Keep the repository-wide maintainers on the default rule and every
scoped rule because GitHub uses the last matching rule for each path.

**Discipline leads.** Licensed or experienced professionals who co-own an
add-on with the maintainers, for example a structural lead for
`packages/bim-pack-structural`. Leads will be named from the founding
contributors and listed in CODEOWNERS. A discipline lead:

- approves changes to their add-on, together with a maintainer for anything
  that touches the shared contract;
- can give input on pull requests labelled `requested licensed review` in their
  discipline, as a courtesy (not a seal or a sign-off, and never a condition for
  merging; see CONTRIBUTING.md);
- helps decide what their trade needs from the shared kernel.

**Domain owners (benchmarks and evals).** Trusted contributors who co-own a
scoped non-engine folder in [`.github/CODEOWNERS`](.github/CODEOWNERS) (today
`benchmarks/station-9/` and `tools/mutinybench/`):

- peer-review and merge pull requests scoped strictly to their owned folder
  once CI passes (self-approval is blocked by GitHub);
- any pull request that also touches `packages/`, `services/`, `apps/`,
  `.github/`, or root manifests still requires approval by one of the repository-wide
  maintainers.

## How decisions are made

- **In public.** Decisions are made in GitHub issues and pull requests, so
  anyone can read the reasoning later.
- **By consensus first.** Most changes are settled in review. Reviewers
  explain objections and suggest a way forward.
- **When consensus fails,** the maintainers decide. For an add-on, the
  maintainers decide together with that add-on's discipline lead.
- **Kernel-first.** A change that adds trade logic to the kernel, or works
  around a kernel gap in an add-on, is sent back. The fix is to generalize the
  kernel (see [CONTRIBUTING.md](CONTRIBUTING.md)).
- **Breaking changes** to the add-on contract, the stored model format or the
  sync protocol need a written proposal in an issue and maintainer approval
  before code.

## Becoming a maintainer or discipline lead

There is no fixed quota. We look for people who have, over several months:

- landed good pull requests and reviewed others' work with care;
- followed the bedrock rule and the boundary rules;
- helped other contributors;
- for a discipline lead, shown professional judgment in that trade.

Any maintainer may nominate someone in a private maintainer discussion. The
existing maintainers decide. Update CODEOWNERS in a pull request. For a
maintainer change, update the maintainer list in the same pull request.

Maintainers who step away move to emeritus status. They can return by asking.

## Changes to this document

Changes to governance are made by pull request and approved by the
maintainers.
