import { parseHexColor, type MaterialDef } from "@permitzip/bim-kernel";
import type { ExportMaterial } from "@permitzip/bim-kernel/formats";
import { transparencyFromOpacity } from "./material-opacity";
import { $, en, list, real, str, type StepGraph, type StepRef } from "./step";

type Label = (name: string) => ReturnType<typeof str>;

/** One colour and transparency, both sides of a surface. `rgb`: 0xRRGGBB. */
function surfaceStyle(g: StepGraph, name: ReturnType<typeof str>, rgb: number, opacity: number): StepRef {
  const channel = (shift: number) => real(((rgb >> shift) & 0xff) / 255);
  const colour = g.add("IFCCOLOURRGB", [$, channel(16), channel(8), channel(0)]);
  const shading = g.add("IFCSURFACESTYLESHADING", [colour, real(transparencyFromOpacity(opacity))]);
  return g.add("IFCSURFACESTYLE", [name, en("BOTH"), list([shading])]);
}

/** The shapes of a product's `Body`, in the order they were written. An axis or a missing body has none. */
export function bodyItems(g: StepGraph, body: StepRef): readonly StepRef[] {
  const refsOf = (value: unknown): readonly StepRef[] =>
    typeof value === "object" && value !== null && "list" in value && Array.isArray(value.list)
      ? value.list.filter((v): v is StepRef => typeof v === "object" && v !== null && "ref" in v) : [];
  return refsOf(g.entity(body)?.attrs[2]).flatMap((ref) => {
    const rep = g.entity(ref);
    const id = rep?.attrs[1];
    return rep?.type === "IFCSHAPEREPRESENTATION" && id && "str" in id && id.str === "Body" ? refsOf(rep.attrs[3]) : [];
  });
}

/**
 * The colour each shape shows: `IfcStyledItem` on the shape → `IfcSurfaceStyle` → `IfcSurfaceStyleShading` →
 * `IfcColourRgb`. It says how the shape looks and nothing of what it is made of: an import takes a material's colour
 * from the material (`StyledMaterialWriter`), never from here. One style per name, colour and transparency.
 */
export class BodyStyleWriter {
  private readonly styles = new Map<string, StepRef>();

  constructor(private readonly g: StepGraph, private readonly label: Label) {}

  paint(item: StepRef, look: Pick<ExportMaterial, "name" | "hexColor" | "baseColorFactor">): void {
    const rgb = parseHexColor(look.hexColor);
    if (rgb === null) return;
    const opacity = look.baseColorFactor[3];
    const key = `${look.name}\u0000${rgb} ${opacity}`;
    let style = this.styles.get(key);
    if (!style) this.styles.set(key, (style = surfaceStyle(this.g, this.label(look.name), rgb, opacity)));
    this.g.add("IFCSTYLEDITEM", [item, list([style]), $]);
  }

  /** Forget the styles made after a rolled-back `StepGraph.dropFrom(size)`. */
  dropFrom(size: number): void {
    for (const [key, ref] of this.styles) if (ref.ref > size) this.styles.delete(key);
  }
}

/**
 * A model's own material written with its colour, as the import reads it back (`import/material-style.ts`):
 * `IfcMaterial` ← `IfcMaterialDefinitionRepresentation` → `IfcStyledRepresentation` → `IfcStyledItem` →
 * `IfcSurfaceStyle` → `IfcSurfaceStyleShading` → `IfcColourRgb`, the shading holding its transparency. Each look of a
 * name is written once, so two materials of one name and different colours stay two.
 */
export class StyledMaterialWriter {
  private readonly refs = new Map<string, StepRef>();
  private readonly whole = new Map<string, { readonly def: MaterialDef; readonly members: StepRef[] }>();

  constructor(
    private readonly g: StepGraph,
    private readonly context: StepRef,
    /** A name as an `IfcLabel` holds it. */
    private readonly label: Label,
  ) {}

  /** The `IfcMaterial` of a model's own material, with its colour. */
  ref(def: MaterialDef): StepRef {
    const opacity = def.opacity ?? 1;
    const key = `${def.name}\u0000${def.color.toLowerCase()} ${opacity}`;
    const known = this.refs.get(key);
    if (known) return known;
    const material = this.g.add("IFCMATERIAL", [this.label(def.name), $, $]);
    this.refs.set(key, material);
    const rgb = parseHexColor(def.color);
    if (rgb === null) return material;
    const style = surfaceStyle(this.g, this.label(def.name), rgb, opacity);
    const item = this.g.add("IFCSTYLEDITEM", [$, list([style]), $]);
    const styled = this.g.add("IFCSTYLEDREPRESENTATION", [this.context, str("Style"), str("Material"), list([item])]);
    this.g.add("IFCMATERIALDEFINITIONREPRESENTATION", [$, $, list([styled]), material]);
    return material;
  }

  /** `product` is all of `def`. */
  add(product: StepRef, def: MaterialDef): void {
    const use = this.whole.get(def.id) ?? { def, members: [] };
    use.members.push(product);
    this.whole.set(def.id, use);
  }

  /** Write the materials of whole products; `guid` names each association by its material's id. */
  finish(guid: (id: string) => string): void {
    for (const [id, { def, members }] of [...this.whole].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      this.g.add("IFCRELASSOCIATESMATERIAL", [str(guid(id)), $, $, $, list(members), this.ref(def)]);
    }
  }
}
