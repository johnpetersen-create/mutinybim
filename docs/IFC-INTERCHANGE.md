# Headless IFC exchange and independent readback

`mutiny export ifc` still writes IFC4X3_ADD2 by default. Use `--schema IFC4` to explicitly request the bounded exchange profile. The profile shares the native writer's STEP construction, but has its own source gate, target layout and value checks before serialization. It does not relabel an already written IFC4X3 file.

The IFC4 profile accepts simple straight, centred, constant-height walls on named storeys and their rectangular hosted doors and windows. It writes the explicitly supported wall/opening fields, the local and shared placement frames, storey and opening relationships, and organization phase metadata. It refuses physical kinds outside that profile, unknown element fields, named types, unsupported enumerations, and extended site data such as climate or benchmarks. Sheets, views and decision records are not IFC products and are outside the claim. It does not substitute geometry or switch schemas on failure. Unsupported input leaves the target untouched.

The bounded export refuses project names, project numbers, combined building names, storey names, wall types and opening marks that exceed the writer’s 255-character limit. The building name includes the space between a project number and name. A saved line placement must agree with the wall endpoints within 0.1 mm. Hosted openings must fit within their wall and their saved centres must agree with the offsets along that wall. A refusal leaves an existing output file untouched. Local IFC exports in either schema refuse to replace the model file being exported.

## Services on a surveyed site

For a small coordination file the IFC4 profile also accepts straight round or rectangular supply, return and exhaust ducts (`supply_air`, `return_air`, `exhaust_air`), heating water (`heating_water_supply`, `heating_water_return`), domestic water (`domestic_cold_water`, `domestic_hot_water`, `domestic_hot_water_return`), and storm pipes (`storm`, `civil.storm`), with two-port elbows. Each joint must point back to its mate on the same storey and system. Each system must have exactly its authored members. The straight pieces are swept solids and the elbows are open tessellated surfaces. Insulation, branches, flex and other services remain outside this profile.

A named metre CRS may include horizontal and vertical datums and a grid scale of 1. IFC4 applies one scale to all three axes. The project grid factor acts horizontally, so any other factor is refused before writing a file to preserve elevations. Scripts request this profile with `documents.exportModel(ctx, { format: "ifc", schema: "IFC4" })` for the whole model or `documents.exportModel(ctx, { format: "ifc", schema: "IFC4", scope: { level } })` for one compliant storey (refused with a reason and writing nothing if any element on that storey is outside the profile). The writer emits one closed prism for each terrain triangle. Use the example from Showcase G-938 in a separate blank model. The full Showcase contains unsupported products.

```sh
node packages/bim-cli/bin/mutiny.mjs new services.model.json --example ifc-interchange-services-site
node packages/bim-cli/bin/mutiny.mjs export ifc services.model.json --schema IFC4 --out services.ifc
node packages/bim-cli/bin/mutiny.mjs export ifc services.model.json --out services43.ifc
python packages/bim-ifc-witness/interchange/review_services_site_ifc.py services.ifc --compare services43.ifc --negative-controls
```

The optional IfcOpenShell check compares the six joints, 18 ports, service bodies, survey frame and two terrain prisms to the example inputs. It also removes a joint and expects verification to fail. The two schemas differ in their coordinate-list layout and the default writer retains its original site transform.

## Equipment on ducts and water pipes

The profile writes air terminals (`IfcAirTerminal`), mechanical equipment (`IfcUnitaryEquipment`), and pipe-connected equipment — pumps (`IfcPump`), water heaters / boilers (`IfcBoiler`), tanks (`IfcTank`), water meters (`IfcFlowMeter`), valves (`IfcValve`), and plumbing fixtures (`IfcSanitaryTerminal`) — joined to supported supply, return, or exhaust ducts and supported water pipes. Each piece is written with its own type, its duct and pipe ports nested in it (`IfcRelNests`), a port joint at each connected run end (`IfcRelConnectsPorts`), and membership in every joined run's system (`IfcRelAssignsToGroup`).

Equipment bodies may be a single fixed primitive (`box`, `cylinder`, or `extrusion`, written as `SweptSolid`) or a loaded modeled body (`def.model` when the geometry engine or mesh file is loaded, written as closed `IfcTriangulatedFaceSet` `Tessellation` with no box fallback), placed as drawn or mounted (`turned_over` or `on_side`). Pipe accessories and plumbing fixtures may carry `default_connection_type` or `heater_kind` type classifiers that map to supported IFC4 water equipment classes. Unloaded modeled bodies, multi-primitive fallback boxes, unsupported parameters, positions, clearances, sections, performance curves, operating schedules, custom materials, schematics, datum frames, interactive behaviors, hosts, values, served links, direct part-to-part joints, unused types, or unsupported connectors stop the export with the reason and write no file. Showcase G-943 describes the supply-air example; `ifc-interchange-mep-equipment` covers return/exhaust air, mounted terminals, pipe-connected pump/water heater/AHU, and level-scoped IFC4 export.

```sh
node packages/bim-cli/bin/mutiny.mjs new equipment.model.json --example ifc-interchange-equipment
node packages/bim-cli/bin/mutiny.mjs export ifc equipment.model.json --schema IFC4 --out equipment.ifc
node packages/bim-cli/bin/mutiny.mjs new mep-equipment.model.json --example ifc-interchange-mep-equipment
node packages/bim-cli/bin/mutiny.mjs export ifc mep-equipment.model.json --schema IFC4 --out mep-equipment.ifc
```

## Cable tray and busway with their bends

The profile also writes an open data cable tray (`electrical.data_tray`) and an enclosed busway coordination envelope (`electrical.busway_path`), the two profile paths described in [data hall routing](DATA-HALL-ROUTING.md). Tray straights are `IfcCableCarrierSegment` CABLETRAYSEGMENT and its bends `IfcCableCarrierFitting` BEND, on a DATA system with cable carrier ports. Busway straights are `IfcCableSegment` BUSBARSEGMENT and its bends a user-defined `IfcCableFitting` named as a coordination envelope, on an ELECTRICAL system with cable ports. Straights are swept solids and bends are open tessellated surfaces, as for ducts. A tray needs a wall thinner than its height and half its width. A busway envelope has no wall. Only the registered 90° plan bend of each path is written, joined at both ends on the same storey and system. Branches, rises, caps, devices, other turns and a piece on another path's system stop the export with the reason. The busway is not a product, and nothing here rates capacity, fill or clearance. Showcase G-960 draws both paths and their bends in plan and lists their IFC classes.

```sh
node packages/bim-cli/bin/mutiny.mjs new tray-busway.model.json --example ifc-interchange-tray-busway
node packages/bim-cli/bin/mutiny.mjs export ifc tray-busway.model.json --schema IFC4 --out tray-busway.ifc
```

## Text and remote models

The bounded IFC4 profile rejects unpaired UTF-16 surrogates in STEP attributes. Both exporters write supplementary characters as STEP `X4` escapes so independent readers can recover the original text.

A [remote export](../packages/bim-cli/README.md#remote-models) uses the same local writer on the downloaded snapshot. Choose the bounded profile with `mutiny export ifc --model <id> --schema IFC4 --out building.ifc`. An unsupported snapshot leaves the output untouched.

## Write moved objects back onto the original file

`mutiny export ifc <model> --base <original.ifc> --out <new.ifc>` starts from the IFC file the model was imported from instead of writing a new one. Objects nobody touched keep their bytes. An object that was moved gets a new placement and nothing else. With no change at all the output is the original file, byte for byte.

It imports the original again and compares the imported records with the model. A change to them other than a move stops the export, names the objects and writes no file: a new size, recess, phase, group, construction stage, type, value or level, a new or copied object, a new or removed connection, or a record of the model's own that an ordinary export would write and the file doesn't have, such as grid lines or a true north. Without [the import's record](#with-the-imports-record), it can't tell whether you added that before or after the import. **Most wall moves stop too**, because moving a wall also stretches the walls, slabs and ceilings joined to it. Beams, columns, pipes and ducts can't be moved yet, equipment joined to pipes or ducts stops because they are carried along, and so does a model with two imported IFC files in it. Doors, windows, furniture and equipment that isn't joined to anything are what it suits today.

- Moving an object requires one project length unit with a known, positive conversion to millimetres. For example, a yard defined as three feet moves the object 914.4 mm per file unit. If nothing moved, the exporter can return the original bytes without converting distances.
- A door slides with its own hole. A moved wall takes its doors, windows and holes along, and equipment takes its ports. Anything else placed relative to a moved object stays where it was, and the report names it.
- An object, level, type, property set or material of the file that isn't in the model stays in the file, with a warning that names it. The import didn't bring it in, or it was deleted since; the model doesn't show which.
- A level, material or layer set the model had before the import, and that the import used, keeps what it is in the model, and the file keeps its own. The report names those that differ and says how, and those it couldn't compare with the file, such as one that only a column's material text names. So such a level can be renamed after the import. These still stop, with `--keep-original` too: raising or lowering it when the objects on it show it, as walls do, two levels that swapped names, a new name the file uses for another storey, renaming a level when another level of the model within 50 mm of the storey comes before it (the import would take that one), and renaming a level the import made. The error names the level when objects with property sets no longer read back because of it.
- Locks don't stop the export. The report says they aren't in the file.
- A model whose active phase or group wasn't the default when the file was imported stops, because every object got that phase or group. `--keep-original` doesn't change that.
- If the link was moved or turned before the import, give its place with `--base-placement x,y,z,degrees` (metres, then degrees). When every object is off by one shift, the error suggests the numbers. **Use them only if the link was moved in the app.** An original whose storey was shifted sideways with everything on it looks the same, and is accepted with those numbers. The report names the place that was used. A model where you moved every object by one shift looks the same, so it stops too.
- The link's place is where the linked IFC sat in the model when it was imported. An object without property sets doesn't show it for sure, because somebody can have moved that object to where the file has it. So without `--base-placement`, when only such objects are in place and more others are moved or turned together, the export stops. If the link was moved before the import and not since, read its exact place in the app: **Linked models**, then **Adjust position**. The app shows where the link is now, not where it was at the import, and for a link that MutinyBIM placed by itself, such as from Autodesk Docs in an app that offers that, only the adjustment to that place. The error also suggests a place to try. **That number is wrong if those objects were also moved in the model**, and it is rounded, so it can miss the exact place. Untouched objects can then seem to differ, and the export asks for `--keep-original`; give the exact place first. If the link was never moved and you moved those objects together, give `--base-placement 0,0,0,0`; the error leaves that out when objects with property sets don't fit there. When no more are moved together than are in place, the moves are written with the link at 0,0,0,0. Whenever something is written as moved and only such objects support the place, given or not, the report says that nothing certain shows it. With the import's record none of this is needed.
- `--schema`, `--name` and `--time` aren't allowed with `--base`: the original decides them. Its header and owner history stay as they are.

### With the import's record

An import now leaves [a record of itself](#what-an-import-remembers) in the model. With it the export guesses less. Compared with a model without one, more goes through only where the record shows that a thing wasn't touched, or that a difference was there before the import:

- **The file has to be the one that was imported**, by its SHA-384. Another one always stops the export, with `--keep-original` too, and the error gives both digests. **A file that another program opened and saved again is a different file, even if nothing in it was changed.** Give the file that was imported, or export without `--base`.
- **The link's place comes from the record.** `--base-placement` isn't needed, and another place than the recorded one is refused. Moving every object by one shift isn't mistaken for a moved link.
- **The file is imported again beside the levels, materials and layer sets as they were then, with the same choices for its pipes.** So a new name for a level the model had, two levels that swapped names, a level or material added since, and pipes whose product or size was chosen don't stop it.
- **The phase and group that were active then aren't an edit.** Another one given since is.
- **Grid lines, phases, groups and a true north from before the import are left out of the file, and the report names them.** One added or changed since stops the export. Of the site, only the true north and shared coordinates are compared; the report says so.
- **A type, material, layer set or system nobody edited goes through**, even when this version reads it differently, and the report names it. **An edited one needs `--keep-original`, and the report then says it was edited in the model and isn't in the new file.** The same goes for a material or layer set the model had before, if the import used it or an imported object or layer set uses it now. One the import used that was deleted since stops the export. One made after the import that imported objects use, such as through a column's material text, needs `--keep-original` too.
- An object without property sets follows the rules below for one with a mark.
- **A slab an older version squared off goes through when nobody edited it.** Such a slab has a slanted edge. It used to come in as a flat slab, and this version keeps its exact shape as a generic model. The report names it, and the file keeps its own.
- **A level of the model's own that was raised, lowered or deleted since, with imported objects on it, always stops the export**, because the file has them at the old height. Any other change to such a level is named in the report. A level the import made can't be renamed or raised, as without a record.

The record is never trusted over the model and the file. If they don't bear it out, if it left out the levels or doesn't know where a storey went, if the model has two records of the import, or if two levels have one name, the export works as without a record, and the report or the error says why. The digest is still checked, and no other place for the link is taken than a recorded one. If the model or the file contradicts the record, or its records have the link at different places, the link's place has to be given with `--base-placement`, and the export stops until it is, unless the link sat at 0,0,0,0 by all of them. If a rounded value matches several recorded places, give one exactly. The export uses the recorded coordinates. In the other cases it is still taken from the record. When only the fingerprints were too big to keep, as in a large model, the rest still counts, and a type or material that differs can't be told from an edit. **A damaged record counts as none, its digest too**, and the report says it was damaged.

### When the importer has changed

MutinyBIM's importer changes often, so a model imported a while ago can read differently from its own file now:

- **An object with property sets carries a mark of how it was imported.** When the mark still fits, nobody edited the object. A property set moves from its object to a shared record when this version brings in another object that uses it, and that doesn't count as a difference. If the file only gives more for it now, such as a material, a room's height or another branch on a pipe, it stays as the file has it and the report names it. A wall, slab or room that stood on its level when it was imported and is above or below it in the file stops the export: the file was edited since. When the model doesn't show where the object stood, such as a room imported before rooms kept their height, it needs `--keep-original`.
- When an earlier import created an opening that the current importer skips, its GlobalId must still name one product in the file. If two records for that ID disagree about the move, the export stops even with `--keep-original`.
- **An object you moved or edited that also reads differently now stops the export**, because the edit can't be told apart from the difference. So does an object whose place, level or property sets don't match the file. The mark holds only the level's name, so the level itself is compared too: it has to stand at the height the file gives. Renaming a level keeps the marks of the untouched objects on it. What a pipe or duct carries is worked out from what it serves, so a new load on it doesn't count as an edit to it. The file keeps its original measurements. If the flow differs from the calculated flow at import, or an older import lacks that value, the export report and BIMScript's `ifc.keptSets` (`flowWarning`) flag any kept flow, velocity or pressure drop as source only. Recalculate these for the current loads even when `quantitiesCurrent` says the shape still matches.
- **Materials, layer sets, types, systems and shared property sets carry no mark.** When one differs, or the objects use one that the file no longer leads to, the export stops and names it. It also stops for an untouched object the file gives another value for (such as a door's swing), has up to 0.1 mm from where it was imported, or that this version no longer reads. An object without property sets that is up to 0.1 mm from its place in the file stops the export too: older versions rounded places differently, and that can't be told from a small move. Add `--keep-original` to keep the original file's version of all of these. The report names them again. **An edit you made to one of them is then not in the new file.** The option lets no other change through: a pipe moved to another system still stops the export.
- A slab with property sets that an older version squared off needs `--keep-original` when nobody edited it. With the import's record it doesn't, unless the file cuts separate openings into it: this version leaves such a slab in the file, so it needs the option either way. An edited one always stops the export. Without the record, only the box round such a slab is compared with the file, to 0.1 mm, so another slant within it doesn't show. If the box differs, the export stops. One whose sides reached up to 10 mm past its outline also stops without the record, and so does one whose link was placed at another height than its level. One such slab alone shows where the link sat only when nothing else was moved, because its box looks the same with the link turned round its middle.
- An object with no property sets has no mark, so any difference in it stops the export. Then import the original again into a new model, or export without `--base`.
- An object that came in without a joint, because the model refused the piece it was joined to, counts as untouched. Its mark still fits, or it is the one an older version left there. If this version lets that piece in, the object reads differently now and needs `--keep-original`; with the mark an older version left, the export stops.

### What it can't tell you

- **Linked objects**, the ones the import left in the file, are taken from the original as they are. If they were edited in that file since the import, or an older version converted one and it was deleted from the model, nothing in the model shows it. With the import's record the file is known to be the one that was imported, so only a deleted object can go unseen. The command prints the original's SHA-384 so you can check which file it was.
- The file is read again with the model's add-ons as they are now. A change to those since the import can't be seen, and the report names them, unless the import's record shows they are the same.
- Changes to the project's settings aren't checked or carried over. Records an ordinary IFC export doesn't write, such as views, are counted in the report. So are construction stages of the model's own: only an export that asks for the work schedule (`include4d`) writes those, and it can't be combined with `--base`. Room boundaries and wall connections in the file still describe a moved object where it was.

Known limits without the import's record: the export can stop although nothing would be lost, when the model has a phase or a material of its own from before the import, or when a material, layer set or level was added since that has a name or height the file also uses. A model with pipes whose product or size was chosen at the import can stop, because the file is read again without those choices. With `--keep-original` it can go through, and the pipes stay as the file has them. If such a pipe was deleted from the model, it is still in the new file and the report doesn't name it. An object with property sets that was moved before its level was renamed stops too; give the level its old name for the export. When this version no longer reads an object, a group, phase or construction stage that was taken off it since the import doesn't show.

Known limits with and without it: an object without property sets that an older version rounded, and that you then move further than 0.1 mm, can end up to 0.05 mm out in x and in y. An object the file places along an alignment can't be moved. A level renamed in an older version, which left the marks as they were, can stop the export. So can one renamed since, when a wall with openings on it was imported before marks held the extra cut around those.

## What an import remembers

When an IFC import has landed on its branch, the server adds one more record to it, of kind `ifc_import`. It holds what the import knew when it ran:

- the file: its SHA-384, taken from the very bytes that were read, and its schema
- where the link sat, and which level each storey went on, or that it isn't known
- the active phase and group, fingerprints of the phases, groups and grid lines the model had, its true north, add-ons and connector tolerance
- the choices a person made for its pipes: slopes, sizes, and products for materials the model didn't know
- copies of the levels the model had, and of its materials and layer sets that the import used, with the materials those layer sets are made of, or whose name it wanted
- fingerprints of what the import made that carries no mark of its own, and what the model refused

Read it in a script with [`ifc.imports`](reference/script-kit/ifc.md). It is a note about the import, not part of the building: no export writes it, and it isn't drawn, scheduled or counted among the elements that changed between two saved versions. The [export onto the original file](#with-the-imports-record) goes by it.

- In a merge it comes with a discipline the import brought in: architecture if it is among them, else the first by name. Leads limited to certain levels never cover the record, so it needs the discipline's general lead, or else the project lead, even when a limited lead covers everything else. It can also need an approval the rest of a merge doesn't, when Main got that discipline's things after the import. A model without one works as before, and so does one whose record is damaged.
- It is the last change of the import, or the last before the floor plans when the import makes those too. The history calls it "IFC import record". The editor's Undo covers only your own changes, so it reaches neither the import nor the record.
- It can be deleted once no object, level, type or property set of that import is left in the model. Materials and layer sets don't hold it.
- A whole record is at most 512 KB, as it is stored. Above that it leaves out the copies first, then other lists, as few as it can, and names them in `leftOut`. If that isn't enough, the import leaves no record and the server's log says so. The choices go last. A list of choices that is neither in the record nor in `leftOut` means none were made.
- An older version of MutinyBIM keeps the record as it is. An ordinary IFC export there counts it among the records it didn't write, and it can be deleted there at any time.

## Try it on synthetic data

From a checkout with the usual Node dependencies installed:

```sh
npm run example -- ifc-interchange-architecture --out ./exchange-proof
node packages/bim-cli/bin/mutiny.mjs export ifc ./exchange-proof/ifc-interchange-architecture.model.json --out ./exchange-proof/witness-ifc4.ifc --schema IFC4 --time 2026-12-04T00:00:00Z
node packages/bim-cli/bin/mutiny.mjs export ifc ./exchange-proof/ifc-interchange-architecture.model.json --out ./exchange-proof/witness-ifc43.ifc --schema IFC4X3_ADD2 --time 2026-12-04T00:00:00Z
```

To run the optional independent example checker, install IfcOpenShell 0.9.0 and pytest in a separate Python environment. The IfcOpenShell EXPRESS rule runner imports pytest. It does not import the Mutiny IFC reader or use its writer receipt as an oracle.

```sh
python packages/bim-ifc-witness/interchange/review_architecture_ifc.py ./exchange-proof/witness-ifc4.ifc --schema IFC4 --negative-controls --compare ./exchange-proof/witness-ifc43.ifc
```

The checker independently reopens both files and checks exact schema, EXPRESS rules, class and stable identities, project units, the placement chain and shared transform, containment, void/fill endpoints, tessellated bodies, net wall volume, and selected phase and opening properties. It rejects duplicate opening names, a missing fill, a missing body and an incorrect length unit even if the remaining entities can be read. The JSON is pinned to the files' byte digests. This is example-specific evidence, not an arbitrary model equivalence checker, a general IFC4 exporter, a benchmark acceptance result, or a claim of DXF or DWG parity.

The IFC4 opening and wall relationship and schema layouts are described in the official buildingSMART documentation. [IfcOpeningElement](https://standards.buildingsmart.org/IFC/RELEASE/IFC4/ADD2_TC1/HTML/schema/ifcproductextension/lexical/ifcopeningelement.htm) · [IfcWall](https://standards.buildingsmart.org/IFC/RELEASE/IFC4/ADD2/HTML/schema/ifcsharedbldgelements/lexical/ifcwall.htm)

## A sloped beam's depth

A beam in the model has plumb ends. Its stated depth is measured vertically, or
square to the beam when the beam says so (`depthMeasured: "square"`), as a
rafter's or a steel section's size is sold. The file's body is the same either
way: the section with plumb ends, swept along the slope. When the depth is
square to the beam, that section is taller than the stated depth by the slope
(5.4% at 4:12, 41% at 12:12), so its profile leaves out the catalogue name. The
`MutinyBIM_Placement` property set says what it stands for: `DepthMeasured` is
`SquareToMember` and `StatedDepth` is the size. `SectionName` still names the
section.

Reading our own file back gives a rectangular beam, rolled or not, the same
stated size and the same body, checked corner by corner.

Known limits:

- The file never holds a section square to the beam with its ends cut plumb.
  Another program that reads only the profile sees the taller one.
- A sloped steel, precast or outlined beam stays on the linked model when the
  file is read back, as it did before.
- A square depth stops at 45°. The vertical depth grows without limit as a beam
  nears plumb, so a steeper one is refused: draw it as a brace or a column.
