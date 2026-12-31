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
rooted-entity applicability naming one or more rooted IFC4X3_ADD2 entities
(e.g. `IFCDOOR`, `IFCWALL`, `IFCBUILDINGSTOREY`, or an `<xs:restriction>` over
rooted entities), optionally narrowed by `predefinedType` and by `attribute`,
`property`, `classification`, `material`, or `partOf` applicability facets.

Applicability supports numeric `minOccurs` (`>= 0`, default `0`) and `maxOccurs`
(`>= 0` or `"unbounded"`, default `"unbounded"`):

- `minOccurs="1" maxOccurs="unbounded"` (required): fails with
  `no-required-objects` when 0 applicable entities exist.
- `minOccurs="0" maxOccurs="unbounded"` (optional): passes when 0 applicable
  entities exist; checks requirements on any that do.
- `minOccurs="0" maxOccurs="0"` (prohibited): passes when 0 applicable entities
  exist, fails with `prohibited-objects` (and `prohibited-object` findings) if
  any match; `<requirements>` may be empty or omitted.
- Numeric ranges such as `minOccurs="2" maxOccurs="5"`: enforces both lower
  (`too-few-objects` / `no-required-objects`) and upper (`too-many-objects`)
  bounds on the number of applicable entities.

Matches are case-sensitive and check the issued IFC's STEP data, not the native
editor model. The verifier rejects the entire IDS rather than silently ignoring
extra specifications, unknown facets, or unsupported XSD restrictions.

### Value matching: `<simpleValue>` and XSD `<xs:restriction>`

Every supported value position — entity `name` and `predefinedType`, attribute
`name` and `value`, property `propertySet`, `baseName`, and `value`,
classification `system` and `value`, material `value`, and `partOf` entity
`name` and `predefinedType` — accepts either a literal `<simpleValue>` or an
XSD `<restriction base="...">` element in the XML Schema namespace
(`http://www.w3.org/2001/XMLSchema`, using `xs:`, `xsd:`, any bound prefix, or
the default namespace):

- **Supported base types:** `xs:string`, `xs:integer`, `xs:decimal`,
  `xs:double`, `xs:float`, `xs:boolean`.
- **`enumeration`:** multiple `<xs:enumeration value="..." />` entries are
  OR'd (case-sensitive for strings; exact integer equality for `xs:integer`;
  tolerance `1e-6` for `xs:decimal`/`xs:double`/`xs:float`; strict `true`/`1`
  and `false`/`0` for `xs:boolean`).
- **`pattern`:** `<xs:pattern value="..." />` is implicitly anchored to the
  entire value (`^(?:...)$`) per W3C XSD. Multiple `<xs:pattern>` entries in
  the same restriction are OR'd. Patterns are statically validated for syntax
  and catastrophic backtracking (ReDoS); unsupported XSD regex features (such as
  character class subtraction `[a-z-[aeiou]]`, `\i`/`\I`/`\c`/`\C`,
  `\p{Is...}` Unicode blocks, lookarounds, backreferences) and unsafe nested
  quantifiers return `not-checked` (`unsupported-ids`), never a pass.
- **Numeric bounds:** `minInclusive`, `maxInclusive`, `minExclusive`,
  `maxExclusive` on numeric base types (`xs:integer`, `xs:decimal`,
  `xs:double`, `xs:float`). Bounds must be finite numbers (non-numeric or `NaN`
  returns `not-checked`). Floating-point bases (`decimal`, `double`, `float`)
  use tolerance `1e-6` (`minInclusive: v >= b - 1e-6`,
  `maxInclusive: v <= b + 1e-6`, `minExclusive: v > b + 1e-6`,
  `maxExclusive: v < b - 1e-6`); `xs:integer` compares exactly. Non-numeric
  actual values fail the check.
- **String length facets:** `length`, `minLength`, `maxLength` (non-negative
  integers checked against Unicode code-point length on `base="xs:string"`).
- **Combined facets:** distinct facet kinds inside a single `<xs:restriction>`
  are AND'd (e.g. `minLength` + `maxLength` + `pattern`, or `minInclusive` +
  `maxInclusive`).
- **Unsupported XSD facets:** facets such as `totalDigits`, `fractionDigits`,
  `whiteSpace`, or unknown child elements fail closed (`not-checked` with
  `unsupported-ids` naming the unsupported facet).

### Requirements

`<requirements>` holds one or more of the following (or may be empty/omitted
when `maxOccurs="0"`), each supporting `cardinality="required"` (default),
`"optional"`, or `"prohibited"`:

- **A `Name` attribute.** An element with no name or a non-matching name fails
  (`missing-name`, `different-name`, or `prohibited-name`).
- **A text property.** Give the property set, property name, value constraint,
  and a `dataType` of `IFCLABEL`, `IFCIDENTIFIER`, or `IFCTEXT`. The verifier
  reads the element's own property sets first and its type's property sets only
  when the element doesn't have that property. An element fails when the
  property is missing or empty (`missing-property`), when its value has another
  IFC type (`different-data-type`), when the value doesn't match
  (`different-value`), or when a prohibited property matches
  (`prohibited-property`). Ambiguous or non-single-value data returns
  `not-checked`, never a pass.
- **A `classification` facet.** Give a `<system>` and optional `<value>`. The
  verifier indexes `IfcRelAssociatesClassification` directly on occurrences and
  inherited via `IfcRelDefinesByType`, resolving `IfcClassificationReference`
  (`Identification`, falling back to `Name` when absent, and walking
  `ReferencedSource` up to `IfcClassification.Name`). Failures report
  `missing-classification`, `different-classification-system`,
  `different-classification-value`, or `prohibited-classification`.
- **A `material` facet.** Give an optional `<value>` (omitted `<value>`
  requires any assigned material). The verifier indexes
  `IfcRelAssociatesMaterial` (occurrence first, then type via
  `IfcRelDefinesByType`) across `IfcMaterial`,
  `IfcMaterialLayerSetUsage` / `IfcMaterialLayerSet` / `IfcMaterialLayer`,
  `IfcMaterialProfileSetUsage` / `IfcMaterialProfileSet` / `IfcMaterialProfile`,
  `IfcMaterialConstituentSet` / `IfcMaterialConstituent`, and `IfcMaterialList`,
  matching material names and categories. Failures report `missing-material`,
  `different-material`, or `prohibited-material`.
- **A `partOf` facet.** Give an `<entity>` (`<name>` and optional
  `<predefinedType>`) and optional `relation`. Supported relations are
  `IFCRELAGGREGATES`, `IFCRELCONTAINEDINSPATIALSTRUCTURE`, `IFCRELNESTS`,
  `IFCRELASSIGNSTOGROUP` (including `IFCRELASSIGNSTOGROUPBYFACTOR`),
  `IFCRELVOIDSELEMENT`, and `IFCRELFILLSELEMENT`. When `relation` is omitted,
  all six relations are walked transitively (cycle-safe). `IFCRELAGGREGATES`,
  `IFCRELNESTS`, and `IFCRELASSIGNSTOGROUP` walk ancestors transitively;
  spatial containment, voids, and fills check direct parents when explicitly
  named. Failures report `not-part-of` or `prohibited-part-of`.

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
multiple specifications in one file, numeric or Boolean IFC property data types,
quantities, unsupported XSD facets (`totalDigits`, `fractionDigits`,
`whiteSpace`), property/classification/material URIs, semantic validity of the
file, or compliance with any code. It reads a complete UTF-8 STEP file with one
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
