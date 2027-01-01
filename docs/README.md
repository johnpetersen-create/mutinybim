# MutinyBIM docs

MutinyBIM is open-source building information modeling software that runs in
your browser. The hosted app is at [app.mutinybim.com](https://app.mutinybim.com).

## Using the app

- [User guide](guide/README.md): accounts, sharing, the editor and model reviews
- [Connect Claude or another assistant](guide/connect-claude.md)

## Running it yourself

- [Run MutinyBIM on your computer](RUNNING-LOCALLY.md): the demo, Docker, sign-in and the other commands
- [Headless image and CI recipe](HEADLESS-CI.md): run `mutiny` and `mutiny mcp` in CI and agent containers with no editor
- [Opt-in formal verification workflow](FORMAL-VERIFICATION.md): trigger manual verification tiers (`quick`, `review`, `full`), inspect SHA-384 / `ML-DSA-87` packet attestations, and verify artifacts locally
- [Connect an AI assistant](CONNECT-AN-AGENT.md): the tool server and its options
- [Why the local CLI or a model file won't open](LOCAL-CLI.md): `mutiny doctor`, read only

## Building on it

- [Architecture](ARCHITECTURE.md): the layers and how an edit travels
- [Repository map](REPOSITORY-MAP.md): what works today, package by package
- [Offer figures by name](OFFERED-FIGURES.md): people a script places by name,
  how a server gets their files, and lists of your own.
- [The gaming room](GAMING-ROOM.md): what Walk, meetings, avatars, characters and
  games are for, and the rules they share
- [Scripting](SCRIPTING.md) and the [script reference](reference/README.md)
- [Residential wood structures](RESIDENTIAL-WOOD.md): a wood house from framing to
  lumber list, and what is refused. Its [coverage](RESIDENTIAL-WOOD-COVERAGE.md)
  has a row for each capability
- [Structural graphics standard](STRUCTURAL-GRAPHICS.md): line widths, marks and layout for structural drawings, and what is built
- [Decisions: structural graphics profile](structural-decisions/graphics-profile.md)
- [Structural visual library](STRUCTURAL-VISUAL-ASSETS.md): detailed 3D framing,
  hardware, steel and foundation pieces, and what they don't tell a check
- [Decisions: structural visual library](structural-decisions/visual-assets.md)
- [Decisions: portal frames and narrow braced panels](structural-decisions/portal-frames.md)
- [Decisions: wood splices and collar ties](structural-decisions/wood-splices-and-ties.md)
- [Decisions: where the bracing tables stop](structural-decisions/bracing-limits.md)
- [Decisions: wood connections](structural-decisions/wood-connections.md)
- [Decisions: wood trusses](structural-decisions/wood-trusses.md)
- [Decisions: wood takeoff and purchase list](structural-decisions/wood-takeoff.md)
- [Decisions: concealed spaces and the space under a stair](structural-decisions/concealed-spaces.md)
- [Cold-formed steel framing coverage](STEEL-FRAMING-COVERAGE.md): what is
  checked, to which edition, and what is refused
- [Decisions: live load on some spans, in the gravity path](structural-decisions/gravity-pattern-loads.md)
- [Decisions: residential foundation layout](structural-decisions/foundation-layout.md)
- [Decisions: frost depth, slopes and sill anchorage](structural-decisions/frost-and-anchorage.md)
- [Decisions: roof uplift and overturning](structural-decisions/roof-uplift.md)
- [Decisions: a deck note on something drawn as a slab](structural-decisions/slab-or-deck.md)
- [Decisions: shear and chords across a diaphragm](structural-decisions/diaphragm-sections.md)
- [Decisions: wood member checks](structural-decisions/wood-members.md)
- [Decisions: wood pieces and their issue](structural-decisions/wood-pieces.md)
- [Checking the wood calculations](WOOD-VERIFICATION.md): what each was compared with, and what is still to compare
- [Decisions: checking the wood calculations](structural-decisions/wood-verification.md)
- [Decisions: services through wood framing](structural-decisions/services-in-framing.md)
- [Writing an add-on](ADD-ON-CONTRACT.md) and [your first add-on](YOUR-FIRST-ADD-ON.md)
- [Compatibility](COMPATIBILITY.md): what is public in the script kit and the sync protocol, and how a change to it is announced
- [Release a data pack](PACK-SDK.md): scaffold, test, build, sign and publish with `mutiny pack`
- [Conformance suite](CONFORMANCE.md): show a pack, a build or an IFC export behaves
- [Charts](CHARTS.md): how a chart follows the model, and adding a source or an axis system
- [Anonymised model facts](ANONYMISED-MODEL-FACTS.md): local-only anonymised model fact sheets, withheld categories, and fail-closed re-identification checks
- [Performance](PERFORMANCE.md): the budgets and how they are measured

## The project

- [Project README](../README.md)
- [Roadmap](../ROADMAP.md)
- [Contributing](../CONTRIBUTING.md)
- [Governance](../GOVERNANCE.md)
- [Security](../SECURITY.md)
