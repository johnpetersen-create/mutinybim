# Plumbing pack

## Reviewing vent layouts

Use the code edition and amendments adopted for the site. Record them in
`plumbing_settings.codeRules.codeBasis` and configure the corresponding
`venting` limits. Changing the label alone does not load a jurisdiction's
rules. Confirm any exception with the responsible designer and the local
authority. These checks support review and cannot certify compliance.

| Check | Reference and assumptions | Evidence to verify |
| --- | --- | --- |
| Trap to vent | [IPC 2021 Table 909.1 defaults](../bim-calc/src/packs/ipc/tables.ts) come from the IPC text. The table's source note calls for verification before permit work. | Check trap size, slope and the actual developed length from the weir. A vertical outlet can include a tailpiece. On fixtures with a separate vent port the horizontal lead estimates this distance. A long lead prompts review. |
| Trap limits | `trapToVentMaxFtByTrapIn` replaces the entire table. Keys are decimal inches and values are feet. `trapArmMaxFallDiameters` independently controls the fall comparison. | A missing trap row prompts review with no assumed length limit. The fixture's Boolean `self_siphoning` value takes precedence over the water closet name. Verify the actual fixture and applicable exception. |
| Air admittance valves | `aavRequireOpenAirVent` controls the outdoor path check based on IPC 918.7. | A terminal above a modeled roof provides evidence of a path. Without a roof at the outlet, verify it manually. For a wall outlet or an incomplete model, document where the vent terminates. Check clearances separately. |
| Vent headers | The sizing calculator and checker share [Virginia Plumbing Code 2021 Table 906.1](../bim-calc/src/packs/ipc/tables.ts), based on the 2021 IPC as amended by Virginia. | Confirm the applicable table, connected fixture units, stack diameter and longest developed length. A load or length beyond its row prompts review. No larger stack row supplies a substitute capacity. |

For example, the supplied 3-inch stack row for 21 drainage fixture units
permits 810 ft at a 3-inch vent diameter. With 810.1 ft of developed length
that row has no listed solution. The checker requests review. Verify the
project's adopted table and actual route before selecting a size.
