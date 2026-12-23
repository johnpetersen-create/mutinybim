# Headless IFC exchange and independent readback

`mutiny export ifc` still writes IFC4X3_ADD2 by default. Use `--schema IFC4` to explicitly request the bounded architectural exchange profile. The profile shares the native writer's STEP construction, but has its own source gate, target layout and value checks before serialization. It does not relabel an already written IFC4X3 file.

The IFC4 profile accepts simple straight, centred, constant-height walls on named storeys and their rectangular hosted doors and windows. It writes the explicitly supported wall/opening fields, the local and shared placement frames, storey and opening relationships, and organization phase metadata. It refuses physical kinds outside that profile, unknown element fields, named types, unsupported enumerations, and extended site data such as a named CRS, climate or benchmarks. Sheets, views and decision records are not IFC products and are outside the claim. It does not substitute geometry or switch schemas on failure. Unsupported input leaves the target untouched.

The bounded export refuses project names, project numbers, combined building names, storey names, wall types and opening marks that exceed the writer’s 255-character limit. The building name includes the space between a project number and name. A saved line placement must agree with the wall endpoints within 0.1 mm. Hosted openings must fit within their wall and their saved centres must agree with the offsets along that wall. A refusal leaves an existing output file untouched. Local IFC exports in either schema refuse to replace the model file being exported.

The bounded IFC4 profile rejects unpaired UTF-16 surrogates in STEP attributes. Both exporters write supplementary characters as STEP `X4` escapes so independent readers can recover the original text.

A [remote export](../packages/bim-cli/README.md#remote-models) uses the same local writer on the downloaded snapshot. Choose the bounded profile with `mutiny export ifc --model <id> --schema IFC4 --out building.ifc`. An unsupported snapshot leaves the output untouched.

## Write moved objects back onto the original file

`mutiny export ifc <model> --base <original.ifc> --out <new.ifc>` starts from the IFC file the model was imported from instead of writing a new one. Objects nobody touched keep their bytes. An object that was moved gets a new placement and nothing else. With no change at all the output is the original file, byte for byte.

It imports the original again and compares the imported records with the model. A change to them other than a move stops the export, names the objects and writes no file: a new size, phase, group, type, value or level, a new or copied object, a new or removed connection, an edited material or layer set the imported objects use, or a record of the model's own that an ordinary export would write and the file doesn't have, such as grid lines or a true north. It can't tell whether you added that before or after the import. **Most wall moves stop too**, because moving a wall also stretches the walls, slabs and ceilings joined to it. Doors, windows, furniture and equipment are what it suits today.

- A door slides with its own hole. A moved wall takes its doors, windows and holes along, and equipment takes its ports. Anything else placed relative to a moved object stays where it was, and the report names it.
- An object, level, type, property set or material of the file that isn't in the model stays in the file, with a warning that names it. It was deleted, or the import left it out.
- A level, material or layer set the model had before the import, and that the import used, keeps what it is in the model, and the file keeps its own. The report names those that differ and says how. Whether that was before or after the import can't be told. Renaming or raising such a level after the import stops the export when it changes how the objects on it read.
- Locks don't stop the export. The report says they aren't in the file.
- A model whose active phase or group wasn't the default when the file was imported stops, because every object got that phase or group.
- If the link was moved or turned before the import, give its place with `--base-placement x,y,z,degrees` (metres, then degrees). When every object is off by one shift, the error suggests the numbers. A model where you moved every object by one shift looks the same, so it stops too.
- `--schema`, `--name` and `--time` aren't allowed with `--base`: the original decides them. Its header and owner history stay as they are.

What it can't tell you:

- **Linked objects**, the ones the import left in the file, are taken from the original as they are. If they were edited in that file since the import, nothing in the model shows it. The command prints the original's SHA-384 so you can check which file it was.
- Another version of MutinyBIM may import the same file differently. The export then stops rather than guess. A model imported before material colours were read stops too: import the original again into a new model, or export without `--base`.
- The file is read again with the model's add-ons as they are now. A change to those since the import can't be seen, and the report names them.
- Changes to the project's settings aren't checked or carried over. Records an ordinary IFC export doesn't write, such as views, are counted in the report. Room boundaries and wall connections in the file still describe a moved object where it was.

Known limits: the export can stop although nothing would be lost, when the model has a phase or a material of its own from before the import, or when a material, layer set or level was added since that has a name or height the file also uses.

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
