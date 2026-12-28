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
  /** Two halves joined, so the duct reaches past the first. */
  | "union"
  /** Pushed along a slope: its top sits 0.5 m further on than its foot. */
  | "tilted"
  /** Faces 2 m longer than the duct, cut back to it by an opening. */
  | "opening-cut"
  /** The duct twice from one drawn shape: once plain, once mirrored 1 m above it. */
  | "plain-and-mirrored"
  /** The same with the second copy stretched instead of mirrored. */
  | "plain-and-stretched"
  /** A copy whose Axis3 points down and whose Axis2 is left out, which mirrors it. */
  | "flipped-copy"
  /** A copy stretched to four times its drawn width by Scale2 alone. */
  | "stretched-copy"
  /** A copy turned by `turnDeg`, written with its Axis1 alone. */
  | "half-turned-copy"
  /** A copy turned by `turnDeg` and tipped by `tiltDeg`, its three axes written to `decimals` places. */
  | "rounded-copy"
  /** One shape twice: plain, and 1 m above it as a copy of a copy, ten deep. */
  | "deep-copy"
  /** The faceted duct in many strips. */
  | "dense-faces"
  /** Triangles, many more than the shape needs. */
  | "dense"
  /** One dense shape, placed many times. */
  | "dense-copies"
  | "none"
  /** A body the reader can make no mesh from. */
  | "unreadable";

export interface ServicesIfcOptions {
  readonly bodies?: readonly ServicesBody[];
  readonly unit?: "METRE" | "MILLIMETRE" | "FOOT" | "HECTOMETRE" | "DECAMETRE" | "MICROMETRE" | "NANOMETRE";
  /** False leaves the project without its units, though the file still lists them. */
  readonly projectUnits?: boolean;
  /** Objects placed on a grid crossing at 30, 20 m instead of by coordinates, counted from the last. */
  readonly onGrid?: number;
  /** The last object placed 30 m along a line of this kind, which runs along x from 10, 20 m. */
  readonly along?: "IFCPOLYLINE" | "IFCINDEXEDPOLYCURVE" | "IFCGRADIENTCURVE" | "IFCCOMPOSITECURVE" | "IFCLINE" | "IFCOFFSETCURVEBYDISTANCES";
  /** How a "half-turned-copy" or "rounded-copy" is turned. */
  readonly turnDeg?: number;
  readonly tiltDeg?: number;
  readonly decimals?: number;
  /** What the bodies' representations are called; null leaves it out. */
  readonly identifier?: string | null;
  /** What holds the bodies: elements in the storey, or the site or a space itself. */
  readonly shapeOn?: "element" | "site" | "space";
  /** Triangles in a "dense" shape, and places of a "dense-copies" one. */
  readonly triangles?: number;
  readonly copies?: number;
  readonly schema?: "IFC2X3" | "IFC4" | "IFC4X3_ADD2";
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
  const schema = opts.schema ?? (opts.along ? "IFC4X3_ADD2" : opts.bodies?.some((b) => b === "tessellated" || b.startsWith("dense")) ? "IFC4" : "IFC2X3");
  const kind = opts.kind ?? "IFCFLOWSEGMENT";
  const unit = opts.unit ?? "METRE";
  const perMetre = { METRE: 1, MILLIMETRE: 1000, FOOT: 1 / 0.3048, HECTOMETRE: 0.01, DECAMETRE: 0.1, MICROMETRE: 1e6, NANOMETRE: 1e9 }[unit];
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
    : unit !== "FOOT" ? add(`IFCSIUNIT(*,.LENGTHUNIT.,.${unit.replace("METRE", "")}.,.METRE.)`)
      : add(`IFCCONVERSIONBASEDUNIT(${add("IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0)")},.LENGTHUNIT.,'FOOT',${add(`IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),${metre})`)})`);
  const units = add(`IFCUNITASSIGNMENT((${length},${add("IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)")}))`);
  const context = add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,${axis([0, 0, 0])},$)`);
  const organization = add("IFCORGANIZATION($,'Test',$,$,$)");
  const owner = add(`IFCOWNERHISTORY(${add(`IFCPERSONANDORGANIZATION(${add("IFCPERSON($,'Test',$,$,$,$,$,$)")},${organization},$)`)},${add(`IFCAPPLICATION(${organization},'1','Synthetic','SYN')`)},$,.ADDED.,$,$,$,0)`);
  const project = add(`IFCPROJECT(${guid()},${owner},'Services',$,$,$,$,(${context}),${opts.projectUnits === false ? "$" : units})`);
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
  const corners = (x1: number): P3[] => [[0, 0, 0], [x1, 0, 0], [x1, W, 0], [0, W, 0], [0, 0, H], [x1, 0, H], [x1, W, H], [0, W, H]];
  const faces = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  const shape = (item: string, type: string) => add(`IFCSHAPEREPRESENTATION(${context},${opts.identifier === null ? "$" : `'${opts.identifier ?? "Body"}'`},'${type}',(${item}))`);
  /** The duct's box split into strips, about this many triangles. */
  const denseMesh = (triangles: number): string => {
    const strips = Math.max(1, Math.floor(triangles / 8));
    const at = (i: number): P3[] => [[(L * i) / strips, 0, 0], [(L * i) / strips, W, 0], [(L * i) / strips, W, H], [(L * i) / strips, 0, H]];
    const points = Array.from({ length: strips + 1 }, (_, i) => at(i)).flat();
    const out: number[][] = [[1, 4, 3], [1, 3, 2]];
    const end = strips * 4;
    out.push([end + 1, end + 2, end + 3], [end + 1, end + 3, end + 4]);
    for (let i = 0; i < strips; i++) for (let s = 0; s < 4; s++) {
      const [a, b] = [i * 4 + s + 1, i * 4 + ((s + 1) % 4) + 1];
      out.push([a, b, b + 4], [a, b + 4, a + 4]);
    }
    const list = add(`IFCCARTESIANPOINTLIST3D((${points.map((c) => `(${c.map(len).join(",")})`).join(",")}))`);
    return add(`IFCTRIANGULATEDFACESET(${list},$,.T.,(${out.map((t) => `(${t.join(",")})`).join(",")}),$)`);
  };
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
      case "union": {
        const half = (x: number) => extrude(polygon(x, 0, x + L / 2, W), [0, 0, 0], H);
        return { item: add(`IFCBOOLEANRESULT(.UNION.,${half(0)},${half(L / 2)})`), type: "CSG" };
      }
      case "tilted": return { item: add(`IFCEXTRUDEDAREASOLID(${polygon(0, 0, L, W)},${axis([0, 0, 0])},${dir(0.5, 0, H)},${len(Math.hypot(0.5, H))})`), type: "SweptSolid" };
      case "dense-faces": {
        const strips = Math.max(1, Math.floor(((opts.triangles ?? 1000) - 4) / 8));
        const rings = Array.from({ length: strips + 1 }, (_, i) => { const x = (L * i) / strips; return [point(x, 0, 0), point(x, W, 0), point(x, W, H), point(x, 0, H)]; });
        const loops = [[...(rings[0] ?? [])].reverse(), rings[strips] ?? []];
        for (let i = 0; i < strips; i++) for (let k = 0; k < 4; k++) loops.push([rings[i]?.[k] ?? "", rings[i]?.[(k + 1) % 4] ?? "", rings[i + 1]?.[(k + 1) % 4] ?? "", rings[i + 1]?.[k] ?? ""]);
        const made = loops.map((loop) => add(`IFCFACE((${add(`IFCFACEOUTERBOUND(${add(`IFCPOLYLOOP((${loop.join(",")}))`)},.T.)`)}))`));
        return { item: add(`IFCFACETEDBREP(${add(`IFCCLOSEDSHELL((${made.join(",")}))`)})`), type: "Brep" };
      }
      case "opening-cut":
      case "faceted": {
        const p = corners(body === "faceted" ? L : L + 2).map((c) => point(...c));
        const made = faces.map((f) => add(`IFCFACE((${add(`IFCFACEOUTERBOUND(${add(`IFCPOLYLOOP((${f.map((i) => p[i]).join(",")}))`)},.T.)`)}))`));
        return { item: add(`IFCFACETEDBREP(${add(`IFCCLOSEDSHELL((${made.join(",")}))`)})`), type: "Brep" };
      }
      case "tessellated": {
        const list = add(`IFCCARTESIANPOINTLIST3D((${corners(L).map((c) => `(${c.map(len).join(",")})`).join(",")}))`);
        const triangles = faces.flatMap(([a = 0, b = 0, c = 0, d = 0]) => [[a, b, c], [a, c, d]]).map((t) => `(${t.map((i) => i + 1).join(",")})`);
        return { item: add(`IFCTRIANGULATEDFACESET(${list},$,.T.,(${triangles.join(",")}),$)`), type: "Tessellation" };
      }
      case "dense":
      case "dense-copies": {
        const mesh = denseMesh(opts.triangles ?? 1000);
        if (body === "dense") return { item: mesh, type: "Tessellation" };
        const map = add(`IFCREPRESENTATIONMAP(${axis([0, 0, 0])},${shape(mesh, "Tessellation")})`);
        const made = Array.from({ length: opts.copies ?? 50 }, (_, i) => add(`IFCMAPPEDITEM(${map},${add(`IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,${point(0, 0, i * 0.5)},1.,$)`)})`));
        return { item: made.join(","), type: "MappedRepresentation" };
      }
      case "plain-and-mirrored":
      case "plain-and-stretched":
      case "flipped-copy": {
        const map = add(`IFCREPRESENTATIONMAP(${axis([0, 0, 0])},${shape(extrude(polygon(0, 0, L, W), [0, 0, 0], H), "SweptSolid")})`);
        const copy = (operator: string) => add(`IFCMAPPEDITEM(${map},${add(operator)})`);
        const plain = copy(`IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,${point(0, 0, 0)},1.,$)`);
        if (body === "flipped-copy") return { item: copy(`IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,${point(0, 0, H)},1.,${dir(0, 0, -1)})`), type: "MappedRepresentation" };
        const other = body === "plain-and-mirrored"
          ? copy(`IFCCARTESIANTRANSFORMATIONOPERATOR3D(${dir(-1, 0, 0)},${dir(0, 1, 0)},${point(L, 0, 1)},1.,${up})`)
          : copy(`IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM($,$,${point(0, 0, 0)},1.,$,1.,2.)`);
        return { item: `${plain},${other}`, type: "MappedRepresentation" };
      }
      case "rounded-copy": {
        const map = add(`IFCREPRESENTATIONMAP(${axis([0, 0, 0])},${shape(extrude(polygon(0, 0, L, W), [0, 0, 0], H), "SweptSolid")})`);
        const [turn, tilt] = [opts.turnDeg ?? 0, opts.tiltDeg ?? 0].map((d) => (d * Math.PI) / 180) as [number, number];
        const written = (...d: number[]) => dir(...d.map((v) => +v.toFixed(opts.decimals ?? 9)));
        const x = written(Math.cos(turn), Math.sin(turn), 0);
        const y = written(-Math.sin(turn) * Math.cos(tilt), Math.cos(turn) * Math.cos(tilt), Math.sin(tilt));
        const z = written(Math.sin(turn) * Math.sin(tilt), -Math.cos(turn) * Math.sin(tilt), Math.cos(tilt));
        return { item: add(`IFCMAPPEDITEM(${map},${add(`IFCCARTESIANTRANSFORMATIONOPERATOR3D(${x},${y},${point(0, 0, 0)},1.,${z})`)})`), type: "MappedRepresentation" };
      }
      case "stretched-copy":
      case "half-turned-copy": {
        const width = body === "stretched-copy" ? W / 4 : W;
        const map = add(`IFCREPRESENTATIONMAP(${axis([0, 0, 0])},${shape(extrude(polygon(0, 0, L, width), [0, 0, 0], H), "SweptSolid")})`);
        const a = ((opts.turnDeg ?? 0) * Math.PI) / 180;
        const operator = body === "stretched-copy"
          ? `IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM($,$,${point(0, 0, 0)},1.,$,4.,1.)`
          : `IFCCARTESIANTRANSFORMATIONOPERATOR3D(${dir(+Math.cos(a).toFixed(9), +Math.sin(a).toFixed(9), 0)},$,${point(0, 0, 0)},1.,$)`;
        return { item: add(`IFCMAPPEDITEM(${map},${add(operator)})`), type: "MappedRepresentation" };
      }
      case "deep-copy": {
        const box = extrude(polygon(0, 0, L, W), [0, 0, 0], H);
        let above = box;
        for (let i = 0; i < 10; i++) {
          const map = add(`IFCREPRESENTATIONMAP(${axis([0, 0, 0])},${shape(above, "SweptSolid")})`);
          above = add(`IFCMAPPEDITEM(${map},${add(`IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,${point(0, 0, 0.1)},1.,$)`)})`);
        }
        return { item: `${box},${above}`, type: "MappedRepresentation" };
      }
      case "scaled-copy": {
        const half = shape(extrude(add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,${flat(0, 0)},${len(L / 2)},${len(W / 2)})`), [L / 4, W / 4, 0], H / 2), "SweptSolid");
        const map = add(`IFCREPRESENTATIONMAP(${axis([0, 0, 0])},${half})`);
        return { item: add(`IFCMAPPEDITEM(${map},${add(`IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,${point(0, 0, 0)},2.,$)`)})`), type: "MappedRepresentation" };
      }
      case "unreadable": return { item: add(`IFCFACETEDBREP(${add("IFCCLOSEDSHELL(())")})`), type: "Brep" };
    }
  };
  const all = opts.bodies ?? ["extruded"];
  const gridPlace = (): string => {
    const line = (x0: number, y0: number, x1: number, y1: number, tag: string) => add(`IFCGRIDAXIS('${tag}',${add(`IFCPOLYLINE((${point(x0, y0)},${point(x1, y1)}))`)},.T.)`);
    const [across, up1] = [line(0, 20, 60, 20, "A"), line(30, 0, 30, 60, "1")];
    add(`IFCGRID(${guid()},${owner},'Grid',$,$,${place("$", [0, 0, 0])},$,(${across}),(${up1}),$${schema !== "IFC2X3" ? ",$" : ""})`);
    return add(`IFCGRIDPLACEMENT(${add(`IFCVIRTUALGRIDINTERSECTION((${across},${up1}),(0.,0.))`)},$)`);
  };
  const linePlace = (curve: NonNullable<ServicesIfcOptions["along"]>): string => {
    const ends = () => `(${point(10, 20, 0)},${point(110, 20, 0)})`;
    const straight = () => add(`IFCLINE(${point(10, 20, 0)},${add(`IFCVECTOR(${dir(1, 0, 0)},${len(1)})`)})`);
    const flatLine = () => add(`IFCLINE(${point(0, 0)},${add(`IFCVECTOR(${dir(1, 0)},${len(1)})`)})`);
    const segment = (from: string) => add(`IFCCURVESEGMENT(.CONTINUOUS.,${from},IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(${len(100)}),${flatLine()})`);
    const basis = (): string => {
      switch (curve) {
        case "IFCPOLYLINE": return add(`IFCPOLYLINE(${ends()})`);
        case "IFCINDEXEDPOLYCURVE": return add(`IFCINDEXEDPOLYCURVE(${add(`IFCCARTESIANPOINTLIST3D(((${[10, 20, 0].map(len).join(",")}),(${[110, 20, 0].map(len).join(",")})))`)},$,.F.)`);
        case "IFCLINE": return straight();
        case "IFCOFFSETCURVEBYDISTANCES": {
          const under = add(`IFCPOLYLINE(${ends()})`);
          return add(`IFCOFFSETCURVEBYDISTANCES(${under},(${add(`IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(0.),${len(0)},$,$,${under})`)}),$)`);
        }
        case "IFCCOMPOSITECURVE":
        case "IFCGRADIENTCURVE": {
          const plan = add(`IFCCOMPOSITECURVE((${segment(add(`IFCAXIS2PLACEMENT2D(${point(10, 20)},${dir(1, 0)})`))}),.F.)`);
          if (curve === "IFCCOMPOSITECURVE") return plan;
          return add(`IFCGRADIENTCURVE((${segment(add(`IFCAXIS2PLACEMENT2D(${point(0, 0)},${dir(1, 0)})`))}),.F.,${plan},$)`);
        }
      }
    };
    return add(`IFCLINEARPLACEMENT($,${add(`IFCAXIS2PLACEMENTLINEAR(${add(`IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(${len(30)}),$,$,$,${basis()})`)},$,$)`)},$)`);
  };
  const elements = all.map((body, index) => {
    const made = solid(body);
    const definition = made ? add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${shape(made.item, made.type)}))`) : "$";
    const own = index >= all.length - (opts.onGrid ?? 0) ? gridPlace() : opts.along && index === all.length - 1 ? linePlace(opts.along) : place(holderPlace, [DUCT_MM.minX / 1000, DUCT_MM.minY / 1000, DUCT_MM.z0 / 1000]);
    if (opts.shapeOn === "site") lines.push(`#${lines.length + 1}=IFCSITE(${guid()},${owner},'Ground',$,$,${own},${definition},$,.ELEMENT.,$,$,$,$,$);`);
    else if (opts.shapeOn === "space") lines.push(`#${lines.length + 1}=IFCSPACE(${guid()},${owner},'Room',$,$,${own},${definition},$,.ELEMENT.,.INTERNAL.,$);`);
    else {
      const element = add(`${kind}(${guid()},${owner},'Duct',$,$,${own},${definition},$${schema !== "IFC2X3" ? ",$" : ""})`);
      if (body === "opening-cut") {
        const hole = shape(extrude(polygon(L, -1, L + 3, 1), [0, 0, -1], 3), "SweptSolid");
        const opening = add(`IFCOPENINGELEMENT(${guid()},${owner},'Opening',$,$,${place(own, [0, 0, 0])},${add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${hole}))`)},$${schema !== "IFC2X3" ? ",$" : ""})`);
        add(`IFCRELVOIDSELEMENT(${guid()},${owner},$,$,${element},${opening})`);
      }
      return element;
    }
    return "";
  }).filter(Boolean);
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
