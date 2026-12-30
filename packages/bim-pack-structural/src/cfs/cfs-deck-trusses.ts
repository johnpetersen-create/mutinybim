// SPDX-License-Identifier: Apache-2.0
import { areaRingsProblem, hostVoidsOf, lengthText, levelOf, planHostHoles, slabTop, type BimElement, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { inputDigest } from "../json-parts";
import { fitTrusses, trussBeamSupport, type RoofTrussFit, type TrussFits, type TrussSupport } from "../truss-fit";
import { floorNotFramed } from "../wood-floor/floor-framing-from-model";
import type { FramingFinding } from "../wood-framing/wall-framing-members";
import { readRoofHost, roofSupportOf } from "../wood-roof/roof-framing-from-model";
import type { CfsCheck } from "./cfs-check";
import type { CfsDeckDesignRead, CfsDeckItem, CfsDeckRow, CfsDeckSupportLoad } from "./cfs-deck-design";
import { CFS_TRUSS_LOADS, type CfsTrussSet } from "./cfs-deck-settings";

/**
 * A steel floor or roof on trusses a supplier designed. They are placed parts already, so nothing is framed here: each is
 * checked for fit, the loads its drawing was designed for are set against the ones the engineer asks for, and its stated
 * reactions against what fastens it. No strength of a truss is worked out, and a missing figure is never filled in.
 */
type Elements = Readonly<Record<string, BimElement>>;
const LB = 4.4482216152605;
const PSF = 47.88025898033584;
const IN = 25.4;

export interface TrussDeck {
  readonly fits: readonly RoofTrussFit[];
  readonly findings: readonly FramingFinding[];
  readonly signature: string;
  readonly reads: readonly string[];
  readonly design: CfsDeckDesignRead;
}

const problem = (code: string, message: string): FramingFinding => ({ code, severity: "error", message, incomplete: true, subject: message });

export function layTrusses(elements: Elements, host: BimElement, set: CfsTrussSet, units: UnitSystem | undefined): TrussDeck {
  const say = (mm: number) => lengthText(Math.abs(mm), units);
  const findings: FramingFinding[] = [];
  const reads = new Set<string>(set.supports);
  for (const id of set.parts) { reads.add(id); const part = elements[id]; if (part?.kind === "part") reads.add(part.typeId); }
  const supports: TrussSupport[] = [];
  for (const id of new Set(set.supports)) {
    const wall = elements[id]?.kind === "wall" ? roofSupportOf(elements, id) : null;
    if (wall && !("error" in wall)) for (const m of wall.met) reads.add(m);
    const r: TrussSupport | { readonly error: string } = wall ?? trussBeamSupport(elements, id);
    if ("error" in r) findings.push(problem("bad-support", `Steel trusses: ${r.error}.`));
    else supports.push(r);
  }
  const shape = shapeOf(elements, host);
  const nothing = { fits: [], findings: [], gaps: new Map<string, number>() } satisfies TrussFits;
  if ("problem" in shape) findings.push(problem("unsupported-geometry", shape.problem));
  else for (const id of shape.reads) reads.add(id);
  const fitted = "problem" in shape ? nothing : fitTrusses(elements, { ids: set.parts, supports, say, footprint: shape.footprint, rises: shape.rises, underAt: shape.underAt, strict: { host: host.kind === "slab" ? "floor" : "roof", holes: shape.holes } });
  findings.push(...fitted.findings);
  findings.push({ code: "trusses-by-supplier", severity: "info", message: "The trusses are designed by their supplier. Their members, joints, deflection and reactions are read from the shop drawing as entered, and are not worked out here." });
  return {
    fits: fitted.fits, findings, reads: [...reads], design: designOf(set, fitted, host.kind !== "slab"),
    signature: inputDigest(["problem" in shape ? shape.problem : [shape.footprint, shape.holes, shape.key], supports.map((s) => [s.id, s.footprint, s.footprint.map(s.topAt)]), set, fitted.fits.map((f) => [f.partId, f.bearings, f.data])]),
  };
}

interface Shape { readonly footprint: readonly Vec2[]; readonly holes: readonly (readonly Vec2[])[]; readonly rises: readonly Vec2[]; readonly underAt: (p: Vec2) => number | null; readonly reads: readonly string[]; readonly key: unknown }
function shapeOf(elements: Elements, host: BimElement): Shape | { readonly problem: string } {
  if (host.kind === "slab") {
    const not = floorNotFramed(host, "steel");
    if (not) return { problem: not };
    const holes = planHostHoles(elements, host);
    const hosted = hostVoidsOf(elements, host.id).map((v) => v.elementId);
    const overlap = hosted.length ? areaRingsProblem(host.outline, holes) : null;
    if (overlap) return { problem: `Floor ${host.id}'s openings can't be read as drawn (its holes and the voids of ${hosted.join(", ")}): ${overlap}.` };
    const under = (levelOf(elements, host)?.elevationMm ?? 0) + slabTop(host).topMm - host.thickness;
    return { footprint: host.outline, holes, rises: [], underAt: () => under, reads: hosted, key: under };
  }
  const roof = readRoofHost(elements, [host.id]);
  if ("problem" in roof) return roof;
  if (roof.openingsProblem) return { problem: roof.openingsProblem };
  return { footprint: roof.footprint, holes: roof.holes, rises: roof.facets.map((f) => f.plane.rise), underAt: roof.faceUnder, reads: roof.hosted, key: roof.facets };
}

const LOAD_WORDS: Readonly<Record<(typeof CFS_TRUSS_LOADS)[number], string>> = { topLivePsf: "Top chord live load", topSnowPsf: "Top chord snow", topDeadPsf: "Top chord dead load", bottomLivePsf: "Bottom chord live load", bottomDeadPsf: "Bottom chord dead load" };
const DECLARED = { topLivePsf: "topLivePa", topSnowPsf: "topSnowPa", topDeadPsf: "topDeadPa", bottomLivePsf: "bottomLivePa", bottomDeadPsf: "bottomDeadPa" } as const;
const BY_SUPPLIER = "Stated by the supplier";

/** One thing asked against one thing stated. Unknown on either side is not checked, never passed. */
function compare(key: string, label: string, demand: number | undefined, capacity: number | undefined, unit: CfsCheck["unit"], how: string): CfsCheck {
  // Nothing asked of it: no strength has to be stated.
  const ratio = demand === undefined ? null : demand <= 0 ? 0 : capacity === undefined ? null : capacity > 0 ? demand / capacity : Infinity;
  return { key, label, demand: demand ?? null, capacity: capacity ?? null, unit, ratio: ratio === Infinity ? 999 : ratio, status: ratio === null ? "not_checked" : ratio > 1.0005 ? "over" : "ok", clause: BY_SUPPLIER, how };
}
const settled = (checks: readonly CfsCheck[], none: string): Pick<CfsDeckRow, "status" | "why"> => {
  const over = checks.filter((c) => c.status === "over");
  const open = checks.filter((c) => c.status === "not_checked");
  if (over.length) return { status: "over", why: over.map((c) => `${c.label} ${+(c.demand ?? 0).toFixed(1)} against ${+(c.capacity ?? 0).toFixed(1)} ${c.unit === "lbf" ? "lb" : c.unit}`).join("; ") };
  if (open.length || !checks.length) return { status: "not_checked", why: open.map((c) => `${c.label}: ${c.how}`).join("; ") || none };
  return { status: "ok", why: "" };
};

function designOf(set: CfsTrussSet, { fits, gaps, findings }: TrussFits, roof: boolean): CfsDeckDesignRead {
  const marks = new Map<string, RoofTrussFit[]>();
  for (const f of fits) marks.set(f.mark, [...(marks.get(f.mark) ?? []), f]);
  const rows: CfsDeckRow[] = [];
  for (const [mark, list] of [...marks].sort(([a], [b]) => (a < b ? -1 : 1))) {
    // Two types may share a mark: each is held to its own drawing, and the worst speaks.
    const each = list.map((f): CfsDeckRow => {
      const { data } = f;
      const loads = CFS_TRUSS_LOADS.flatMap((k) => {
        const asked = set.loads?.[k];
        const pa = data.designLoads?.[DECLARED[k]];
        return asked === undefined ? [] : [compare(k, LOAD_WORDS[k], asked, pa === undefined ? undefined : pa / PSF, "psf", pa === undefined ? "the drawing entered states none" : `asked: ${set.loads?.source ?? ""}; designed for: ${data.source ?? ""}`)];
      });
      const gap = gaps.get(f.partId);
      const spacing = gap === undefined ? [] : [compare("spacing", "Spacing", gap / IN, data.spacingMm === undefined ? undefined : (data.spacingMm + 13) / IN, "in", data.spacingMm === undefined ? "the drawing entered states none, and its loads mean nothing without it" : "the widest gap to the next truss, with 1/2 in for placing")];
      const checks = [...loads, ...spacing];
      const verdict = settled(checks, "state the loads the trusses must be designed for (trusses.loads)");
      return {
        target: `Truss ${mark}`, designation: data.configuration.replace(/_/g, " "), members: [f.partId], governs: f.partId, spansFt: [f.spanMm / 304.8], checks, reactions: [],
        ...(set.loads ? verdict : { status: verdict.status === "over" ? "over" as const : "not_checked" as const, why: [verdict.status === "ok" ? "" : verdict.why, "state the loads the trusses must be designed for (trusses.loads)"].filter((w, i, all) => w && all.indexOf(w) === i).join("; ") }),
      };
    });
    const worst = pick(each);
    if (worst) rows.push({ ...worst, members: list.map((f) => f.partId) });
    const seats = list.flatMap((f) => f.bearings.flatMap((b, i): CfsDeckRow[] => {
      const own = f.data.bearings[i];
      if (!own) return [];
      const [down, up] = [own.downN, own.upliftN].map((n) => (n === undefined ? undefined : n / LB));
      const missing = (v: number | undefined, what: string) => (v === undefined ? `the drawing entered gives no ${what}` : `state what fastens it (trusses.seat)`);
      const checks = [
        compare("down", "Load down", down, set.seat?.downLb, "lbf", missing(down, "reaction")),
        ...(roof || up !== undefined ? [compare("uplift", "Pull up", up, set.seat?.upliftLb, "lbf", missing(up, "uplift: enter 0 where it says none"))] : []),
      ];
      return [{ target: `Connection: truss ${mark} at its bearings`, designation: "-", members: [f.partId], governs: f.partId, spansFt: [], checks, ...settled(checks, ""), reactions: b.on ? [{ id: b.on, mostLb: down ?? 0, leastLb: 0, upliftLb: up ?? 0 }] : [] }];
    }));
    const seat = pick(seats);
    if (seat) rows.push({ ...seat, members: list.map((f) => f.partId) });
  }

  const unsigned = [...marks].flatMap(([mark, list]) => {
    const gone = [["supplier", (f: RoofTrussFit) => f.data.supplier?.name], ["drawing", (f: RoofTrussFit) => f.data.supplier?.drawing], ["source of its figures", (f: RoofTrussFit) => f.data.source]] as const;
    const lacks = gone.filter(([, of]) => list.some((f) => !of(f))).map(([what]) => what);
    return lacks.length ? [`truss ${mark} names no ${lacks.join(", no ")}`] : [];
  });
  const drawings = [...new Set(fits.flatMap((f) => (f.supplier ? [f.supplier] : [])))].join("; ");
  const items: CfsDeckItem[] = [
    { item: "truss_design", label: "The trusses themselves: members, joints, deflection and fabrication", status: unsigned.length || !fits.length ? "open" : "stated", why: unsigned.join("; ") || (drawings ? `the supplier's: ${drawings}` : "no truss could be read"), members: fits.map((f) => f.partId) },
    ...([
      ["truss_bracing", "Permanent bracing of the trusses", "the web, chord and lateral bracing the trusses need is not read or drawn here"],
      ["supports", "Walls, beams and footings underneath", "the reactions the supplier states are given, and what takes them is not worked out"],
      ["diaphragm", roof ? "The deck, and the roof as a diaphragm" : "The deck, and the floor as a diaphragm", "the deck's span, its screws, chords and collectors are not worked out"],
      ["other_loads", roof ? "Drift, unbalanced snow, ponding and equipment" : "Walls, equipment and other loads on the floor", "the supplier has to be given them, and nothing here shows that it was"],
    ] as const).map(([item, label, open]): CfsDeckItem => ({ item, label, status: set.separately[item] ? "stated" : "open", why: set.separately[item] ?? open, members: [] })),
  ];

  const below = new Map<string, CfsDeckSupportLoad>();
  // Both physical assignments remain inspectable. A partial set of loads
  // could understate the reaction just as a duplicate would overstate it.
  const overlap = findings.some((f) => f.code === "truss-overlap");
  if (!overlap) for (const f of fits) f.bearings.forEach((b, i) => {
    const own = f.data.bearings[i];
    if (!b.on || !own) return;
    const was = below.get(b.on) ?? { id: b.on, mostLb: 0, upliftLb: 0, places: 0, steadyLb: 0 };
    const dead = own.cases?.find((c) => c.case === "dead")?.verticalN;
    below.set(b.on, { id: b.on, mostLb: Math.max(was.mostLb, (own.downN ?? 0) / LB), upliftLb: Math.max(was.upliftLb, (own.upliftN ?? 0) / LB), places: was.places + 1, steadyLb: was.steadyLb === null || dead === undefined ? null : was.steadyLb + dead / LB });
  });
  return {
    rows, items, coverage: [], orphans: [], braceForces: [], supportLoads: [...below.values()].sort((a, b) => (a.id < b.id ? -1 : 1)),
    engineering: rows.some((r) => r.status === "over") ? "over" : overlap || !fits.length || rows.some((r) => r.status !== "ok") || items.some((i) => i.status === "open") ? "open" : "complete",
  };
}

const RANK = { over: 2, not_checked: 1, ok: 0 } as const;
const pick = (rows: readonly CfsDeckRow[]): CfsDeckRow | undefined => [...rows].sort((a, b) => RANK[b.status] - RANK[a.status] || Math.max(0, ...b.checks.map((c) => c.ratio ?? 0)) - Math.max(0, ...a.checks.map((c) => c.ratio ?? 0)))[0];
