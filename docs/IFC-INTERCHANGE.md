# Headless IFC exchange and independent readback

`mutiny export ifc` still writes IFC4X3_ADD2 by default. Use `--schema IFC4` to explicitly request the bounded architectural exchange profile. The profile shares the native writer's STEP construction, but has its own source gate, target layout and value checks before serialization. It does not relabel an already written IFC4X3 file.

The IFC4 profile accepts simple straight, centred, constant-height walls on named storeys and their rectangular hosted doors and windows. It writes the explicitly supported wall/opening fields, the local and shared placement frames, storey and opening relationships, and organization phase metadata. It refuses physical kinds outside that profile, unknown element fields, named types, unsupported enumerations, and extended site data such as a named CRS, climate or benchmarks. Sheets, views and decision records are not IFC products and are outside the claim. It does not substitute geometry or switch schemas on failure. Unsupported input leaves the target untouched.

The bounded export refuses project names, project numbers, combined building names, storey names, wall types and opening marks that exceed the writer’s 255-character limit. The building name includes the space between a project number and name. A saved line placement must agree with the wall endpoints within 0.1 mm. Hosted openings must fit within their wall and their saved centres must agree with the offsets along that wall. A refusal leaves an existing output file untouched. Local IFC exports in either schema refuse to replace the model file being exported.

The bounded IFC4 profile rejects unpaired UTF-16 surrogates in STEP attributes. Both exporters write supplementary characters as STEP `X4` escapes so independent readers can recover the original text.

A [remote export](../packages/bim-cli/README.md#remote-models) uses the same local writer on the downloaded snapshot. Choose the bounded profile with `mutiny export ifc --model <id> --schema IFC4 --out building.ifc`. An unsupported snapshot leaves the output untouched.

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
