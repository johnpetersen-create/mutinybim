// SPDX-License-Identifier: Apache-2.0
/**
 * The one door to the copied files in `third-party/`, whose license and notice are beside them. It runs their build, marks, shop drawing,
 * list and NC1 code on a plain state and returns plain data. Every value comes from the caller: nothing here
 * reads a clock, a file or the network. `core.d.ts` types it.
 */
import * as i18n from "./third-party/app/i18n.js";
import EN from "./third-party/app/lang/en.js";
import { build } from "./third-party/app/build.js";
import { SHEARTAB_DEFAULTS } from "./third-party/app/connections.js";
import { sectionsCsv } from "./third-party/app/csv.js";
import { bomTables, markParts } from "./third-party/app/marks.js";
import { ncRefusal, writeNc1 } from "./third-party/app/nc1.js";
import { toPdfNow } from "./third-party/app/pdf.js";
import { toWorld } from "./third-party/app/geom.js";
import { getProfile } from "./third-party/app/profiles.js";
import { setSheetUnits, sizeText } from "./third-party/app/sheet-units.js";
import { shopSet } from "./third-party/app/shop.js";

/** The settings a shear plate has. The adapter must give each one, so none of the copied code's own values is ever used. */
export const SHEAR_PLATE_SETTINGS = Object.freeze(Object.keys(SHEARTAB_DEFAULTS));

/** A section as the copied tables have it, mm and kg/m, or null. */
export function coreSection(name) {
  const p = getProfile(name);
  return p && p.kind === "I" ? { depth: p.d, flangeWidth: p.bf, webThickness: p.tw, flangeThickness: p.tf, rootRadius: p.r || 0, massKgPerM: p.mass } : null;
}

const hole = (p) => (h) => ({ x: h.x, y: h.y, diameter: h.d, face: h.face, round: !h.slot && !h.cone, world: worldOf(p, h) });
function worldOf(p, h) {
  const [u, v] = h.face === "web" ? [0, h.y] : h.face === "plate" ? [h.y, 0] : [h.y, h.face === "top" ? p.profile.depth / 2 : -p.profile.depth / 2];
  return toWorld(p.frame, h.x, u, v, p.voff);
}

/**
 * The copied numbering ignores weld sizes when it compares assemblies and rounds places to 1 mm when it compares parts,
 * so its marks are not good enough to build by. Every one is written "TEMP-", and no assembly mark is given at all.
 */
function provisional(marks) {
  const temp = (m) => `TEMP-${m}`;
  return { ...marks, parts: marks.parts.map((q) => ({ ...q, mark: temp(q.mark) })), partMark: new Map([...marks.partMark].map(([id, m]) => [id, temp(m)])), asmMark: new Map() };
}

/** Builds the state once and writes the sheets, machine files and lists of the two parts asked for. */
export function runCore({ state, beamId, units, paper, label, note, origin, date }) {
  // Set again on every call: the copied code keeps its text and sheet units in module variables.
  const footer = `${label}. ${note}`;
  i18n.init({ strings: { ...EN, "shopdwg.tb.footer": footer, "shopdwg.tb.footer.ft": footer, "shopdwg.sheet-of": "Sheet 1 of 1" } }); // each PDF holds one sheet; the copied set also counts the columns
  setSheetUnits(units);
  const built = build(state);
  const hard = built.problems.filter((q) => q.hard).map((q) => q.text);
  const base = {
    errors: hard,
    warnings: built.problems.filter((q) => !q.hard).map((q) => ({ ref: q.ref, text: q.text })),
    faces: [...built.infos].map(([connection, info]) => ({ connection, face: info.face })),
    parts: built.parts.map((p) => ({
      id: p.id, connection: p.conn || null, type: p.type, profile: p.profileName, material: p.material, lengthMm: p.length, weightKg: p.weight,
      thicknessMm: p.profile.kind === "PL" ? p.profile.t : null, widthMm: p.profile.kind === "PL" ? p.profile.b : null,
      cuts: (p.cuts || []).length + (p.preps || []).length + (p.endCuts ? 1 : 0) + (p.outline ? 1 : 0) + (p.bends ? 1 : 0) + (p.curve ? 1 : 0),
      holes: p.holes.map(hole(p)),
    })),
    bolts: built.bolts.map((b) => ({ diameter: b.d, length: b.length, grip: b.grip, grade: b.grade })),
    welds: built.welds.map((w) => ({ kind: w.kind, size: w.size, length: w.length, between: [...w.between], where: w.where })),
  };
  const plates = built.parts.filter((p) => p.conn), beam = built.byId.get(beamId);
  if (hard.length || !plates.length || !beam) return { ...base, marks: [], sheets: null, lists: "", missingText: i18n.missing() };
  const marks = provisional(markParts(built)), rowOf = (p) => marks.parts.find((r) => r.ids.includes(p.id));
  const weldText = (p) => { const w = built.welds.find((q) => p.conn && q.between.includes(p.id)); return w ? `${sizeText(w.size)}${units === "mm" ? " mm" : ""} ${w.kind}, ${w.where}` : ""; };
  const set = shopSet(built, marks, { model: label, date: date ? date.slice(0, 10) : "", paper, weld: weldText });
  const write = (part, name) => {
    const row = rowOf(part), sheet = set.sheets.find((q) => q.mark === row.mark), refused = ncRefusal(part);
    if (!sheet || refused) return { mark: row.mark, refused: refused || `no sheet for ${row.mark}` };
    const stamp = [[label, 6, true, 0], [note, 2.5, false, 5], [origin, 2.5, false, 9]].map(([s, h, bold, down]) => ({ k: "text", s, x: sheet.w - 16, y: sheet.h - 22 - down, h, bold, align: "right", rot: 0 }));
    return {
      mark: row.mark,
      pdf: toPdfNow([{ ...sheet, items: [...sheet.items, ...stamp] }], { title: `${label} ${name} ${row.mark}`, date: date ? new Date(date) : null }),
      nc1: writeNc1(part, { order: label, mark: row.mark, count: row.count, comment: `${label} ${row.mark}` }),
    };
  };
  const lists = bomTables({ ...marks, parts: marks.parts.filter((q) => q.type !== "column"), assemblies: [] }, built.bolts);
  return {
    ...base,
    marks: marks.parts.map((r) => ({ mark: r.mark, type: r.type, profile: r.profile, material: r.material, lengthMm: r.length, count: r.count, ids: [...r.ids] })),
    sheets: { beam: write(beam, "beam"), plate: write(plates[0], "plate") },
    lists: sectionsCsv([[`${label}. ${note}`, []], ["Material", lists.parts], ["Bolts", lists.bolts]]),
    missingText: i18n.missing(),
  };
}
