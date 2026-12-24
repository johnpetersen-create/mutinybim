# Headless IFC exchange and independent readback

`mutiny export ifc` still writes IFC4X3_ADD2 by default. Use `--schema IFC4` to explicitly request the bounded architectural exchange profile. The profile shares the native writer's STEP construction, but has its own source gate, target layout and value checks before serialization. It does not relabel an already written IFC4X3 file.

The IFC4 profile accepts simple straight, centred, constant-height walls on named storeys and their rectangular hosted doors and windows. It writes the explicitly supported wall/opening fields, the local and shared placement frames, storey and opening relationships, and organization phase metadata. It refuses physical kinds outside that profile, unknown element fields, named types, unsupported enumerations, and extended site data such as a named CRS, climate or benchmarks. Sheets, views and decision records are not IFC products and are outside the claim. It does not substitute geometry or switch schemas on failure. Unsupported input leaves the target untouched.

The bounded export refuses project names, project numbers, combined building names, storey names, wall types and opening marks that exceed the writer’s 255-character limit. The building name includes the space between a project number and name. A saved line placement must agree with the wall endpoints within 0.1 mm. Hosted openings must fit within their wall and their saved centres must agree with the offsets along that wall. A refusal leaves an existing output file untouched. Local IFC exports in either schema refuse to replace the model file being exported.

The bounded IFC4 profile rejects unpaired UTF-16 surrogates in STEP attributes. Both exporters write supplementary characters as STEP `X4` escapes so independent readers can recover the original text.

A [remote export](../packages/bim-cli/README.md#remote-models) uses the same local writer on the downloaded snapshot. Choose the bounded profile with `mutiny export ifc --model <id> --schema IFC4 --out building.ifc`. An unsupported snapshot leaves the output untouched.

## Write moved objects back onto the original file

`mutiny export ifc <model> --base <original.ifc> --out <new.ifc>` starts from the IFC file the model was imported from instead of writing a new one. Objects nobody touched keep their bytes. An object that was moved gets a new placement and nothing else. With no change at all the output is the original file, byte for byte.

It imports the original again and compares the imported records with the model. A change to them other than a move stops the export, names the objects and writes no file: a new size, phase, group, construction stage, type, value or level, a new or copied object, a new or removed connection, or a record of the model's own that an ordinary export would write and the file doesn't have, such as grid lines or a true north. It can't tell whether you added that before or after the import. **Most wall moves stop too**, because moving a wall also stretches the walls, slabs and ceilings joined to it. Beams, columns, pipes and ducts can't be moved yet, equipment joined to pipes or ducts stops because they are carried along, and so does a model with two imported IFC files in it. Doors, windows, furniture and equipment that isn't joined to anything are what it suits today.

- A door slides with its own hole. A moved wall takes its doors, windows and holes along, and equipment takes its ports. Anything else placed relative to a moved object stays where it was, and the report names it.
- An object, level, type, property set or material of the file that isn't in the model stays in the file, with a warning that names it. The import didn't bring it in, or it was deleted since; the model doesn't show which.
- A level, material or layer set the model had before the import, and that the import used, keeps what it is in the model, and the file keeps its own. The report names those that differ and says how. So such a level can be renamed after the import. These still stop, with `--keep-original` too: raising or lowering it when the objects on it show it, as walls do, two levels that swapped names, a new name the file uses for another storey, renaming a level when another level of the model within 50 mm of the storey comes before it (the import would take that one), and renaming a level the import made. The error names the level when objects with property sets no longer read back because of it.
- Locks don't stop the export. The report says they aren't in the file.
- A model whose active phase or group wasn't the default when the file was imported stops, because every object got that phase or group. `--keep-original` doesn't change that.
- If the link was moved or turned before the import, give its place with `--base-placement x,y,z,degrees` (metres, then degrees). When every object is off by one shift, the error suggests the numbers. **Use them only if the link was moved in the app.** An original whose storey was shifted sideways with everything on it looks the same, and is accepted with those numbers. The report names the place that was used. A model where you moved every object by one shift looks the same, so it stops too.
- `--schema`, `--name` and `--time` aren't allowed with `--base`: the original decides them. Its header and owner history stay as they are.

### With the import's record

An import now leaves [a record of itself](#what-an-import-remembers) in the model. When it is there, the export uses it, and the points above and below that say "it can't tell" change:

- **The file has to be the one that was imported**, by its SHA-384. Another one stops the export, with `--keep-original` too, and the error gives both digests. A file that was only saved again by another program is another file. So linked objects can't have been edited in it either, and the command says it is the file that was imported. A damaged record still stops another file as long as its SHA-384 can be read. With several records of the import, the file is refused when no readable SHA-384 fits it. One that fits is enough.
- **The link's place comes from the record.** `--base-placement` isn't needed, and one that differs is refused. Moving every object by one shift isn't mistaken for a moved link.
- **The file is imported again beside the levels, materials and layer sets as they were then.** So levels that swapped names, a new level with an old name, or a material added since don't matter. An object moved before its level was renamed goes through.
- **The phase and group that were active then aren't an edit.** Another one given since is.
- **Grid lines, phases, groups and a true north from before the import are left out of the file, and the report names them.** One added or changed since stops the export. Of the site, only the true north and shared coordinates are compared. The report says that its other settings, such as its location, coordinate system, survey point and working angle, weren't, and that they aren't in the file.
- **What the import made without a mark has a fingerprint in the record:** types, materials, layer sets, new levels, and objects without property sets. Types, materials, layer sets and levels nobody edited go through, even when this version reads them differently, and the report names those (a level it reads at another height is the exception, see below). **Edited ones need `--keep-original`** and are listed as "edited since the import". The same goes for a material or layer set the model had before, if the import used it and it was edited or deleted since. An object without property sets now follows the rules for one with a mark.
- A level the model had before the import can still be renamed, and the report says it was. A level the import made needs `--keep-original` for a new name.
- **A level raised or lowered since the import, with imported objects on it, always stops**, because the file has them at the old height. It stops too when the level is now at the height the file has. A level nobody raised or lowered that this version reads at another height stops the same way, and the error says so. For a level the import made, the record holds only a fingerprint. If this version may read it at another height than the import did, and it was also raised or lowered, the height it had then isn't known. The error then gives its height now and the one in the file.

The record is never trusted over the file. What nobody touched has to read back beside what the record says. If it doesn't, the export works as it does without a record, and **the report or the error says why the record wasn't used**. The same happens when the record left something out, doesn't know a storey's level, is damaged, or isn't the only one for that file, and when two levels of the model have one name.

Some of what a readable record says still counts then, because it only compares the model with the record. It can stop an export or name an edit, but never let one through. Of a damaged record, only the first point counts:

- The file has to be the one that was imported.
- A `--base-placement` that differs from the recorded place is refused, unless an object nobody touched reads back there. Then that place is used and the report gives both.
- A material, layer set, type or level that was edited since is named and needs `--keep-original`, or stops the export where it would without a record. The same goes for one the import used that was deleted.
- A level that was raised or lowered since, with imported objects on it, stops the export. The error gives its height now and the one it had then, or all of them when two records disagree. If the height it had then isn't known, it gives the one in the file instead. Only here, a level that is now at the height the file has doesn't stop the export by itself: it is named.

### When the importer has changed

MutinyBIM's importer changes often, so a model imported a while ago can read differently from its own file now:

- **An object with property sets carries a mark of how it was imported.** When the mark still fits, nobody edited the object. If the file only gives more for it now, such as a material or a room's height, it stays as the file has it and the report names it. A wall, slab or room that stood on its level when it was imported and is above or below it in the file stops the export: the file was edited since. When the model doesn't show where the object stood, such as a room imported before rooms kept their height, it needs `--keep-original`.
- **An object you moved or edited that also reads differently now stops the export**, because the edit can't be told apart from the difference. So does an object whose place, level or property sets don't match the file. The mark holds only the level's name, so the level itself is compared too: it has to stand at the height the file gives. Renaming a level keeps the marks of the untouched objects on it.
- **Materials, layer sets, types and shared property sets carry no mark.** When one differs, or the objects use one that the file no longer leads to, the export stops and names it. It also stops for an untouched object the file gives another value for, or that this version no longer reads. Add `--keep-original` to keep the original file's version of all of these. The report names them again. **An edit you made to one of them is then not in the new file.** The option lets no other change through.
- An object with no property sets has no mark, so any difference in it stops the export. Then import the original again into a new model, or export without `--base`.

What it can't tell you:

- **Linked objects**, the ones the import left in the file, are taken from the original as they are. If they were edited in that file since the import, or an older version converted one and it was deleted from the model, nothing in the model shows it. The command prints the original's SHA-384 so you can check which file it was.
- The file is read again with the model's add-ons as they are now. A change to those since the import can't be seen, and the report names them.
- Changes to the project's settings aren't checked or carried over. Records an ordinary IFC export doesn't write, such as views, are counted in the report. Room boundaries and wall connections in the file still describe a moved object where it was.

Known limits without a record: the export can stop although nothing would be lost, when the model has a phase or a material of its own from before the import, or when a material, layer set or level was added since that has a name or height the file also uses. An object with property sets that was moved before its level was renamed stops too; give the level its old name for the export. So does a level renamed in an older version, which left the marks as they were.

Known limits with one: an object that was moved between two renames of its level stops when it has property sets. So does a model with walls or other objects of its own from before the import, because the record doesn't list those. An edit made and undone again counts as no edit. A level whose height at the import isn't known, and that is now at the height the file has, goes through without being named.

With or without a record, the export can stop with "Not one object is where the file has it" although nothing was moved: when the levels were renamed, and another phase or group than the default was active at the import.

## What an import remembers

When an IFC import has landed on its branch, the server adds one more record to it, of kind `ifc_import`. It holds what the import knew when it ran:

- the file: its SHA-384, taken from the very bytes that were read, and its schema
- where the link sat, and which level each storey went on, or that it isn't known
- the active phase and group, fingerprints of the phases, groups and grid lines the model had, its true north, add-ons and connector tolerance
- copies of the levels the model had, and of its materials and layer sets that the import used or whose name it wanted
- fingerprints of what the import made that carries no mark of its own, and what the model refused

Read it in a script with [`ifc.imports`](reference/script-kit/ifc.md). It is a note about the import, not part of the building: no export writes it, and it isn't drawn or scheduled. [The export onto the original file](#with-the-imports-record) uses it.

- In a merge it comes with a discipline the import brought in: architecture if it is among them, else the first by name. Leads limited to certain levels never cover the record, so it needs the discipline's general lead, or else the project lead, even when a limited lead covers everything else. It can also need an approval the rest of a merge doesn't, when Main got that discipline's things after the import. A model without one works as before, and so does one whose record is damaged.
- It is the last change of the import, and the history calls it "IFC import record". The editor's Undo covers only your own changes, so it reaches neither the import nor the record.
- It can be deleted once no object, level, type or property set of that import is left in the model. Materials and layer sets don't hold it.
- A record is at most 512 KB. Above that it leaves out the copies first, then other lists, as few as it can, and names them in `leftOut`.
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
python tools/ifc-interchange/review_architecture_ifc.py ./exchange-proof/witness-ifc4.ifc --schema IFC4 --negative-controls --compare ./exchange-proof/witness-ifc43.ifc
```

The checker independently reopens both files and checks exact schema, EXPRESS rules, class and stable identities, project units, the placement chain and shared transform, containment, void/fill endpoints, tessellated bodies, net wall volume, and selected phase and opening properties. It rejects duplicate opening names, a missing fill, a missing body and an incorrect length unit even if the remaining entities can be read. The JSON is pinned to the files' byte digests. This is example-specific evidence, not an arbitrary model equivalence checker, a general IFC4 exporter, a benchmark acceptance result, or a claim of DXF or DWG parity.

The IFC4 opening and wall relationship and schema layouts are described in the official buildingSMART documentation. [IfcOpeningElement](https://standards.buildingsmart.org/IFC/RELEASE/IFC4/ADD2_TC1/HTML/schema/ifcproductextension/lexical/ifcopeningelement.htm) · [IfcWall](https://standards.buildingsmart.org/IFC/RELEASE/IFC4/ADD2/HTML/schema/ifcsharedbldgelements/lexical/ifcwall.htm)
