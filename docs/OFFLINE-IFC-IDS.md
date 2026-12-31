# Check one IDS specification against an issued IFC

The offline verifier compares two local files with the SHA-256 values recorded
by their issuer or reviewer. It never rewrites either file, follows schema
URLs, or uploads anything. A matching hash identifies the exact file. It
doesn't establish the issuer's identity or a MutinyBIM revision on its own.

```sh
node --import tsx scripts/bim/check-ifc-ids.mts issued.ifc door-name.ids \
  --ifc-sha256 "$ISSUED_IFC_SHA256" --ids-sha256 "$REVIEWED_IDS_SHA256"
```

Save stdout to keep the JSON receipt beside the two files. Exit code **0** means
the supported rule passed, **1** means it failed, and **2** means it wasn't
checked. A receipt records the hashes, the verification profile, exact counts,
and up to twenty failing IFC GlobalIds. Neither a missing verifier nor an
unsupported or unreadable file can return a pass. If the command cannot
start, use the absence of a JSON receipt as no result.

## Supported rules

The document must contain one specification covering `IFC4X3_ADD2`, with
required applicability (`minOccurs="1" maxOccurs="unbounded"`) naming one
rooted IFC4X3_ADD2 entity (e.g. `IFCDOOR`, `IFCWALL`, `IFCBUILDINGSTOREY`),
optionally narrowed by `predefinedType` and by `classification`, `material`, or
`partOf` applicability facets. A file with no applicable elements fails the
minimum occurrence requirement. Matches are case-sensitive and check the issued
IFC's STEP data, not the native editor model. The verifier rejects the entire
IDS rather than silently ignoring extra specifications, unknown facets, or
unsupported restrictions.

`<requirements>` holds one or more of:

- **A literal `Name` attribute.** An element with no name or a different name
  fails (`missing-name`, `different-name`).
- **One literal text property.** Give the property set, the property name, a
  literal value and a `dataType` of `IFCLABEL`, `IFCIDENTIFIER` or `IFCTEXT`.
  The verifier reads the element's own property sets first and its type's
  property sets only when the element doesn't have that property. An element
  fails when the property is missing or empty (`missing-property`), when its
  value has another IFC type (`different-data-type`), or when the text differs
  (`different-value`). Ambiguous or non-single-value data returns `not-checked`,
  never a pass.
- **A `classification` facet.** Give a literal `<system>` and optional literal
  `<value>` (with `cardinality="required"` or `"prohibited"`). The verifier
  indexes `IfcRelAssociatesClassification` directly on occurrences and inherited
  via `IfcRelDefinesByType`, resolving `IfcClassificationReference`
  (`Identification`, falling back to `Name` when absent, and walking
  `ReferencedSource` up to `IfcClassification.Name`). Failures report
  `missing-classification`, `different-classification-system`,
  `different-classification-value`, or `prohibited-classification`.
- **A `material` facet.** Give an optional literal `<value>` (omitted `<value>`
  requires any assigned material) with `cardinality="required"` or
  `"prohibited"`. The verifier indexes `IfcRelAssociatesMaterial` (occurrence
  first, then type via `IfcRelDefinesByType`) across `IfcMaterial`,
  `IfcMaterialLayerSetUsage` / `IfcMaterialLayerSet` / `IfcMaterialLayer`,
  `IfcMaterialProfileSetUsage` / `IfcMaterialProfileSet` / `IfcMaterialProfile`,
  `IfcMaterialConstituentSet` / `IfcMaterialConstituent`, and `IfcMaterialList`,
  matching material names and categories. Failures report `missing-material`,
  `different-material`, or `prohibited-material`.
- **A `partOf` facet.** Give an `<entity>` (`<name>` and optional
  `<predefinedType>`), optional `relation`, and `cardinality="required"` or
  `"prohibited"`. Supported relations are `IFCRELAGGREGATES`,
  `IFCRELCONTAINEDINSPATIALSTRUCTURE`, `IFCRELNESTS`, `IFCRELASSIGNSTOGROUP`
  (including `IFCRELASSIGNSTOGROUPBYFACTOR`), `IFCRELVOIDSELEMENT`, and
  `IFCRELFILLSELEMENT`. When `relation` is omitted, all six relations are
  walked transitively (cycle-safe). `IFCRELAGGREGATES`, `IFCRELNESTS`, and
  `IFCRELASSIGNSTOGROUP` walk ancestors transitively; spatial containment,
  voids, and fills check direct parents when explicitly named. Failures report
  `not-part-of` or `prohibited-part-of`.

Example IDS files are included with the synthetic test fixtures:
[door name](../scripts/bim/__tests__/ids-fixtures/door-name.ids) and
[door status property](../scripts/bim/__tests__/ids-fixtures/door-status.ids).
See the [buildingSMART IDS 1.0 schema](https://standards.buildingsmart.org/IDS/1.0/ids.xsd),
the [entity facet](https://github.com/buildingSMART/IDS/blob/development/Documentation/UserManual/entity-facet.md),
the [property facet](https://github.com/buildingSMART/IDS/blob/development/Documentation/UserManual/property-facet.md),
the [classification facet](https://github.com/buildingSMART/IDS/blob/development/Documentation/UserManual/classification-facet.md),
the [material facet](https://github.com/buildingSMART/IDS/blob/development/Documentation/UserManual/material-facet.md),
and the [partOf facet](https://github.com/buildingSMART/IDS/blob/development/Documentation/UserManual/partof-facet.md).

This is not a full IDS engine or a STEP schema validator. It does not check
multiple specifications in one file, numeric or Boolean properties, quantities,
XSD restrictions (patterns, enumerations, bounds), `optional` cardinality,
property/classification/material URIs, semantic validity of the file, or
compliance with any code. It reads a complete UTF-8 STEP file with one
unnamed DATA section up to 16 MiB and a UTF-8 IDS up to 64 KiB.
An IDS may omit the XML declaration or its encoding. If it declares an encoding,
only UTF-8 is supported, regardless of letter case. A different declaration
returns `unsupported-ids` even when the bytes also decode as UTF-8.
The strict reader requires the normal HEADER declarations in order. It refuses
records outside DATA, additional or named sections and incomplete or unsupported
string escapes. It accepts doubled quotes and backslashes and complete X2 and X4
Unicode escapes. No external verifier is required.

## From a script

The same reader is in `@permitzip/bim-ifc/ids-check`, and the script kit uses
it. `ifc.checkIds(ctx, idsXml)` runs the IFC writer on the model as the script
has it, reads the file back and checks it against the IDS text. It supports the
same rules as above, names each failing element by its GlobalId and model
element, and needs `reads: { all: true }`. It pins nothing: the file never
leaves the script. Because the writer made the file in the same process, it
allows a file up to 256 MiB. See the `ifc-check-ids` example and Showcase sheet
G-944.
