import { KIT_EXAMPLE_SOURCES } from "./examples.generated";

export { KIT_EXAMPLE_SOURCES };

/**
 * The showcase scripts in packages/bim-script/examples: whole jobs, written
 * against the public kit. People copy them and agents start from them
 * (bim_script_reference({ example })).
 */
export interface KitExample {
  /** The file name without .ts, and what `npm run example -- <name>` takes. */
  readonly name: string;
  readonly title: string;
  /** What it does, in plain words. */
  readonly builds: string;
  /** Model to load before running the example, when it needs existing elements. */
  readonly fixture?: "showcase";
  readonly topics: readonly string[];
  readonly source: string;
}

/** Where the files are, in the repository. */
export const KIT_EXAMPLES_PATH = "packages/bim-script/examples";

const ABOUT: readonly Omit<KitExample, "source">[] = [
  { name: "duct-top-bottom-taps-and-tees", title: "Duct top/bottom face taps and SMACNA tees",
    builds: "Routes a rectangular supply trunk with a bottom-face drop branch turning horizontally, SMACNA vaned tee, bullhead tee, curved pants wye, and a branch off a rectangular vertical riser.",
    topics: ["duct", "bottom tap", "top tap", "face tap", "rooftop duct", "SMACNA", "rectangular tee", "turning vanes", "bullhead tee", "pants wye", "twin-elbow", "rectangular riser", "branch"] },
  { name: "duct-riser-opposed-branches", title: "Duct riser with opposed branches",
    builds: "Routes an 8x8 exhaust riser in a shaft with unit 1 (north) and unit 2 (south) bath exhaust branches leaving opposite faces at the same 8'-6\" height, a third branch off its east face at that height (clears the corner), and opposed side takeoffs on a level main that the duct-opposed-takeoffs check flags as a warning.",
    topics: ["duct", "riser", "shaft", "exhaust", "bath exhaust", "opposed takeoff", "opposite faces", "same height", "tap spacing", "tap_spacing", "branch spacing", "takeoff spacing", "closer than", "face", "bullhead", "duct-opposed-takeoffs", "SMACNA", "branch"] },
  { name: "linked-wall-receptacle", title: "Linked wall receptacle",
    builds: "Locks a duplex to the nearest linked finish face on the first level and reports its IFC GlobalId and station.",
    topics: ["snapToLinkedWall", "linked wall", "IFC wall", "receptacle", "wall hosting"] },
  { name: "aav-trap-arm", title: "AAV trap arm",
    builds: "Vents an island sink with an air admittance valve (AAV) joined to its trap arm: a vent riser branches off the top of the sanitary trap arm and ends on the valve's vent inlet, so the valve is connected and vent sizing reads the fixture units it vents. A second, 1½ in. valve sits straight above the open top of a 2 in. lavatory drain riser: one routes.along from the riser's open end to the valve's inlet, with no height or points, rises straight up through a reducer. A third sits over a riser whose top is an elbow into its trap arm: routes.branch face top on the riser makes that elbow a sanitary tee and rises straight into the valve.",
    topics: ["air admittance valve", "AAV", "trap arm", "vent riser", "riser top", "riser top elbow", "elbow to tee", "sanitary tee", "open top", "lavatory riser", "straight up", "vertically aligned", "reducer", "VPC 918", "give the run a height", "has to be below it", "vent", "island sink", "vent takeoff", "branch off sanitary", "vent_in", "open vent connector", "open vent_in connector", "vent off sanitary pipe", "connect AAV", "NO SOURCE CONNECTED", "branch it on that system", "IPC 918", "studor"] },
  { name: "riser-trap-arm", title: "Riser trap arm",
    builds: "Routes a wall lavatory's 1¼ in. trap arm as a side branch off a vertical 2 in. riser with no height: the arm takes the waste connector's height and falls 1/4 in. per ft back to the riser, where the sanitary tee lands below the waste by that fall.",
    topics: ["riser", "vertical riser", "side branch", "branch off riser", "riser branch", "connector height", "branch height", "trap arm", "lavatory", "p-trap", "waste connector", "sloped branch", "slope", "fall", "sanitary tee", "no height", "leave the height out", "runs straight up and down", "give the branch its height", "route at that height to meet it", "elevation_ft"] },
  { name: "plumbing-venting-check", title: "Plumbing venting check",
    builds: "Lays out a lavatory with a dry vent, a water closet and a floor drain on a wet-vented 3 in. branch, then runs the plumbing venting rules by name (checks.rules, onlyRules) and reports trap to vent, wet vent, dry vent and air admittance valve findings with their IPC clauses.",
    topics: ["plumbing", "venting", "vent", "trap arm", "trap arm length", "trap to vent", "vent length", "IPC 909", "Table 909.1", "wet vent", "IPC 912", "dry vent", "IPC 905", "air admittance valve", "AAV", "IPC 918", "vent header", "lint", "code check", "onlyRules", "named rules", "checks.rules", "large model"] },
  { name: "short-pipe-takeoff", title: "Short pipe takeoff", builds: "Continues a level branch into its main across a 30 mm gap with one takeoff and no short straight stub.",
    topics: ["pipe", "branch", "takeoff", "short gap", "open end"] },
  { name: "dwv-fitting-rules", title: "DWV fitting rules",
    builds: "Routes a sloped 3 in. drain with a 45 degree wye branch and a 3 1/2 in. close-nipple stub, then resizes the trunk to 6 in. while its branch fitting slides clear of the elbow. Set slide_hosted off to read the refusal that names the fitting, the direction and the distance. Then joins two back-to-back lavatories to one 2 in. riser: the second routes.branch, opposite the first at the same height, makes the sanitary tee a double sanitary tee (or, with long_turn, the double fixture fitting); routes.hostedOn shows the one fitting with both openings, and the trap-arm-length and common-vent rules see both lavatories on it.",
    topics: ["sanitary", "drain", "DWV", "wye", "45 degree", "angleDeg", "trap arm", "short stub", "shortest straight piece", "resize", "resize_stretch", "slideHosted", "slide branch", "refusal", "back to back", "back-to-back fixtures", "double sanitary tee", "sanitary cross", "double fixture fitting", "double wye", "cross", "opposite branches", "same height", "riser", "common vent", "IPC 911", "IPC 706.3", "routes.hostedOn"] },
  { name: "move-stack", title: "Move stack",
    builds: "Draws a sanitary stack with a vent, open stubs and a lateral on a combination wye, then moves the whole stack with plumbing.moveStack. The wye follows the sloped building drain and the lateral keeps its slope.",
    topics: ["plumbing", "move stack", "stack", "riser", "lateral", "building drain", "sloped drain", "combination wye", "slide along trunk", "move_elements", "redline"] },
  { name: "vent-dead-leg-trim", title: "Vent dead leg trim",
    builds: "Draws a 3 in. PVC vent-through-roof riser with a header tee and a capped dead leg below it, trims the leg back to the tee along the riser's own axis (the tee becomes a 90 degree elbow and the cap goes), then raises the terminal 12 in. above the roof.",
    topics: ["vent", "VTR", "vent through roof", "riser", "dead leg", "trim", "extend", "vertical run", "trim back to tee", "tee to elbow", "IPC 905.2", "axis", "routes.trimExtend"] },
  { name: "pipe-plan-offset", title: "Pipe plan offset",
    builds: "Draws a level domestic-water offset with an available 45 degree elbow and an explanatory detail on P-904. Set off_angle to test the refused direct leg first.",
    topics: ["pipe", "offset", "routing", "elbow", "refusal"] },
  { name: "door-schedule-category", title: "Door schedule category", builds: "Create a door schedule with the mark and fire rating fields. An optional control refuses the unsupported door category without staging an edit.",
    topics: ["door schedule", "schedule category", "fire rating", "classes", "refusal"] },
  { name: "piece-mark-schedule", title: "Precast piece-mark schedule",
    builds: "Places six precast columns under two piece marks, one cast 1 in. taller, and schedules them one row per mark (itemize off, grouped by mark) with a count and the summed length and volume of each mark's pieces on its grouped row instead of <varies>.",
    topics: ["piece mark", "precast", "schedule", "itemize", "grouped rows", "combined rows", "count", "totals", "sum", "volume", "qto.volume", "quantity takeoff", "<varies>", "Calculate totals"] },
  { name: "acoustic-treatment", title: "Acoustic treatment and panel cut list",
    builds: "Place three wall panels and a ceiling cloud, change one air gap, swap a reflector for an absorber and compare the native schedule to the cut list.",
    topics: ["acoustics", "acoustic treatment", "absorber", "reflector", "ceiling cloud", "mounting", "cut list"] },
  { name: "inverse-trig-part-formulas", title: "Inverse trig part formulas",
    builds: "Two formula-driven angle markers share y = 1 and the same asin/acos inputs; x = 1 and x = -1 show the two atan2 quadrants. Their schedule reads evaluated atan2, asin, acos and atan parameters.",
    topics: ["parts", "formula", "inverse trig", "asin", "acos", "atan", "atan2", "angle"] },
  { name: "folding-door-mechanism", title: "Folding door mechanism", builds: "Two rigid leaves with a driven jamb pivot and a fold hinge solved by a head track.", topics: ["folding door", "rigid bodies", "joints", "closures"] },
  { name: "folding-door-positions", title: "Folding door positions and travel", builds: "A folding door with flat and folded positions and a travel sweep; places it and sets it to Folded.", topics: ["folding door", "position", "travel", "sweep"] },
  { name: "technical-room-fit", title: "Technical room fit",
    builds: "One fixed equipment instance and two native room outlines. Compares its footprint, named inlet and service envelope while leaving an unmeasurable clearance explicit.",
    topics: ["technical room", "equipment fit", "service clearance", "space", "variants", "coordination"] },
  {
    name: "audience-calendar-review",
    title: "Consultant calendar review",
    builds: "Projects only synthetic consultant dates, showing fixed dates, explicit calendar- and business-day offsets, pending events and estimated windows. Run report-only or preview an unissued review sheet.",
    topics: ["calendar", "dates", "business days", "holidays", "pending event", "estimate", "audience", "consultant", "schedules"],
  },
  {
    name: "discipline-brief",
    title: "Source-pinned discipline brief",
    builds: "A synthetic incoming-evidence board and portable brief, with an optional notes sheet showing confirmed and missing inputs.",
    topics: ["discipline", "intake board", "portable brief", "evidence", "missing items"],
  },
  {
    name: "issue-variants",
    title: "Drawing review variants",
    builds: "Drafts a synthetic floor plan and two explicit review selections. Owner includes two walls and an appendix; submission includes one wall and one page. No issue is made.",
    topics: ["issue variants", "preflight", "owner", "submission", "drawing set", "review", "scope"],
  },
  {
    name: "check-rule-settings",
    title: "Check rule settings",
    builds: "Two rooms whose labels print on the same spot, then a project setting that makes that check an error and loosens one tolerance. Lists the changed rules with their defaults and the values in force. The setting is one staged edit kept in the model.",
    topics: ["lint", "checks", "rules", "rule settings", "severity", "parameters", "project standard", "firm standard", "configure rules"],
  },
  {
    name: "print-proof",
    title: "Proof a printed sheet against the model",
    builds: "A small plan placed on a sheet, then checked with Print Proof: two rooms whose name and number print on the same spot are reported as two collisions, with where they land on the paper.",
    topics: ["sheets", "print proof", "labels", "collisions", "checks", "review"],
  },
  {
    name: "reviewed-title-block",
    title: "Bind reviewed project and contract identifiers",
    builds: "A synthetic native cover and index title block, with separate identifiers and an explicit administrative signature-field exception that never names a signer.",
    topics: ["sheets", "cover", "index", "title block", "contract number", "review", "exception"],
  },
  {
    name: "project-template-preview",
    title: "Value-free project template",
    builds: "One synthetic review sheet comparing two new project structures that keep their numbering, even when an optional discipline is turned off.",
    topics: ["project template", "folder schema", "deliverable numbers", "review policy", "scope"],
  },
  {
    name: "audience-issue-review",
    title: "Preview audience-specific issue blockers",
    builds: "An unissued synthetic sheet with exact blocker locations, without exposing matched text or reading a file.",
    topics: ["sheets", "audience", "issue", "preflight", "workbook", "privacy"],
  },
  {
    name: "external-plot-review",
    title: "Check an external author plot",
    builds: "A synthetic receipt review sheet compares an expected A1 plot with supplied measurements of correct and shrunk content, without pretending to render or read a file.",
    topics: ["sheets", "external plot", "PDF", "scale", "title block", "receipt"],
  },
  {
    name: "procurement-only-ledger",
    title: "Procurement-only work and exclusions",
    builds: "Keeps a non-model workshop line in exact budget and date evidence, excluded from design and sheet scope. Reports evidence without creating any model records.",
    topics: ["procurement", "exclusions", "budget", "schedule", "review", "scope"],
  },
  {
    name: "component-ratings",
    title: "Component ratings",
    builds: "Compares tested output and nameplate input from one exact synthetic variant. Reports exact measured conditions, uncertainty and tested extent, without interpolating or promoting a nameplate line into design performance.",
    topics: ["component ratings at measured conditions", "component", "catalog", "rating", "range", "nameplate", "test conditions"],
  },
  {
    name: "schedule-baseline-rebase",
    title: "Preview nested schedule baselines",
    builds: "A synthetic monthly and nested weekly schedule. The approved January plan stays pinned, the working implementation moves, and preparation stays on its original dates. Previews a synthetic notes sheet by default. Set preview_sample_sheet to false for just the report.",
    topics: ["schedule", "baseline", "weekly", "monthly", "nested", "rebase", "implementation", "anchor"],
  },
  {
    name: "styled-gantt-review",
    title: "Review styled Excel schedule evidence",
    builds: "Two planned bands from a synthetic XLSX, separated by an unknown month, with exact cell citations. Previews a synthetic notes sheet by default. Set preview_sample_sheet to false for a read-only report. Neither mode edits a model schedule.",
    topics: ["xlsx", "excel", "gantt", "schedule", "construction", "cell evidence", "planned bands"],
  },
  {
    name: "duct-bank",
    title: "Duct bank and conduit",
    builds: "A 2 x 3 duct bank of 4 in. PVC buried 3 ft below grade, bending at each way's minimum radius from the add-on's conduit table, with a 90° stub-up into the building. Inside, a 3/4 in. EMT run with one-shot bends and a 30° kick. A site power plan on sheet E-105.",
    topics: ["conduit", "duct bank", "ductbank", "emt", "pvc", "rmc", "raceway", "bend radius", "stub-up", "site electric", "underground", "below grade"],
  },
  {
    name: "campus-discipline-handoff",
    title: "Campus discipline handoff",
    builds: "Read-only studio and data hall handoff. Separates exact native scopes, missing zone evidence and routes outside a building footprint.",
    fixture: "showcase",
    topics: ["campus disciplines", "campus", "scope", "zones", "handoff"],
  },
  {
    name: "campus-footprint-handoff",
    title: "Campus footprint handoff",
    builds: "Reads the Showcase studio and data hall footprints, ready for a separate scaffold with building-scoped levels.",
    fixture: "showcase",
    topics: ["campus footprints", "campus", "footprint", "building identity", "handoff"],
  },
  {
    name: "data-hall-route-review",
    title: "Check data hall route continuity",
    builds: "Independent native cooling supply and return systems and a review sheet. The report distinguishes selected route continuity from approved clearance, capacity or fabrication.",
    topics: ["data hall", "routing", "system", "fittings", "continuity", "pipe"],
  },
  {
    name: "phase-readiness",
    title: "Phase readiness",
    builds: "Shows a shared basis with two reviewers, a matching receipt for one consultant, and a pending handoff for another.",
    topics: ["phase readiness and exact handoff", "phase readiness", "prerequisite", "handoff", "blocked", "freeze"],
  },
  {
    name: "deliverable-matrix",
    title: "Declared deliverables by phase and discipline",
    builds: "Expands a permit template into expected sheets, calculations, reports and editable files, then lays out a synthetic review sheet. Exact receipts, a scoped waiver and matching review evidence stay distinct. Nothing is issued.",
    topics: ["deliverable matrix", "phase", "discipline", "waiver", "receipt", "approval", "sheet review"],
  },
  {
    name: "stage-activity-map",
    title: "Map planned activities to construction stages",
    builds: "A synthetic plan declares primary and reference use of a shared native quantity and keeps payment, procurement and two milestones independent of geometry. Previews a synthetic notes sheet by default. Set preview_sample_sheet to false for just the report.",
    topics: ["construction stage", "schedule", "activity", "quantity", "takeoff", "procurement", "payment", "milestone", "source receipt"],
  },
  {
    name: "funding-scope",
    title: "Funding scope and procurement-only evidence",
    builds: "Reviews a synthetic procurement-only estimate row beside an unmatched row and the exact approved budget. Reports declared estimate subtotals without allocating approved amounts or editing the model.",
    topics: ["funding", "eligibility", "quantity", "procurement", "report", "cost"],
  },
  {
    name: "sized-delta-pricing",
    title: "Price a sized change order line",
    builds: "Prices a 40 ft change using its explicit code and reports an ambiguous legacy row as unpriced.",
    topics: ["cost", "change order", "quantity delta", "classification", "size"],
  },
  {
    name: "budget-reconciliation",
    title: "Budget and estimate reconciliation",
    builds: "Compares exact approved budget and detailed estimate snapshots, separating missing lines, explicit rounding tolerance, and material differences without editing the model.",
    topics: ["budget", "estimate", "cost", "rollup", "reconciliation", "rounding", "pin"],
  },
  {
    name: "power-variant-paths",
    title: "Power variant paths",
    builds: "Read-only comparison for a saved Showcase load. A retained grid connection reaches the selected load via a declared transfer, contrary to the island alternative. Missing source evidence stays unresolved; no operation or safety claim.",
    fixture: "showcase",
    topics: ["compare declared grid and island source paths", "power variants", "grid", "island", "source path", "pinned source"],
  },
  {
    name: "power-scenario",
    title: "Power scenario",
    builds: "Reviews AC/DC interfaces, a native load and a separately named monthly energy scenario.",
    fixture: "showcase",
    topics: ["PV", "storage", "generator", "energy", "backup"],
  },
  {
    name: "material-flow-variants",
    title: "Material flow variants",
    builds: "Compares a shortcut and detour against named receiving, staging and corridor spaces in a saved synthetic production model. If the records are absent, leaves the result unresolved.",
    topics: ["compare directed routes within a saved plan outline", "material flow", "directed path", "edge margin", "saved variant"],
  },
  {
    name: "material-flow-review",
    title: "Material flow review",
    builds: "Reads two selected Showcase rooms as a synthetic handling flow and prepares a versioned footprint receipt without editing the model.",
    fixture: "showcase",
    topics: ["material flow", "production", "receiving", "storage", "coordination"],
  },
  {
    name: "change-order-pricing",
    title: "Change order priced with each party's own book",
    builds: "Prices one change order's shared quantity lines with an owner estimate and a GC bid, each read only by its own party. A line a book has no rate for is named as unpriced, never $0. Report-only; nothing is stored in the model.",
    topics: ["change order", "cost", "price book", "quantity delta", "owner", "gc", "no price", "5d"],
  },
  {
    name: "quantity-handoff",
    title: "Quantity handoff with PDF reference evidence",
    builds: "A model wall, a takeoff schedule and count, length and area from a synthetic calibrated PDF page. The length is reviewed and the other measurements stay pending.",
    topics: ["quantities", "takeoff", "handoff", "PDF", "reference measurement", "review"],
  },
  {
    name: "bulk-group-review",
    title: "Bulk group review",
    builds: "Draws three walls in different groups and previews the one eligible group assignment without applying it. One wall is locked, one is already in the target group, and the level is incompatible.",
    topics: ["group", "selection", "bulk edit", "lock", "partial"],
  },
  {
    name: "markup-notes",
    title: "Markup notes",
    builds: "Draws a sheet with three hand-drawn review marks, finds the strokes that have no note with markups.list, writes one with markups.setNote and queues a check-set image where every mark prints its note beside it.",
    topics: ["markups", "markup note", "check set", "redline", "review", "print note", "sheets"],
  },
  {
    name: "wall-gap-review",
    title: "Review a short wall gap",
    builds: "Draws an open room with a short wall-end gap and reports one verified extension, leaving the walls as drawn for review.",
    topics: ["walls", "room from walls", "wall gap", "repair preview", "architecture"],
  },
  {
    name: "wall-type-swap",
    title: "Change a wall's type",
    builds: "Draws two 4 7/8 in partitions and retypes one to the 8 in CMU with building.setType: it takes the CMU's name and its 7 5/8 in (194 mm) thickness. Reports both walls.",
    topics: ["walls", "wall type", "retype", "type swap", "thickness", "cmu", "partition", "architecture"],
  },
  {
    name: "action-receipt-review",
    title: "Exact model action review",
    builds: "Stages a synthetic notes sheet using an exact action receipt. The file request is listed as excluded, and no model revision changes until ordinary approval. A report-only option avoids edits entirely.",
    topics: ["action receipt", "approval", "preview", "review inputs", "excluded file"],
  },
  {
    name: "grouped-lengths",
    title: "Grouped lengths",
    builds: "Create a window using a metric width or read W101 on the metric Showcase Window Schedule. Check the grouped feet and inches from a site measurement too.",
    topics: ["units", "length", "metric", "parse", "schedule", "grouped numbers"],
  },
  {
    name: "plan-picks",
    title: "Crossing walls",
    builds: "Draws two crossing walls in a small plan, then reports the two authored elements the drawing can pick at the crossing.",
    topics: ["walls", "plan", "overlap", "selection", "pick"],
  },
  {
    name: "small-office",
    title: "Small office",
    builds: "Two floors of a 40 x 30 ft office: exterior and interior walls, doors and windows, rooms found from the walls (open office, conference, office), and a plan of each floor on its own sheet.",
    topics: ["office", "walls", "rooms", "doors", "windows", "levels", "sheets", "floor plan", "architecture"],
  },
  {
    name: "door-trim",
    title: "Door trim",
    builds: "A door schedule rounds the length of two jambs and a head to whole feet. Read the same estimate for D104 on Showcase sheet A-103.",
    topics: ["door schedule", "round", "formula", "trim"],
  },
  {
    name: "door-schedule-handing",
    title: "Door schedule handing",
    builds: "One glazed swing door with four panes. Flips the hinge, reads the horizontal and vertical dividers and checks the A-103 Door Schedule, or verifies D102 on Showcase.",
    topics: ["architecture", "door schedule", "handing", "glazed leaf", "glass door", "divided glazing", "glazing dividers", "add-on field", "sheets"],
  },
  {
    name: "rooftop-unit",
    title: "Rooftop unit",
    builds: "A 10 ton rooftop unit built as a part type, placed on the roof, its supply and return ducts sized from airflow and routed down into two rooms, every duct tagged, and an equipment schedule on a sheet.",
    topics: ["rooftop unit", "rtu", "ducts", "duct sizing", "hvac", "mechanical", "equipment schedule", "tags"],
  },
  {
    name: "plumbing-riser",
    title: "Plumbing riser",
    builds: "Toilet rooms on two floors with their fixture units counted, branches, a stack and a building drain sized by the plumbing code and sloped 1/4 in per ft, the fixtures connected, water demand from the Hunter curve, and the drain tagged with size, slope and the fixture units it carries.",
    topics: ["plumbing", "riser", "stack", "building drain", "dfu", "wsfu", "fixture units", "slope", "sanitary", "pipe.carries.dfu", "drain tag", "outfall"],
  },
  {
    name: "feeder-schedule",
    title: "Feeder schedule",
    builds: "Lists the two feeders using F225 and updates their shared description on Showcase E-101. Add a remarks column in Edit template to see the change.",
    fixture: "showcase",
    topics: ["edit feeder type", "feeder schedule", "save_catalog_entry", "electrical catalog", "remarks"],
  },
  {
    name: "electrical-room",
    title: "Electrical room",
    builds: "A one-bedroom unit: walls and rooms, a panel, receptacles placed by NEC 210.52 wall spacing, one circuit per room from a room template, and the panel schedule on a sheet with the code's demand factors.",
    topics: ["electrical", "receptacles", "panel", "panel schedule", "circuits", "nec 210.52", "power plan"],
  },
  {
    name: "demand-profile",
    title: "Demand profile",
    builds: "One panel's load worked three ways: the code's standard method, a project profile derived from it with one line changed and the engineer's reason on that line, and a whole project profile whose formula rule reads the floor area as a fact. Then the derived profile is saved in the project as a demand_profile catalog record, read by name, and the panel schedule is printed under it. Last, the panel names the profile as its own with a reason, so its schedule and reads follow it.",
    topics: ["demand profile", "demand factors", "load calculation", "electrical.loads", "panel loads", "override", "formula", "facts", "diversity", "firm standard", "save demand profile", "demand_profile", "project profile"],
  },
  {
    name: "change-equipment-type",
    title: "Change equipment type",
    builds: "A fused disconnect placed as P2, then changed to a 225A main-breaker panelboard. The part stays where it was; the panelboard's parameters and single-line symbol follow the new type.",
    topics: ["change type", "panelboard", "disconnect", "single line", "equipment"],
  },
  {
    name: "service-runs",
    title: "Service runs",
    builds: "Read the HP-1 feeder's assigned conduit and the unassigned transformer feeder. Preview clearing or restoring the HP-1 coordination span without rewiring the panels.",
    fixture: "showcase",
    topics: ["feeder", "service link", "conduit", "raceway", "assign", "clear", "realizedBy"],
  },
  {
    name: "draco-coffee-table",
    title: "Draco coffee table",
    builds: "Inspect the shared coffee table on Showcase A-101 or attach a replacement GLB while retaining its fallback geometry and plan symbol.",
    fixture: "showcase",
    topics: ["coffee table", "draco", "glb", "visual asset", "rendering", "furniture", "showcase"],
  },
  {
    name: "undo-delete-keeps-phase",
    title: "Undo a deletion in a different group and phase",
    builds: "On Showcase E-001, prepare and inspect an isolated review wall, delete it in another active group and phase, then undo your own delete. Check the implicit defaults and explicitly authored membership.",
    fixture: "showcase",
    topics: ["undo", "delete", "restore", "active group", "active phase", "wall", "showcase"],
  },
  {
    name: "mechanical-details",
    title: "Mechanical details",
    builds: "Two permit-ready CAD mechanical details (RTU on 14 in insulated roof curb with concentric diffuser dog-leg, and ceiling toilet exhaust fan with 6 in hooded exterior wall cap) using halftone/screened hatches, mechanical 2D components, break lines, CAD dimensions, aligned callout stacks, and automated overlap QA on sheet M-501.",
    topics: ["mechanical details sheet", "drafting", "detail view", "rtu curb", "exhaust fan", "louver", "callout", "hatch", "cad"],
  },
  {
    name: "civil-site-constraints",
    title: "Civil site constraints",
    builds: "Creates a synthetic terrain, parcel, phase limits, access and drainage lines, and a utility run. Checks exact native evidence against supplied criteria and reports missing external evidence separately.",
    topics: ["review pinned civil site constraints", "civil", "site constraints", "parcel", "phase", "access", "drainage", "utility cover", "datum", "evidence"],
  },
  {
    name: "terrain-wall-contact",
    title: "Check terrain against an exterior wall",
    builds: "Checks a 50 mm setback in the terrain along one stretch of wall and a 150 mm dip below a sloping design line along another.",
    topics: ["civil", "terrain", "grading", "tin", "exterior wall", "junctions"],
  },
  {
    name: "civil-site",
    title: "Civil site grading, CRS & storm profile",
    builds: "Sets projected NAD83/NAVD88 CRS (US survey feet), imports existing and proposed LandXML 1.2 TIN surfaces onto a Site level, samples terrain elevation, computes prismoidal cut/fill earthwork, and lays out a Site Grading Plan (C-101, 1\" = 20') and 10x vertically exaggerated Storm Sewer Profile (C-301, 1\" = 50' H, 1\" = 5' V).",
    topics: ["civil", "grading", "landxml", "tin", "cut and fill", "earthwork", "site plan", "contours", "crs", "ftus", "profile view", "storm profile", "hgl"],
  },
  {
    name: "fuel-gas-hybrid-pressure",
    title: "Fuel gas (hybrid 2 psi / 7 in. w.c.)",
    builds: "A commercial kitchen and mechanical room supplied at 2 psi natural gas through a line pressure regulator to 7 in. w.c. appliances, with shutoff valve, drip leg, combustion exhaust/intake venting, IFGC 2021 zone-by-zone gas sizing, and a plan, live riser diagram, and gas schedules on sheet P-401.",
    topics: ["plumbing", "fuel gas", "gas", "hybrid pressure", "2 psi", "regulator", "ifgc", "gas sizing", "combustion vent", "riser"],
  },
  {
    name: "domestic-water-recirc-pressure-loss",
    title: "Domestic water, DHWR loop & pressure loss",
    builds: "A commercial domestic water service with hydrant flow test curve, RPZ backflow preventer, water heater, expansion tank, insulated DHW/DHWR recirculation loop with balancing and check valves, IECC pipe insulation schedule, IPC pipe sizing & pressure-loss report, and a plan, riser diagram, and fixture schedule on sheet P-201.",
    topics: ["plumbing", "domestic water", "dhwr", "recirculation", "rpz", "backflow", "pressure loss", "flow test", "water heater", "insulation", "riser"],
  },
  {
    name: "commercial-kitchen-dwv-grease",
    title: "Kitchen DWV, grease & indirect waste",
    builds: "A commercial kitchen and restroom core with segregated sanitary waste, dedicated grease waste through an inline 100 gpm grease interceptor, separate clear-water/indirect waste, named soil stack, IPC 708 cleanout spacing, under-slab DWV plan (negative viewBottom, non-negative viewDepth), live riser diagram, and fixture schedule on sheet P-101.",
    topics: ["plumbing", "dwv", "sanitary", "grease waste", "grease interceptor", "indirect waste", "cleanouts", "stack", "under-slab", "riser"],
  },
  {
    name: "thermal-design-day-receipt",
    title: "Thermal design day receipt",
    builds: "Authors one synthetic conditioned zone and two explicit typed Fahrenheit design days. Reports the EnergyPlus input digest, zone map, converted SI values and missing authored facts without running a solver.",
    topics: ["EnergyPlus", "thermal", "engineering", "design days", "native solver receipt", "SI units"],
  },

  {
    name: "typical-bath-group-stack",
    title: "Typical bath group stack",
    builds: "A three-storey soil stack and building drain with typical bath-group load points from a load template (5 DFU, 3 in. waste connection) instead of drawn fixtures, drains laid at the nominal 1/8 and 1/4 in per ft, and plumbing.sizeSystem's proposal showing no drain below a bath group under 3 in.",
    topics: ["plumbing", "typical unit", "load template", "bath group", "bathroom group", "load point", "soil stack", "stack", "sanitary", "dfu", "water closet", "minimum drain size", "waste connection", "size system", "slope"],
  },
  {
    name: "export-3d-object",
    // Spelled as its name, so the reference index lists the name alone and keeps its size budget.
    title: "Export 3D object",
    builds: "Air handler in a room with fine GLB/OBJ exports (isolated unit + room).",
    topics: ["export", "export 3d", "3d export", "exportmodel", "3d", "glb", "gltf", "obj", "stl", "sketchup", "blender", "rhino", "cad", "mesh", "part"],
  },
  {
    name: "native-equipment-interface",
    title: "Native equipment interface",
    builds: "Places mounted equipment on two synthetic levels. Compares the same facing ports before and after a native join, reports a different opening as incompatible, and leaves a missing route unresolved.",
    topics: ["equipment mounts and joins", "subsystem", "native equipment", "connector", "mount", "pose", "reciprocal link"],
  },
  {
    name: "native-subsystem-layout",
    title: "Native subsystem layout",
    builds: "Places two synthetic assemblies on different levels. The greenhouse has hydronic and gutter routes, a screen and climate connector reference, and an unresolved fertigation route. A separate mechanical room uses the same contract for supply air.",
    topics: ["native subsystem routes", "subsystem", "native equipment", "connector", "service zone", "reference", "route evidence"],
  },
  {
    name: "sheet-table-graphics",
    title: "Sheet table graphics (keynotes, schedules & legends)",
    builds: "A mechanical sheet M-101 demonstrating unified SheetTableGraphics across Plan Reference Notes (hex key badges, column headers, groups, zebra striping), an equipment schedule, and a live model legend.",
    topics: ["table graphics", "keynotes", "plan reference notes", "keynote badge", "schedule", "legend", "borders", "zebra stripe", "sheets"],
  },
  {
    name: "opening-effective-sill",
    title: "Opening effective sill",
    builds: "Places two windows without instance sills (900 mm default and 1100 mm inherited) and shows how to reproduce the refusal when the inherited sill puts the head above the wall.",
    topics: ["window", "hosted opening", "sill height", "type inheritance", "wall fit"],
  },
  {
    name: "sleeve-openings",
    title: "Wall sleeve and floor openings",
    builds: "Route a cold water pipe through a hollow sleeve in a round wall bore and cut round and rectangular floor penetrations.",
    topics: ["sleeve", "penetration", "wall opening", "floor opening", "core drill", "pipe", "slab", "coordination"],
  },
  {
    name: "wall-junctions",
    title: "Wall-to-roof junctions",
    builds: "Checks an uncovered span in plan with checks.clashReport({ types: [\"junctions\"] }) and verifies the repair, then shows a wall bound to a gable roof peaking under its off-centre ridge.",
    topics: ["wall", "roof", "gable", "ridge", "junctions", "surface binding", "coordination", "lint", "coverage", "clearance"],
  },
  {
    name: "wall-end-attachments",
    title: "Check an intended wall-to-wall junction",
    builds: "Binds a partition end to a wall face, checks the gap that opens when the wall becomes thinner, and clears the attachment to record a deliberate gap.",
    topics: ["wall", "tee", "wall end", "attachment", "junctions", "coordination"],
  },
  {
    name: "wall-floor-junctions",
    title: "Wall-to-slab junction",
    builds: "Checks a 150 mm difference from the intended wall-base height when a raised slab cannot be followed, then verifies the repair with the 40 mm planned offset preserved.",
    topics: ["wall", "floor", "slab", "wall base", "junctions", "surface binding", "coordination", "clearance", "offset"],
  },
  {
    name: "wall-top-slab-clearance",
    title: "Wall head below a named slab",
    builds: "Lowers a slab until the wall top cannot follow, checks the 120 mm difference from its intended height, then restores the slab with the designed 20 mm clearance.",
    topics: ["wall", "wall top", "structure above", "slab underside", "junctions", "clearance", "offset"],
  },
  {
    name: "clashes-near-ids",
    title: "Check clashes near new pipes",
    builds: "Draws a pipe across an existing one, a clear pipe 60 m away and an unrelated crossing between them. `checks.clashes({ ids })` at the default scope finds the crossing near the new pipes only.",
    topics: ["clash", "clashes", "ids", "near", "scope", "new work", "pipe", "coordination", "clash report"],
  },
  {
    name: "parking-ramp",
    title: "Parking ramp",
    builds: "Draws four 59.5 ft double tees and two spandrels sloping 5% from Level 1 with a 3 in topping that slopes with them, reads the topping's top mid-ramp (533 mm) and the members' sloped lengths, and shows a too-steep floor refused in words.",
    topics: ["ramp", "parking ramp", "parking garage", "sloped beam", "sloped floor", "slope", "double tee", "precast", "topping", "spandrel", "start offset", "end offset", "structure"],
  },
  {
    name: "stair-arrival",
    title: "Check a stair at its upper slab",
    builds: "Binds a stair to its upper slab, extends the opening by 500 mm and restores it. Reports both the arrival status and the junction findings at each step.",
    topics: ["stair", "arrival", "slab", "opening", "junctions", "coordination"],
  },
  {
    name: "prestressed-double-tee",
    title: "Prestressed double tee check",
    builds: "A field-topped 12DT34-like double tee over a 60 ft parking bay, checked with struct.prestressed_member to ACI 318-19: strand stresses, concrete stresses at transfer and service (Class U / T / C), φMn against Mu, 1.2 Mcr, shear at h/2, camber with the PCI long-time multipliers and live-load deflection. The same check goes on sheet S-502 as a live calculation block that reads the span from the tee. Needs licensed review.",
    topics: ["structural", "precast", "prestressed", "pretensioned", "double tee", "12DT34", "inverted tee", "parking garage", "strand", "camber", "transfer stress", "ACI 318", "PCI", "flexural strength", "phi Mn", "calc block", "struct.prestressed_member"],
  },
  {
    name: "drawing-evidence",
    title: "Exact drawing and worksheet evidence",
    builds: "Two distinct readings pinned to a synthetic PDF page region and worksheet cell. A separate OCR draft remains in the Storybook review queue.",
    topics: ["page evidence", "worksheet cell", "pdf region", "ocr review", "decision provenance", "storybook"],
  },
];

export const KIT_EXAMPLES: readonly KitExample[] = ABOUT.map((a) => ({ ...a, source: KIT_EXAMPLE_SOURCES[a.name] ?? "" }));

export function kitExample(name: string): KitExample | undefined {
  const key = name.trim().toLowerCase().replace(/\.ts$/, "");
  return KIT_EXAMPLES.find((e) => e.name === key);
}
