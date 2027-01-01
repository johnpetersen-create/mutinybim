# Example scripts: start here

Copy, adapt and run an example. Each script imports only
`@permitzip/bim-script`. Scripts that edit a model produce one preview to
check and apply (`bim_run_script` → check → `bim_apply_output`).

| Example | What it builds |
| --- | --- |
| [`stage-rule-settings.ts`](stage-rule-settings.ts) | Sets firm per-stage severity floors (`review: "warning"`, `issue: "error"`) and `requireAvailable: true` with `checks.configureRules`, verifies project attempts to lower a firm floor or clear `requireAvailable` are refused in plain words, adds a project `author` floor, and runs checks across stages. |
| [`keep-branch-port.ts`](keep-branch-port.ts) | Remove a branch, keep its tee on the main, and route a new branch from the open port. |
| [`delete-open-ends.ts`](delete-open-ends.ts) | Remove a pipe extension and cap, leave or refuse to open the end it leaves on the main. |
| [`passage-widths.ts`](passage-widths.ts) | Compare a modeled corridor section and a door opening, or read the print room on Showcase A-103. |
| [`inspect-decision.ts`](inspect-decision.ts) | Uses the Showcase Receiving Hall to record four ordered clash decisions and camera paths across three edits, then reports whether the checked route is clear. |
| [`structural-member-settings.ts`](structural-member-settings.ts) | Sets explicit type-level structural design settings and one member override through the existing script command; illustrative values only, no calculation. |
| [`code-of-record-edition.ts`](code-of-record-edition.ts) | Records the electrical code of record as NFPA 70 (NEC) 2023, in the words the Codes of Record form saves, and runs a feeder calculation that resolves NEC 2023 from it. A recorded UPC has no tables, so the plumbing calculation stops and says why. |
| [`structural-code-of-record.ts`](structural-code-of-record.ts) | Reads the separately recorded IBC, ASCE 7, AISC 360, ACI 318 and NDS editions and source references from Showcase; unresolved slots stay unresolved. |
| [`structural-load-criteria.ts`](structural-load-criteria.ts) | Reads saved project-level Structural gravity criteria by level ID, including floor/roof evidence, sources, unset-versus-zero values, and the not-applied status. Run with `npm run example -- structural-load-criteria --showcase`. |
| [`structural-load-criteria-simple-beam.ts`](structural-load-criteria-simple-beam.ts) | After an explicit request, uses one synthetic saved floor-live criterion and a stated tributary width with the existing `struct.simple_beam` calculation; no model loads or combinations are assigned. Run with `npm run example -- structural-load-criteria-simple-beam --showcase`. |
| [`script-parameters.ts`](script-parameters.ts) | Typed parameters: a text, a quantity and a choice, each with a type and a label, read as `run(ctx, values)` (`ctx` has no `params`). Adds one level from the values with the Storybook note a strict-provenance model asks for. `bim_check_output` checks the parameters before a run, in the run's own words. |
| [`opening-effective-sill.ts`](opening-effective-sill.ts) | Fits two windows with no instance sill override, then shows how to reproduce a head-over-wall refusal. |
| [`room-area-totals.ts`](room-area-totals.ts) | Two rooms and their total area using schedule shorthand. |
| [`point-component-reader.ts`](point-component-reader.ts) | Mount a reader on a native point component. See RDR-2 on C-100. |
| [`track-supply.ts`](track-supply.ts) | Two 50 VA heads contribute 100 VA through one powered track on Showcase E-102. |
| [`bollard-reader.ts`](bollard-reader.ts) | Mount a reader and move its post. Try moving BOL-1 on Showcase C-100. |
| [`finish-schedule-join.ts`](finish-schedule-join.ts) | Join a linked specification table to selected rooms and list unmatched rows. |
| [`fixture-symbols.ts`](fixture-symbols.ts) | Read five fixture symbols, connect their waste ports and count lockers separately. |
| [`plumbing-plan-tags.ts`](plumbing-plan-tags.ts) | Read a linked fixture schedule and plan, place the tagged fixtures and compare their marks in a model schedule. |
| [`storefront-door.ts`](storefront-door.ts) | A storefront wall that frames the double door and window hosted in it. |
| [`view-default-crops.ts`](view-default-crops.ts) | Frame a plan of an empty floor around its grids. Refit a section after adding a penthouse with `documents.setCrop(ctx, view, { fit: true })`. See Showcase A-1117. |
| [`view-annotations.ts`](view-annotations.ts) | Read drawing items by exact owner ID, in pages of at most 100 (`start`, `page_size`; the report gives `count` and `next`). On Showcase compare `view-plan-l1` with `sheet-a101`. |
| [`door-type-tag.ts`](door-type-tag.ts) | A plan tag and a door schedule share the assigned type name. |
| [`central-european-letters.ts`](central-european-letters.ts) | Three rooms named in Czech, Polish and Hungarian on a plan, and a note below it. The names and the note keep every letter in the printed PDF. Run it with `--showcase`, then print sheet G-981. |
| [`typed-detail-lengths.ts`](typed-detail-lengths.ts) | Two lines match Showcase G-024. Start a detail line, type `150mm` or `204mm` and press Enter. Press `0` after entry to fit the view. |
| [`campus-ifc.ts`](campus-ifc.ts) | Checks the three Showcase G-926 samples: one slab and one run segment per campus building, and a studio wall with its window, a worktable and a duct elbow. Set `write_files` to export each as its own IFC file. |
| [`zone-airflow-splits.ts`](zone-airflow-splits.ts) | Compares two-zone outdoor air checks with and without people and area splits on Showcase M-301. |
| [`inverse-trig-part-formulas.ts`](inverse-trig-part-formulas.ts) | Two formula-driven angle markers share y = 1 and the same asin/acos inputs; x = 1 and x = -1 show both atan2 quadrants. Their schedule reads evaluated atan2, asin, acos and atan parameters. |
| [`issue-variants.ts`](issue-variants.ts) | Drafts a source floor plan and two explicit review selections. The script previews content without printing or issuing. |
| [`ifc-layers.ts`](ifc-layers.ts) | Reads the material layers imported walls and slabs kept from their IFC file with `building.layers`, exterior (or top) layer first, with each material's colour, the face a wall's first layer is on and whether the layers add up to its thickness. Run it with `--showcase`; Showcase sheet G-917 shows the same. |
| [`wall-layer-joints.ts`](wall-layer-joints.ts) | A cavity wall corner with a window, its layers drawn as thin lines in a fine-detail 1:20 plan and wall section. Shows `exteriorSide`, which says which face the first layer is on. Showcase sheet G-917 shows the same. |
| [`section-material-fills.ts`](section-material-fills.ts) | One cut through a stud wall, a slab on grade and a sloped roof, in one grey and again with `cutFill: "material"`, which fills each layer by its own material. Showcase sheet G-917 shows the same on brick cavity walls. |
| [`steel-in-concrete-section.ts`](steel-in-concrete-section.ts) | A footing with bars, a tie and anchor rods in it, cut at 3/4 in.: the steel in the cut prints solid over the concrete, and `embeddedBeyond: true` outlines what runs on past the cut. At 1/4 in. it stays plain. Showcase sheet S-521 shows the same. |
| [`hide-levels.ts`](hide-levels.ts) | Two elevations of one wall. The second hides the joist bearing level's line and head with `hideElements`; the first keeps every level. Showcase sheet M-208 shows the same. |
| [`wall-stud-space.ts`](wall-stud-space.ts) | A 2x6 wall whose layer set marks its stud layer with `studSpace: true`. The hard clash check leaves a post and a pipe that fit in the studs alone, and says how far two that don't stand into which layer. Showcase sheet A-204 shows the same. |
| [`duct-under-sloped-ceiling.ts`](duct-under-sloped-ceiling.ts) | A level duct under a ceiling that falls along it. The ceiling check measures the duct over its whole length and width and names the worst place, where it goes out through the low end. Moved down, or let through an opening, it is clear. Showcase sheet M-316 shows the same. |
| [`hung-panel-clearance.ts`](hung-panel-clearance.ts) | A ceiling panel that models its hanger wires and marks them `support: true`, so the 6 in. it keeps clear above it starts at the housing. Purlins at the wire tops are no finding; a duct 2 in. above the housing is one until it moves up. Showcase sheet M-318 shows the same. |
| [`envelope-code-check-1a.ts`](envelope-code-check-1a.ts) | One climate zone 1A multifamily unit checked against IECC 2021 C402 (Group R): layer-set walls and roof, windows, and the window-to-wall ratio, each beside its ASHRAE 90.1 limit. |
| [`winter-heating-duty.ts`](winter-heating-duty.ts) | Calculate room heat loss and corresponding heat pump real power with synthetic equipment data. |
| [`small-office.ts`](small-office.ts) | Two floors of a 40 x 30 ft office. Exterior and interior walls, doors and windows, and rooms found from the walls around them (open office, conference room, office), each with a 9 ft ceiling. A plan of each floor on its own sheet, and a report of the level and room ids it made. |
| [`rooftop-unit.ts`](rooftop-unit.ts) | A 10 ton rooftop unit. The script sizes the supply and return ducts from the airflow, builds the unit's part type with openings that size, places it on the roof and routes its ducts down into two rooms. Then it tags the ducts on a plan and puts an equipment schedule on a sheet. |
| [`eave-drain.ts`](eave-drain.ts) | Hangs a rectangular gutter on one selected shed roof eave with `plumbing.drainEave` and connects its round outlet to a named storm inlet with a vertical gravity downpipe. No hydraulic sizing. |
| [`site-drain-slope.ts`](site-drain-slope.ts) | A 12 in. site storm drain in two reaches that falls at 0.5% from its first point, with the slope read back from the site utilities. |
| [`crop-3d-view.ts`](crop-3d-view.ts) | Crop a saved 3D view to two model-coordinate corners, then aim its camera at the box. |
| [`drain-least-slope.ts`](drain-least-slope.ts) | A 3 in. sanitary drain at the 1/8 in. per ft IPC Table 704.1 allows, beside one at the usual 1/4, and an 8 in. drain at 1/16 beside one at the usual 1/8. See Showcase P-001. |
| [`signed-drain-fall.ts`](signed-drain-fall.ts) | Check signed downstream pipe fall against a design and check that design against a separate minimum. |
| [`plumbing-riser.ts`](plumbing-riser.ts) | Toilet rooms on two floors. The script counts their fixture units and sizes the branches, the stack and the building drain with the plumbing code's tables. It draws them sloped 1/4 in per ft, connects every fixture, works out the water demand, and tags the drain with its size, slope and fixture units. |
| [`mark-one-trade.ts`](mark-one-trade.ts) | A plumbing plan that marks only the plumbing parts with `partMarkFilter`: the panel still draws, without its mark. A second plan of the same room marks everything. |
| [`leave-blank-marks.ts`](leave-blank-marks.ts) | Two heaters of one type, one with no mark of its own. `typeMarkFallback: false` leaves it unmarked on one plan; the other plan prints the type mark as usual. |
| [`show-only-one-trade.ts`](show-only-one-trade.ts) | A room with cold water and heating pipes. `showOnly: ["plumbing"]` leaves the walls and the heating pipe out of one plan and a 3D view; the other plan shows everything. |
| [`discipline-plan-labels.ts`](discipline-plan-labels.ts) | An electrical room under steel beams with a panel on its wall. `documents.autoTag` keeps the panel's tag off its NEC 110.26 working space name (and every other word the plan prints), moving off on its leader. The mechanical and power plans draw the beams without their sizes; the framing plan prints them (`showReferenceDisciplines` or a category override asks for them on a discipline plan). |
| [`precast-framing-tags.ts`](precast-framing-tags.ts) | One bay of a precast parking deck: columns, inverted-tee girders and double tees whose flange and two stems share a piece mark. One `documents.autoTag` call tags every column, girder and double tee on the framing plan with its piece mark; `dedupeBy: "mark"` prints one tag per piece and the girder tags sit at midspan. |
| [`electrical-room.ts`](electrical-room.ts) | A one-bedroom unit. Walls, rooms and a panel. Receptacles placed by the code's wall spacing (NEC 210.52), each room on its own circuit, and the panel schedule on a sheet with the code's demand factors. |
| [`duct-riser-opposed-branches.ts`](duct-riser-opposed-branches.ts) | An 8 x 8 exhaust riser in a shaft. Two unit bath exhaust branches leave its north and south faces at the same 8'-6" height, and a third leaves its east face there: the branch spacing applies only between takeoffs on the same face, or where takeoffs on neighbouring faces would meet at the corner. Opposed side takeoffs on a level main are accepted with a `duct-opposed-takeoffs` warning. |
| [`demand-profile.ts`](demand-profile.ts) | One panel's load worked three ways. The code's standard method, a project profile derived from it with one line changed and the reason printed on that line, and a whole project profile with a formula rule that reads the floor area. Nothing is saved. |
| [`duct-bank.ts`](duct-bank.ts) | A buried 2 x 3 duct bank of 4 in. PVC with each way bent at its minimum radius (NEC Chapter 9 Table 2), a 90° stub-up into the building, and a 3/4 in. EMT run with one-shot bends and a 30° kick. A site power plan on sheet E-102. |
| [`fuel-gas-hybrid-pressure.ts`](fuel-gas-hybrid-pressure.ts) | Commercial kitchen and mechanical room supplied at 2 psi natural gas through an inline line regulator to 7 in. w.c. appliances, with shutoff, drip leg, combustion vent, IFGC 2021 sizing, gas plan, riser diagram, and schedules on sheet P-401. |
| [`domestic-water-recirc-pressure-loss.ts`](domestic-water-recirc-pressure-loss.ts) | Commercial domestic water service with hydrant flow test curve, RPZ backflow preventer, water heater, expansion tank, DHWR recirculation loop with balancing/check valves, IECC pipe insulation schedule, IPC sizing & pressure-loss report, and riser on sheet P-201. |
| [`indirect-waste-review.ts`](indirect-waste-review.ts) | Measure the indirect waste or condensate gap above a selected receptor, flag an offset discharge and identify missing dimensions with `plumbing.reviewIndirectWaste`. |
| [`commercial-kitchen-dwv-grease.ts`](commercial-kitchen-dwv-grease.ts) | Commercial kitchen and restroom core with segregated sanitary waste, dedicated grease waste through a grease interceptor, separate indirect/clear-water waste, named soil stack, IPC 708 cleanouts, under-slab DWV plan, and riser on sheet P-101. |
| [`condensate-pump-lift.ts`](condensate-pump-lift.ts) | Drains a low fan coil unit by gravity into the generic condensate pump and lifts the discharge to an overhead drain. The pump states no rating: type the lift and flow you need, then pick a product rated for both. |
| [`aav-trap-arm.ts`](aav-trap-arm.ts) | An island sink vented by an air admittance valve. A vent riser branches off the top of the sanitary trap arm and ends on the valve, so the valve has no open inlet and vent sizing reads the 2 DFU it vents. |
| [`riser-trap-arm.ts`](riser-trap-arm.ts) | A wall lavatory's 1¼ in. trap arm off a vertical 2 in. riser, given no height: it takes the waste's height and falls 1/4 in. per ft to the sanitary tee on the riser. |
| [`condensate-short-drop.ts`](condensate-short-drop.ts) | A 1¼ in. condensate drain with a 3 in. drop at 45° between two pipes already in place, both sides at 1/4 in. per ft. |
| [`mixed-rise-styles.ts`](mixed-rise-styles.ts) | One continuous duct route with a 45° drop under a beam (`points[i].riseStyle: "45"`) and a vertical rise (`"vertical"`) at the far end. |
| [`trap-arm-review.ts`](trap-arm-review.ts) | The pipe from each trap to its vent on three sample sinks, against the limit for the trap size, and why one can't be measured. |
| [`plumbing-venting-check.ts`](plumbing-venting-check.ts) | A lavatory with a dry vent, a water closet and a floor drain on a wet-vented 3 in. branch. The script lists the plumbing venting rules with `checks.rules`, runs only those with `onlyRules`, and reports what they find: trap to vent distance (IPC Table 909.1), wet vent order and connections (912), dry vent rise (905), air admittance valves (918) and vent headers (904.5). Set the floor drain past 8 ft from the branch to see `trap-arm-length` report it. |
| [`cleanout-equivalents.ts`](cleanout-equivalents.ts) | A water closet, a hand sink and a floor drain on a 4 in. PVC building drain to a sewer manhole. `plumbing.proposeCleanouts` proposes exactly what `cleanout-required-missing` flags: the floor drain's turn and the sewer junction (VPC/IPC 708.1.4, 708.1.3). The closet's integral trap and the sink's removable P-trap are cleanout equivalents for the turns below them (708.1.6, 708.1.5 Exception 1). Each cleanout is PVC like its drain, with 18 in. clear in front of its plug (708.1.10). Showcase sheet P-112 shows the same. |
| [`pumped-discharge-double-fitting.ts`](pumped-discharge-double-fitting.ts) | Marks a clothes washer as pumped discharge with `plumbing.setPumpedDischarge` and routes it opposite a lavatory on one 2 in. sanitary stack: `routes.branch` picks a long-turn double fixture fitting by default, while forcing a short-pattern double sanitary tee triggers the `common-vent` IPC 706.3 finding (configurable via `venting.doubleSanitaryTeeProhibitPumped`). |
| [`wall-marks.ts`](wall-marks.ts) | Draw four walls with labels, tag them by mark and list them in a schedule. |
| [`wall-junctions.ts`](wall-junctions.ts) | Checks an uncovered span in plan and a 150 mm wall-top gap under a gable ridge with `checks.clashReport({ types: ["junctions"] })`, then verifies both repairs. |
| [`column-head-contact.ts`](column-head-contact.ts) | Finds a gap and an overlap at opposite edges of a post under a sloping roof. Showcase sheet S-301 names a flush column head. |
| [`terrain-wall-contact.ts`](terrain-wall-contact.ts) | Finds a gap at the wall face and a dip below a sloping design line on two marked stretches. For a passing example, see the north lawn wall on [Showcase sheet C-101](../../../docs/guide/images/showcase-terrain-wall.png). |
| [`wall-end-attachments.ts`](wall-end-attachments.ts) | Checks an intended tee after its receiving wall becomes thinner. Clears the attachment when the gap is intentional. |
| [`move-slab.ts`](move-slab.ts) | Moves an equipment pad 6 ft east and 4 in up with its drain hole, turned-down edge and water heater. Its id and net area stay. A move that would leave a partition without the slab it runs up to is refused. |
| [`wall-floor-junctions.ts`](wall-floor-junctions.ts) | Checks a wall whose base could not follow its named slab after the slab was raised. Restores the wall's intended height with its 40 mm offset preserved. |
| [`wall-top-slab-clearance.ts`](wall-top-slab-clearance.ts) | Lowers the slab over a wall, measures the wall top against the underside, then restores the designed 20 mm clearance. For a flush attachment, see the core wall at grid 2 on [Showcase sheet A-201](../../../docs/guide/images/showcase-wall-top-slab.png). |
| [`ceiling-crossings.ts`](ceiling-crossings.ts) | Draws a 14 ft roof ladder through a 9 ft lay-in ceiling. The hard clash check names the ladder, the ceiling and the smallest opening that fits it, and a VAV box that hangs 3 in. below the ceiling it goes above; cutting the opening and raising the box clears both. |
| [`shell-crossings.ts`](shell-crossings.ts) | Draws a room under a shed roof with a flat ceiling that comes out of the roof's low side a truss (a part classed as structure) that runs out past the brick, and a tray through the high end of a wall whose top follows the roof. The hard clash check reports all three; ending the ceiling at the slope, moving the truss inside and sliding the tray over the wall's low end clears them. |
| [`equipment-service-space.ts`](equipment-service-space.ts) | Draws trusses 24 in. on center with one air handler slid up between two of them, and one whose stated filter access a gypsum ceiling cuts through. The clearance check reports both (`equipment-service-space`); hanging the first under the trusses and leaving an access opening under the second clears them. |
| [`indoor-deck-envelope.ts`](indoor-deck-envelope.ts) | Draws a tall hall under a gable roof with a deck over two low rooms and a door into each. The envelope check leaves the deck and doors alone, asks for the thermal data of a slab that closes the hall off from the roof (an attic floor), and is clear once that slab has a layer set. For the same check with a roof deck outdoors, see Showcase sheet A-205. |
| [`room-split.ts`](room-split.ts) | Run `npm run example -- room-split --showcase` to review two spaces on A-101. The wall with a door explains their split. An open walkable edge would prompt one question. Makes no edits. |
| [`wall-top-structure-gap.ts`](wall-top-structure-gap.ts) | Ties three partitions to Level 2, 10 in. under it. Reports the 2 in. slot under an 8 in. slab and the 10 in. slot under a flat roof (`wall-top-structure-gap`), leaves the one under a double tee alone, then attaches both tops to the structure above. For the same check on six partitions, see Showcase sheet A-202. |
| [`seam-review.ts`](seam-review.ts) | Run `npm run example -- seam-review --showcase` to review two matching wall segments on A-103. Also checks native flat and shed roofs. Makes no edits. |
| [`gutter-coverage.ts`](gutter-coverage.ts) | Run `npm run example -- gutter-coverage --showcase` to measure a 287 mm gap on the south eave on A-106. Excluding that interval clears the warning without editing either gutter. |
| [`floor-finish-coverage.ts`](floor-finish-coverage.ts) | Run `npm run example -- floor-finish-coverage --showcase` to check the saved limestone pavers on A-101. Reports a 100 mm strip missing along 3 m (0.30 m²) and the effect of excluding that border. Makes no edits. |
| [`ifc-imports.ts`](ifc-imports.ts) | Run `npm run example -- ifc-imports --showcase` to list the IFC files the model was imported from: the digest and schema of the file behind the partition on G-912, where the link sat, the level its storey went on and how many of its objects are left. Makes no edits. |
| [`ifc-kept.ts`](ifc-kept.ts) | Run `npm run example -- ifc-kept --showcase` to read the partition on G-912 that came in from an IFC file: every property and quantity set it kept (a list, a range, a choice, a table, a group, its base quantities and its type's sets), one value by set and name, and whether its quantities still describe it. Also reads a duct that came in without the short piece it was joined to. Makes no edits. |
| [`ifc-holes.ts`](ifc-holes.ts) | Run `npm run example -- ifc-holes --showcase` to list the holes the imported wall and slab on G-914 came in with: the wall's own openings with their file GlobalIds, and the slab's holes. Makes no edits. |
| [`ifc-fittings.ts`](ifc-fittings.ts) | Run `npm run example -- ifc-fittings --showcase` to list the fittings the imported supply duct on G-937 came in with: the end cap on its start and its two off-centre takeoffs, each with how far along the duct and across its face. Makes no edits. |
| [`ifc-flat-drain.ts`](ifc-flat-drain.ts) | Run `npm run example -- ifc-flat-drain --showcase` to read the two drains G-937 brings in from an IFC file: one at the least slope its size takes, one the file draws flatter, with the slope it came in at. Makes no edits. |
| [`precast-bearing-check.ts`](precast-bearing-check.ts) | Builds a precast bay (inverted-tee girders on columns, double tees on their ledges, a topping) and checks structure against structure with `checks.clashReport({ types: ["structure"] })`: a 1 in. tee seat and a beam through a column are reported, then fixed. For the passing bay, see Showcase sheet S-601. |
| [`steel-connectivity-check.ts`](steel-connectivity-check.ts) | Checks a conceptual steel bay on its analytical centerlines: beams stopped short for their connections are clean, a filler 9 in. short of its girder is reported under `struct.steel_connectivity` (never as a short precast seat), then fixed. |
| [`timber-post-and-beam-stages.ts`](timber-post-and-beam-stages.ts) | Builds a small two-storey timber frame in four construction stages and lists what each upper post stands on. Four stand on posts. One stands at mid-span on a beam, where the load path transfers counted post loads. `struct.column_on_beam` warns you to check that beam and its bearing seat. Its beams also report short seats under `struct.bearing_length`, a precast concrete rule that does not check timber. For a frame like it, see Showcase sheet S-508. |
| [`wall-symbol-under-run.ts`](wall-symbol-under-run.ts) | Compare the wall symbol for R-01 in two floor plans with and without a duct overhead. Use `--showcase`. |
| [`duct-through-wall-opening.ts`](duct-through-wall-opening.ts) | A round outside-air duct ending in a round wall opening and a rectangular exhaust duct through a louver opening, both listed as penetrations to sleeve and seal, not hard clashes. A duct at an opening too small for it is still a hard clash, and the message says so. |
| [`wall-recess.ts`](wall-recess.ts) | Place a flush outlet with a one-sided wall pocket and check the back box against the declared dimensions. |
| [`window-trim-on-wall-face.ts`](window-trim-on-wall-face.ts) | A stone surround on a facade's outside face and an install kit in the window's rough opening, both mounted with `onWall`: neither is outside the building or a clash. A kit 100 mm too wide for its window is still a hard clash, and a bench in mid-air outside is still outside the building. See Showcase sheet A-1101. |
| [`design-risk-report.ts`](design-risk-report.ts) | Puts duct crossings and open questions once in the room they are in with `checks.riskReport`, counts them by source with density per 1,000 sf, and hatches a plan by density. A crossing in no room counts on its level, with no density. |
| [`design-risk-trend.ts`](design-risk-trend.ts) | Tracks how clashes and open questions move across saved versions (`Issue 1`, `Issue 2`) or explicit milestone snapshots with `checks.riskTrend`: counts by source, density per 1,000 sf, signed deltas, and direction (`down`, `up`, `unchanged`, `new`, `resolved`), with no composite risk score. |
| [`constructability-tuning.ts`](constructability-tuning.ts) | Builds a high-bay sample with an 18 ft horizontal supply duct (no declared support) and a suspended luminaire 15 ft below the roof slab, runs `checks.constructability`, tunes `unsupported-run` and `ceiling-no-structure-above` with `checks.configureRules`, and declares a hanger with `routes.setSupport`. |
| [`finding-trace.ts`](finding-trace.ts) | Reads a duct-through-beam clash with `checks.findingLedger`: where it stands, who decided, and the RFI and determination it links to. Then lists everything the RFI reached with `documents.decisionReach`. A person records the decision on the clash. |
| [`clashes-near-ids.ts`](clashes-near-ids.ts) | Checks two new pipes by id with `checks.clashes({ ids })` at the default scope. Finds the crossing at one of them and leaves out an unrelated crossing that lies between them. |
| [`stair-arrival.ts`](stair-arrival.ts) | Binds a stair to its upper slab, opens a 500 mm gap and restores the original opening. Compares `checks.stairArrival` with the junction findings at each step. See Showcase sheet A-102 for the U-stair arrival. |
| [`stair-given-sizes.ts`](stair-given-sizes.ts) | Draws a synthetic existing stair with unequal flights and reports short treads against the configured limits. |
| [`stair-move.ts`](stair-move.ts) | Moves a stair and a railing drawn through several points with `set_element_placement`, then reads back the same ids, width, risers, group and phase. A move stays on the element's own level. |
| [`precast-parking-bay.ts`](precast-parking-bay.ts) | One bay of a precast parking structure: precast columns on pad footings, an L-beam and an inverted-tee girder, three 12DT30 double tees spanning 60 ft on their ledges, and spandrels, each drawn with its real cross-section. Reports concrete cubic yards and tons by member class and prices them with a synthetic private book. |
| [`beam-steel-deflection.ts`](beam-steel-deflection.ts) | Runs `struct.simple_beam` with an explicit `struct.steel_sections` lookup-table payload. The single W-shaped row is fabricated and only exercises the success path; it is not AISC data or for engineering use. |
| [`secondary-beam-girder-load-path.ts`](secondary-beam-girder-load-path.ts) | Builds an office deck on two secondary beams, explicitly names their girder supports, and reads transferred reactions and footing totals through `struct.gravity_load_path`. Results are unfactored simple-span gravity loads, not a design check. |
| [`w-beam-strength-example.ts`](w-beam-strength-example.ts) | Creates or verifies a synthetic W-SYNTH beam and runs `struct.w_beam_strength_model` with an explicit property-verified catalogue payload, LRFD demands and restraint inputs. Synthetic software example only. |
| [`w-beam-design-workflow.ts`](w-beam-design-workflow.ts) | Creates one synthetic beam, evaluates an explicit catalogue with `struct.w_beam_design`, and stages a section through the approval-controlled Structural command. Fabricated data only. |
| [`element-checks-listed.ts`](element-checks-listed.ts) | Adds one project rule on two beams that stand in no room, records a synthetic ratio on each and lists the rule's checks. The beam over the limit is listed as not met, as it is in the Checklist. See Showcase sheet S-503 for the same check on two tie beams. |
| [`beam-concrete-volume.ts`](beam-concrete-volume.ts) | Cast-in-place beams, an inverted tee drawn as a plain beam that names its section, and an unsized beam, then a beam concrete schedule (`qto.volume` in cubic yards with a total) read back with `documents.scheduleRows`. The tee is measured by its section, not its box; the unsized beam has no volume. |
| [`roof-drains.ts`](roof-drains.ts) | A low-slope roof made of four slope zones, each falling 2 percent to one drain. Reads the underside back at the drain and toward each edge. |
| [`roof-opening.ts`](roof-opening.ts) | Cuts a curb opening in a sloping roof with `building.roofOpening`, then retypes the roof from assembly R1 to R2 with `building.roofType` and `building.setType`. Its courtyard and curb opening stay open. |
| [`valley-flashing.ts`](valley-flashing.ts) | Lays a bent flashing up the valley of two sloped roofs, inside their thickness, and a tube beside it whose low end comes out under them. `checks.clashes` clears the flashing and reports the tube with both roofs. |

## Run one with an assistant

Connect your assistant to the MutinyBIM tool server
([docs/CONNECT-AN-AGENT.md](../../../docs/CONNECT-AN-AGENT.md)). Then paste
the script and say "run this script". For an edit, the assistant checks and
previews the change, then applies it when you approve. A read-only script
returns its findings when it runs.

An assistant can also fetch an example itself:
`bim_script_reference({ example: "rooftop-unit" })` returns its source.

## Run one on your own computer

```bash
npm run example -- rooftop-unit
```

This runs the example the same way an assistant does, through the same
tools, against a fresh empty model. It saves the model it made to
`mutinybim-examples/rooftop-unit.model.json` and prints a summary:

```text
rooftop-unit: RTU-1 (4000 CFM) with 46x12 supply and return ducts at 1043 fpm
  18 edits, applied in one approval (1.2 s)
  the model now has: 5 wall, 4 run_segment, 3 drawing_item, 2 space, …
  saved: mutinybim-examples/rooftop-unit.model.json
```

Give a path instead of a name to run your own script
(`npm run example -- ./my-script.ts`), and `--out <folder>` to save the
result somewhere else. A script run this way runs on your computer with your
permissions, so run only scripts you trust.


## What to read next

- `bim_script_reference` (or [docs/SCRIPTING.md](../../../docs/SCRIPTING.md))
  for every kit function, with a worked example for each.
- [docs/SCRIPTING-COVERAGE.md](../../../docs/SCRIPTING-COVERAGE.md) for what a
  script does of each tool.

These examples are tested: `packages/bim-mcp/__tests__/examples-run.test.ts`
runs every one end to end, so they keep working as the kit changes. After
editing one, run `node packages/bim-script/scripts/write-examples.mjs` so the
copy the reference serves matches the file.
