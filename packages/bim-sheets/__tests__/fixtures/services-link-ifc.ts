/**
 * A small synthetic linked file with only services in it: no wall, slab or
 * column. Every body describes the same duct, 4 m x 0.4 m x 0.3 m, however the
 * file draws it, so a cut must always give the same rectangle. No client data:
 * every name and size is made up.
 */
export const DUCT_MM = { minX: 3000, maxX: 7000, minY: 1800, maxY: 2200, z0: 1000, z1: 1300 } as const;

export type ServicesBody =
  | "extruded"
  /** The profile is drawn 3 m from the extrusion's own origin. */
  | "offset"
  /** An offset profile 2 m longer than the duct, cut back to it by a plane. */
  | "clipped-offset"
  | "round"
  | "faceted"
  | "tessellated"
  /** Drawn at half size and placed as a copy at double scale. */
  | "scaled-copy"
  /** A body no check can measure: a profile this reader doesn't know. */
  | "unmeasured"
  | "none"
  /** A body the reader can make no mesh from. */
  | "unreadable";

export interface ServicesIfcOptions {
  readonly bodies?: readonly ServicesBody[];
  readonly unit?: "METRE" | "MILLIMETRE" | "FOOT";
  readonly schema?: "IFC2X3" | "IFC4";
  readonly kind?: string;
  /** The site's place and turn. */
  readonly site?: { readonly x: number; readonly y: number; readonly z: number; readonly rotationDeg: number };
  readonly storeys?: boolean;
  /** This many more objects with no shape, of one kind. */
  readonly shapeless?: { readonly kind: "IFCDISTRIBUTIONPORT" | "IFCOPENINGELEMENT" | "IFCFLOWSEGMENT"; readonly count: number };
}

type P3 = readonly [number, number, number];

export function servicesIfc(opts: ServicesIfcOptions = {}): Uint8Array {
  // Triangulated shapes came with IFC4.
  const schema = opts.schema ?? (opts.bodies?.includes("tessellated") ? "IFC4" : "IFC2X3");
  const kind = opts.kind ?? "IFCFLOWSEGMENT";
  const unit = opts.unit ?? "METRE";
  const perMetre = unit === "MILLIMETRE" ? 1000 : unit === "FOOT" ? 1 / 0.3048 : 1;
  const lines: string[] = [];
  const add = (body: string): string => {
    lines.push(`#${lines.length + 1}=${body};`);
    return `#${lines.length}`;
  };
  const guid = () => `'${(lines.length + 1).toString(36).padStart(4, "0")}ServicesLink000000'`;
  const num = (n: number) => { const s = String(n).toUpperCase(); return /[.E]/.test(s) ? s : `${s}.`; };
  const len = (m: number) => num(m * perMetre);
  const point = (...p: number[]) => add(`IFCCARTESIANPOINT((${p.map(len).join(",")}))`);
  const dir = (...d: number[]) => add(`IFCDIRECTION((${d.map(num).join(",")}))`);
  const up = dir(0, 0, 1);
  const axis = ([x, y, z]: P3, rotationDeg = 0) => {
    const a = (rotationDeg * Math.PI) / 180;
    return add(`IFCAXIS2PLACEMENT3D(${point(x, y, z)},${up},${dir(Math.cos(a), Math.sin(a), 0)})`);
  };
  const place = (parent: string, at: P3, rotationDeg = 0) => add(`IFCLOCALPLACEMENT(${parent},${axis(at, rotationDeg)})`);

  const metre = add("IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)");
  const length = unit === "METRE" ? metre
    : unit === "MILLIMETRE" ? add("IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)")
      : add(`IFCCONVERSIONBASEDUNIT(${add("IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0)")},.LENGTHUNIT.,'FOOT',${add(`IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),${metre})`)})`);
  const units = add(`IFCUNITASSIGNMENT((${length},${add("IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)")}))`);
  const context = add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,${axis([0, 0, 0])},$)`);
  const organization = add("IFCORGANIZATION($,'Test',$,$,$)");
  const owner = add(`IFCOWNERHISTORY(${add(`IFCPERSONANDORGANIZATION(${add("IFCPERSON($,'Test',$,$,$,$,$,$)")},${organization},$)`)},${add(`IFCAPPLICATION(${organization},'1','Synthetic','SYN')`)},$,.ADDED.,$,$,$,0)`);
  const project = add(`IFCPROJECT(${guid()},${owner},'Services',$,$,$,$,(${context}),${units})`);
  const at = opts.site ?? { x: 0, y: 0, z: 0, rotationDeg: 0 };
  const sitePlace = place("$", [at.x, at.y, at.z], at.rotationDeg);
  const site = add(`IFCSITE(${guid()},${owner},'Site',$,$,${sitePlace},$,$,.ELEMENT.,$,$,$,$,$)`);
  const buildingPlace = place(sitePlace, [0, 0, 0]);
  const building = add(`IFCBUILDING(${guid()},${owner},'Building',$,$,${buildingPlace},$,$,.ELEMENT.,$,$,$)`);
  const part = (whole: string, of: string) => add(`IFCRELAGGREGATES(${guid()},${owner},$,$,${whole},(${of}))`);
  part(project, site);
  part(site, building);
  let holder = building;
  let holderPlace = buildingPlace;
  if (opts.storeys !== false) {
    holderPlace = place(buildingPlace, [0, 0, 0]);
    holder = add(`IFCBUILDINGSTOREY(${guid()},${owner},'Level 1',$,$,${holderPlace},$,$,.ELEMENT.,0.)`);
    part(building, holder);
  }

  // The duct in its own space: its corner at 0,0,0.
  const [L, W, H] = [4, 0.4, 0.3];
  const polygon = (x0: number, y0: number, x1: number, y1: number) => {
    const start = point(x0, y0);
    return add(`IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,${add(`IFCPOLYLINE((${start},${point(x1, y0)},${point(x1, y1)},${point(x0, y1)},${start}))`)})`);
  };
  const extrude = (profile: string, from: P3, depth: number) => add(`IFCEXTRUDEDAREASOLID(${profile},${axis(from)},${up},${len(depth)})`);
  const flat = (x: number, y: number) => add(`IFCAXIS2PLACEMENT2D(${point(x, y)},$)`);
  const corners = (s: number): P3[] => [[0, 0, 0], [L, 0, 0], [L, W, 0], [0, W, 0], [0, 0, H], [L, 0, H], [L, W, H], [0, W, H]].map(([x = 0, y = 0, z = 0]) => [x * s, y * s, z * s]);
  const faces = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  const shape = (item: string, type: string) => add(`IFCSHAPEREPRESENTATION(${context},'Body','${type}',(${item}))`);
  const solid = (body: ServicesBody): { item: string; type: string } | null => {
    switch (body) {
      case "none": return null;
      case "extruded": return { item: extrude(add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,${flat(0, 0)},${len(L)},${len(W)})`), [L / 2, W / 2, 0], H), type: "SweptSolid" };
      case "offset": return { item: extrude(polygon(3, 3, 3 + L, 3 + W), [-3, -3, 0], H), type: "SweptSolid" };
      case "clipped-offset": {
        const plane = add(`IFCPLANE(${add(`IFCAXIS2PLACEMENT3D(${point(L, 0, 0)},${dir(1, 0, 0)},${dir(0, 1, 0)})`)})`);
        const long = extrude(polygon(3, 3, 5 + L, 3 + W), [-3, -3, 0], H);
        return { item: add(`IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,${long},${add(`IFCHALFSPACESOLID(${plane},.F.)`)})`), type: "Clipping" };
      }
      case "round": return { item: extrude(add(`IFCCIRCLEPROFILEDEF(.AREA.,$,${flat(0, 0)},${len(W / 2)})`), [L / 2, W / 2, 0], H), type: "SweptSolid" };
      case "unmeasured": return { item: extrude(add(`IFCELLIPSEPROFILEDEF(.AREA.,$,${flat(0, 0)},${len(L / 2)},${len(W / 2)})`), [L / 2, W / 2, 0], H), type: "SweptSolid" };
      case "faceted": {
        const p = corners(1).map((c) => point(...c));
        const made = faces.map((f) => add(`IFCFACE((${add(`IFCFACEOUTERBOUND(${add(`IFCPOLYLOOP((${f.map((i) => p[i]).join(",")}))`)},.T.)`)}))`));
        return { item: add(`IFCFACETEDBREP(${add(`IFCCLOSEDSHELL((${made.join(",")}))`)})`), type: "Brep" };
      }
      case "tessellated": {
        const list = add(`IFCCARTESIANPOINTLIST3D((${corners(1).map((c) => `(${c.map(len).join(",")})`).join(",")}))`);
        const triangles = faces.flatMap(([a = 0, b = 0, c = 0, d = 0]) => [[a, b, c], [a, c, d]]).map((t) => `(${t.map((i) => i + 1).join(",")})`);
        return { item: add(`IFCTRIANGULATEDFACESET(${list},$,.T.,(${triangles.join(",")}),$)`), type: "Tessellation" };
      }
      case "scaled-copy": {
        const half = shape(extrude(add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,${flat(0, 0)},${len(L / 2)},${len(W / 2)})`), [L / 4, W / 4, 0], H / 2), "SweptSolid");
        const map = add(`IFCREPRESENTATIONMAP(${axis([0, 0, 0])},${half})`);
        return { item: add(`IFCMAPPEDITEM(${map},${add(`IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,${point(0, 0, 0)},2.,$)`)})`), type: "MappedRepresentation" };
      }
      case "unreadable": return { item: add(`IFCFACETEDBREP(${add("IFCCLOSEDSHELL(())")})`), type: "Brep" };
    }
  };
  const elements = (opts.bodies ?? ["extruded"]).map((body) => {
    const made = solid(body);
    const definition = made ? add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${shape(made.item, made.type)}))`) : "$";
    const own = place(holderPlace, [DUCT_MM.minX / 1000, DUCT_MM.minY / 1000, DUCT_MM.z0 / 1000]);
    return add(`${kind}(${guid()},${owner},'Duct',$,$,${own},${definition},$${schema === "IFC4" ? ",$" : ""})`);
  });
  for (let i = 0; i < (opts.shapeless?.count ?? 0); i++) {
    const name = opts.shapeless?.kind ?? kind;
    add(`${name}(${guid()},${owner},'Extra',$,$,$,$,${name === "IFCDISTRIBUTIONPORT" ? ".SOURCE." : "$"})`);
  }
  if (elements.length) add(`IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid()},${owner},$,$,(${elements.join(",")}),${holder})`);
  return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('services.ifc','2026-12-28T00:00:00',('MutinyBIM test'),('MutinyBIM'),'hand-written','none','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
${lines.join("\n")}
ENDSEC;
END-ISO-10303-21;
`);
}
