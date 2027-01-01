// SPDX-License-Identifier: Apache-2.0
/**
 * The prescriptive wall bracing of a small two-story wood house, by IRC 2021
 * R602.10 (structural.wallBracing): an alternative to a designed lateral
 * system, for the buildings that section covers.
 *
 * 1. The IRC Code of Record. A model with none gets a SAMPLE IRC 2021 record.
 * 2. A 30 ft x 24 ft house with doors and windows, 8 ft walls, two stories.
 * 3. The braced wall lines: four a story, wood structural panels between the
 *    openings. Each line's length is the number the engineer reads from Table
 *    R602.10.3(1), with the line spacing it was read for. Mutiny doesn't hold
 *    the table, so these are SAMPLE numbers.
 * 4. Read it back: spacing, adjustment factors, length needed and provided.
 * 5. Cut a 12 ft garage door into the lower south wall. The line still has the
 *    length, but its last panel is too far from the corner: the finding names
 *    the clause. Nothing is changed to fix it.
 * 6. The same house in Seismic Design Category D1. Its end walls are 30 ft
 *    apart, over the 25 ft allowed there, so the room between them is stated.
 *
 * It checks what the walls show, and for line 1A how its panels are joined to
 * the floor and the foundation, as stated. It doesn't check nailing, uplift or
 * foundations. Compare it with your own reading of the code.
 *
 * Run it: `npm run example -- residential-wall-bracing`.
 */
import { building, defineScript, structural, units, type WallBracingSpec } from "@permitzip/bim-script";

const { ft, in: inch } = units;
const SAMPLE = "SAMPLE: replace with your own reading of the 2021 IRC";
// Away from anything else, so it also runs on a model that already has a building.
const [X0, Y0] = [1400, -420];
const at = (x: number, y: number) => ({ x: ft(X0 + x), y: ft(Y0 + y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "component", "determination"] },
  parameters: {},
  notes: { publicNote: "Build a two-story 30 ft x 24 ft wood house and check its braced wall lines by IRC 2021 R602.10, on SAMPLE table lengths; then cut in a garage door and see which rule its line breaks." },
  run(ctx) {
    const isIrc = (d: unknown) => typeof d === "object" && d !== null && "determination" in d && (d.determination as { readonly key?: unknown }).key === "code_of_record.structural.irc";
    if (!ctx.model.ofKind("determination").some(isIrc)) {
      ctx.edit({
        type: "record_determination", determinationId: "det-code-structural-irc-sample", subject: { kind: "model" }, key: "code_of_record.structural.irc",
        title: "Structural Code of Record: IRC 2021 (SAMPLE)", value: "IRC 2021",
        inputs: [{ key: "instrument", value: "IRC" }, { key: "edition", value: "2021" }, { key: "source_reference", value: "SAMPLE record for the wall bracing example; replace with the project's adoption record" }],
        reasoning: "SAMPLE record so the example runs on a model with no IRC Code of Record. Not an adoption finding.",
        decidedBy: "Example script", decidedAt: "2026-12-26T00:00:00Z", edition: "2021", confidence: "low",
      });
    }

    const l1 = building.level(ctx, { name: "WB Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "WB Level 2", elevation: ft(9) });
    const story = (level: string) => {
      const wall = (from: [number, number], to: [number, number]) => building.wall(ctx, { level, from: at(...from), to: at(...to), thickness: inch(5.5), height: ft(8) });
      const south = wall([0, 0], [30, 0]);
      const north = wall([0, 24], [30, 24]);
      building.window(ctx, { wall: south, along: ft(8), width: ft(4), height: ft(4), sill: ft(3) });
      building.window(ctx, { wall: north, along: ft(15), width: ft(6), height: ft(4), sill: ft(3) });
      return { south, north, west: wall([0, 0], [0, 24]), east: wall([30, 0], [30, 24]) };
    };
    const lower = story(l1);
    const upper = story(l2);
    building.door(ctx, { wall: lower.south, along: ft(15), width: ft(3), height: inch(80) });

    const line = (id: string, direction: "x" | "y", wall: string, tableFt: number, spacingFt: number): WallBracingSpec["lines"][number] => ({ id, direction, walls: [{ wall, method: "WSP" }], wind: { ft: tableFt, spacingFt, source: SAMPLE }, gypsumInside: true, blocked: true });
    // How line 1A's panels join the floor over them and the foundation, as the engineer states it (R602.10.8, R602.10.9).
    const joined = {
      bottom: { to: "foundation", anchoredByCode: true }, top: { to: "floor", joists: "perpendicular", member: "rim_or_band", platesByTable: true }, support: { on: "foundation" }, source: SAMPLE,
    } as const;
    const spec: WallBracingSpec = {
      basis: {
        dwelling: { kind: "detached", source: SAMPLE }, wind: { mph: 115, exposure: "B", source: SAMPLE }, seismic: { sdc: "B", source: SAMPLE }, veneer: { kind: "none", source: SAMPLE },
        upliftPath: { text: "roof ties at each rafter, straps between stories", source: SAMPLE },
      },
      stories: [
        { level: l1, supports: "roof_1_floor", heightFt: 9, eaveToRidgeFt: 6, source: SAMPLE },
        { level: l2, supports: "roof", heightFt: 9, eaveToRidgeFt: 6, source: SAMPLE },
      ],
      lines: [
        { ...line("1A", "x", lower.south, 8, 24), walls: [{ wall: lower.south, method: "WSP", connection: joined }] }, line("1B", "x", lower.north, 8, 24), line("1C", "y", lower.west, 10, 30), line("1D", "y", lower.east, 10, 30),
        line("2A", "x", upper.south, 4.5, 24), line("2B", "x", upper.north, 4.5, 24), line("2C", "y", upper.west, 5.5, 30), line("2D", "y", upper.east, 5.5, 30),
      ],
    };
    const set = structural.wallBracing(ctx, spec);

    const words = (m: { readonly value: number } | null) => (m === null ? null : `${(m.value / 0.3048).toFixed(2)} ft`);
    const show = () => {
      const r = structural.wallBracingOf(ctx, set);
      return {
        codeOfRecord: r.codeOfRecord.text, complete: r.complete,
        lines: r.lines.map((l) => ({ line: l.id, status: l.status, needed: words(l.required), governs: l.governs, provided: words(l.provided), spacing: words(l.spacing), factors: l.factors.wind })),
        findings: r.findings.map((f) => `${f.severity}: ${f.message}`),
      };
    };
    ctx.report("4. Braced wall lines", show());

    building.wallOpening(ctx, { wall: lower.south, along: ft(23.5), width: ft(12), height: ft(7), sill: ft(0) });
    const after = structural.wallBracingOf(ctx, set);
    ctx.report("5. With a 12 ft garage door in line 1A", {
      line: show().lines[0],
      panels: after.lines[0]?.panels.map((p) => ({ length: words(p.length), countsFor: words(p.countsFor), why: p.why })),
      findings: after.findings.filter((f) => f.line === "1A").map((f) => f.message),
    });

    const inD1 = (wideRooms?: WallBracingSpec["basis"]["wideRooms"]) => {
      structural.wallBracing(ctx, { ...spec, id: set, basis: { ...spec.basis, seismic: { sdc: "D1", source: SAMPLE }, ...(wideRooms ? { wideRooms } : {}) } });
      return structural.wallBracingOf(ctx, set).findings.filter((f) => f.code === "spacing-room").map((f) => f.message);
    };
    const room = (a: string, b: string): { lines: [string, string]; areaSqFt: number; source: string } => ({ lines: [a, b], areaSqFt: 700, source: SAMPLE });
    ctx.report("6. In SDC D1, lines over 25 ft apart", { nothingStated: inD1(), withTheRoomOnLevel1: inD1([room("1C", "1D")]) });
    structural.wallBracing(ctx, { ...spec, id: set });
    ctx.label("Braced wall lines by IRC 2021 R602.10. SAMPLE table lengths, not for construction.");
  },
});
