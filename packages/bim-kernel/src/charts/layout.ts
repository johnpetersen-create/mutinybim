import { clipPolygonToConvex } from "../drawing/polygon-clip";
import type { Primitive } from "../drawing/sheet";
import { estimateTextWidthMm, fitTextToWidth, wrapTextToWidth } from "../drawing/table-blocks";
import { segmentSpansInOutline } from "../geometry";
import { clipSegment } from "../reference";
import type { Vec2 } from "../types";
import { axisPosition, type ChartTick } from "./axis";
import type { ChartStatus } from "./contract";
import type { ChartPoint, ChartResult, ChartSeriesDrawn } from "./evaluate";
import { drawArea, drawPath, drawSymbol, lineInk, seriesInks, type SeriesInk } from "./style";

/** A chart on paper, in mm from `min` with y down. Text keeps its size however small the chart is; marks give way first. */

const TITLE = 3.5;
const LABEL = 2.8;
/** 3/32 in, the smallest text a sheet prints. */
const TICK = 2.4;
const NOTE = 2.4;
/** Clear paper between two neighbours that aren't one paragraph: numbers and the axis name, the name and the legend. */
const GAP = 3;
/** From the axis line to its numbers, so the corner's two zeros stay apart. */
const OFF_AXIS = 2.4;
/** A bar no thicker than this, however few there are. */
const BAR = 25;
const LINE = 1.5;
const SYMBOL_R = 1.1;
/** The part of a symbol no name may cover; its own name starts just past it. */
const MARK_R = 0.9;
/** More points than this in one series are shaded by how many share a square. */
const SINGLE_POINTS = 2000;
const CELL = 1.5;

const wide = (text: string, size: number, bold = false) => estimateTextWidthMm(text, size, bold);

/** What is printed about the data. It says where the numbers stand, never who looked at them. */
export function chartStatusText(status: ChartStatus): string | null {
  switch (status.kind) {
    case "live":
      return null;
    case "typed":
      return "TYPED VALUES";
    case "saved":
      return `SAVED RESULT: ${status.from}`;
    case "out_of_date":
      return `OUT OF DATE: ${status.from}${status.why ? `. ${status.why}` : ""}`;
    case "inputs_not_listed":
      return `INPUTS NOT LISTED: ${status.from}`;
  }
}

const isLoud = (s: ChartStatus) => s.kind === "out_of_date" || s.kind === "inputs_not_listed";

function refusal(why: string, min: Vec2, size: Vec2): Primitive[] {
  const out: Primitive[] = [{ kind: "rect", at: min, size, pen: "thin" }];
  const lines = wrapTextToWidth(why, size.x - 8, LABEL);
  const height = LABEL * LINE * (lines.length + 1.5);
  let y = min.y + Math.max(LABEL + 2, (size.y - height) / 2 + LABEL);
  const middle = min.x + size.x / 2;
  out.push({ kind: "text", at: { x: middle, y }, text: "THIS CHART CAN'T BE DRAWN", size: LABEL, anchor: "middle", bold: true });
  y += LABEL * LINE * 1.5;
  for (const text of lines) {
    if (y > min.y + size.y - 1) break;
    out.push({ kind: "text", at: { x: middle, y }, text, size: LABEL, anchor: "middle" });
    y += LABEL * LINE;
  }
  return out;
}

/** Every nth tick, so no two printed labels touch. */
function spaced(ticks: readonly ChartTick[], position: (at: number) => number, extent: (t: ChartTick) => number): Set<number> {
  const at = ticks.map((t) => position(t.at));
  for (let every = 1; every < ticks.length; every++) {
    let clear = true;
    for (let i = every; i < ticks.length && clear; i += every) {
      const a = ticks[i - every];
      const b = ticks[i];
      if (a && b && Math.abs((at[i] ?? 0) - (at[i - every] ?? 0)) < (extent(a) + extent(b)) / 2 + 1) clear = false;
    }
    if (clear) return new Set(ticks.flatMap((_, i) => (i % every === 0 ? [i] : [])));
  }
  return new Set([0]);
}

interface Box {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}
const touching = (a: Box, b: Box) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

/** One path per unbroken run of points. */
function runs(points: readonly (ChartPoint | null)[]): ChartPoint[][] {
  const out: ChartPoint[][] = [[]];
  for (const p of points) {
    if (p) out[out.length - 1]?.push(p);
    else if (out[out.length - 1]?.length) out.push([]);
  }
  return out.filter((r) => r.length > 0);
}

/** Drops points closer together than a pen can show, keeping each place's highest and lowest, so a year of hours prints its peaks. */
function thin(path: readonly Vec2[]): readonly Vec2[] {
  if (path.length < 600) return path;
  const out: Vec2[] = [];
  let bucket: Vec2[] = [];
  let left = Number.NaN;
  const flush = () => {
    const first = bucket[0];
    const last = bucket[bucket.length - 1];
    if (!first || !last) return;
    const low = bucket.reduce((a, b) => (b.y < a.y ? b : a));
    const high = bucket.reduce((a, b) => (b.y > a.y ? b : a));
    for (const p of bucket) if (p === first || p === low || p === high || p === last) out.push(p);
    bucket = [];
  };
  for (const p of path) {
    if (!(Math.abs(p.x - left) < 0.3)) {
      flush();
      left = p.x;
    }
    bucket.push(p);
  }
  flush();
  return out;
}

/** The chart, or a framed note saying why there is none. Never a blank box. */
export function drawChart(result: ChartResult, min: Vec2, size: Vec2): Primitive[] {
  if ("refused" in result) return refusal(result.refused, min, size);
  const c = result.drawing;
  const out: Primitive[] = [];
  const right = min.x + size.x;
  const bottom = min.y + size.y;
  let top = min.y + 1;
  if (c.title) {
    for (const text of wrapTextToWidth(c.title, size.x - 4, TITLE, true)) {
      top += TITLE;
      out.push({ kind: "text", at: { x: min.x + size.x / 2, y: top }, text, size: TITLE, anchor: "middle", bold: true });
      top += TITLE * (LINE - 1);
    }
    top += 1;
  }
  top += TICK / 2;

  // Under the chart, from the bottom up: notes, how the data stands, the legend.
  let foot = bottom - 0.6;
  const footnotes = [
    ...c.statuses.flatMap((s) => {
      const text = chartStatusText(s);
      return text ? wrapTextToWidth(text, size.x - 2, NOTE, isLoud(s)).map((line) => ({ text: line, bold: isLoud(s) })) : [];
    }),
    ...c.notes.flatMap((n) => wrapTextToWidth(n, size.x - 2, NOTE).map((line) => ({ text: line, bold: false }))),
  ];
  for (const n of [...footnotes].reverse()) {
    out.push({ kind: "text", at: { x: min.x + 1, y: foot }, text: n.text, size: NOTE, anchor: "start", ...(n.bold ? { bold: true } : {}) });
    foot -= NOTE * LINE;
  }
  if (footnotes.length) foot -= GAP;

  const ink = seriesInks(c.series);
  const swatch = 8;
  const legendRows: { readonly at: number; readonly index: number; readonly text: string }[][] = [[]];
  if (c.legend) {
    let x = 0;
    c.series.forEach((s, index) => {
      if (!s.points.some(Boolean) || (s.named ?? "legend") !== "legend") return;
      const text = fitTextToWidth(s.label, TICK, size.x - swatch - 6);
      const width = swatch + 1.5 + wide(text, TICK) + 4;
      if (x > 0 && x + width > size.x - 2) {
        legendRows.push([]);
        x = 0;
      }
      legendRows[legendRows.length - 1]?.push({ at: x, index, text });
      x += width;
    });
    for (const row of [...legendRows].reverse()) {
      const last = row[row.length - 1];
      if (!last) continue;
      const start = min.x + (size.x - (last.at + swatch + 1.5 + wide(last.text, TICK))) / 2;
      for (const item of row) drawSwatch(out, c.series[item.index], ink[item.index], { x: start + item.at, y: foot - TICK / 2 }, swatch, item.text);
      foot -= TICK * 1.8;
    }
    foot -= GAP - TICK * 0.4;
  }

  const onRight = c.y.side === "right";
  const yWide = Math.min(size.x * 0.35, Math.max(...c.y.ticks.map((t) => wide(t.label, TICK)), 0));
  const near = LABEL + GAP + yWide + (c.y.scale === "category" ? 2 : 1.4);
  const lastX = c.x.ticks[c.x.ticks.length - 1];
  const spill = c.x.scale === "category" || !lastX ? 0 : wide(lastX.label, TICK) / 2;
  let x0 = min.x + (onRight ? Math.max(3, spill) : near);
  let x1 = right - (onRight ? near : Math.max(1.5, spill));
  if (c.x.label) {
    out.push({ kind: "text", at: { x: (x0 + x1) / 2, y: foot }, text: fitTextToWidth(c.x.label, LABEL, x1 - x0), size: LABEL, anchor: "middle" });
    foot -= LABEL + GAP;
  }
  const sx = (v: number) => x0 + axisPosition(c.x, v) * (x1 - x0);
  const pitch = c.x.scale === "category" ? (x1 - x0) / Math.max(1, c.x.ticks.length) : Infinity;
  const longest = Math.max(...c.x.ticks.map((t) => wide(t.label, TICK)), 0);
  const upright = longest > pitch - 1;
  const xRoom = upright ? Math.min(longest, size.y * 0.3) + 1 : TICK + OFF_AXIS;
  const y1 = foot - xRoom;
  let y0 = top;
  if (x1 - x0 < 15 || y1 - y0 < 12) return refusal("There is no room for the plot at this size. Make the chart larger.", min, size);
  if (c.equalScale) {
    const [across, up] = [c.x.max - c.x.min, c.y.max - c.y.min];
    const mm = Math.min((x1 - x0) / across, (y1 - y0) / up);
    // Centred across the paper and standing on its x axis, so the axis names stay beside it.
    const spare = (x1 - x0 - across * mm) / 2;
    x0 += spare;
    x1 -= spare;
    y0 = y1 - up * mm;
  }
  const sy = (v: number) => y1 - axisPosition(c.y, v) * (y1 - y0);
  /** First category at the top, as the rows read. */
  const syOf = c.y.scale === "category" ? (v: number) => y0 + axisPosition(c.y, v) * (y1 - y0) : sy;
  const place = (p: Vec2): Vec2 => ({ x: sx(p.x), y: syOf(p.y) });
  const lo = { x: x0, y: y0 };
  const hi = { x: x1, y: y1 };
  const plot = [lo, { x: x1, y: y0 }, hi, { x: x0, y: y1 }];
  const clipped = (path: readonly Vec2[], ink: Parameters<typeof drawPath>[2]) => {
    let run: Vec2[] = [];
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1];
      const b = path[i];
      const seg = a && b ? clipSegment(a, b, lo, hi) : null;
      if (!seg || !b) continue;
      const end = run[run.length - 1];
      if (!end || Math.hypot(end.x - seg[0].x, end.y - seg[0].y) > 1e-6) {
        drawPath(out, run, ink);
        run = [seg[0]];
      }
      run.push(seg[1]);
    }
    drawPath(out, run, ink);
  };

  // The grid first, so no line of it shows through a bar.
  const xShown = spaced(c.x.ticks, sx, (t) => (upright ? TICK : wide(t.label, TICK)));
  const yShown = spaced(c.y.ticks, syOf, () => TICK);
  const taken: Box[] = [];
  const region = c.region?.map(place);
  const gridline = (a: Vec2, b: Vec2) => {
    // Only over the part of the plot that means anything.
    const [ux, uy] = [Math.sign(b.x - a.x), Math.sign(b.y - a.y)];
    const at = (s: number): Vec2 => ({ x: a.x + ux * s, y: a.y + uy * s });
    const spans = region ? segmentSpansInOutline(region, a, b) : [[0, Math.hypot(b.x - a.x, b.y - a.y)] as const];
    for (const [from, to] of spans) out.push({ kind: "line", a: at(from), b: at(to), pen: "thin", dash: [0.5, 1], tone: "halftone" });
  };
  for (const t of c.x.scale === "category" ? [] : c.x.ticks) gridline({ x: sx(t.at), y: y0 }, { x: sx(t.at), y: y1 });
  for (const t of c.y.scale === "category" ? [] : c.y.ticks) gridline({ x: x0, y: sy(t.at) }, { x: x1, y: sy(t.at) });
  const curves = c.grid.map((line) => ({ ...line, path: line.points.map(place) }));
  const inGrid = new Busy(lo);
  for (const { path, dash = "solid", pen = "thin" } of curves) {
    // A heavier line is a boundary (saturation), so it prints full.
    clipped(path, { ...lineInk({ dash, pen }), ...(pen === "thin" ? { tone: "halftone" } : {}) });
    inGrid.path(path);
  }
  const namedCurves = c.references.flatMap((r) => (r.path && r.label ? [r.path.map(place)] : []));
  for (const line of curves) {
    const { path } = line;
    // A reference on this very curve says its own name.
    if (!line.label || namedCurves.some((r) => runsAlong(path.filter((p) => inside(p, lo, hi)), r))) continue;
    const seen = path.filter((p) => p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1);
    const end = seen[seen.length - 1];
    if (end) label(out, taken, inGrid, line.label, end, lo, hi);
  }
  const bars = c.barSlots || 1;
  const centres = (p: ChartPoint) => (c.barsLieDown ? p.y : p.x);
  const spots = [...new Set(c.series.flatMap((s) => (s.mark === "bar" ? s.points.flatMap((p) => (p ? [centres(p)] : [])) : [])))].sort((a, b) => a - b);
  const gapOf = c.barsLieDown || c.x.scale === "category" ? 1 : spots.slice(1).reduce((least, s, i) => Math.min(least, s - (spots[i] ?? s)), Infinity);
  const along = c.barsLieDown ? c.y : c.x;
  const mmPerUnit = (c.barsLieDown ? y1 - y0 : x1 - x0) / (along.max - along.min);
  const group = Math.min((Number.isFinite(gapOf) ? gapOf : (c.x.max - c.x.min) / 4) * 0.8, (BAR * bars) / mmPerUnit);
  const numbers: BarNumber[] = [];
  c.series.forEach((s, i) => {
    const mine = ink[i];
    if (mine?.kind !== "fill") return;
    const area = mine.ink;
    const fill = (outline: readonly Vec2[]) => {
      const kept = clipPolygonToConvex(outline, plot);
      if (kept.length >= 3) drawArea(out, kept, area);
    };
    if (s.mark === "bar") {
      for (const p of s.points) {
        if (!p) continue;
        const at = centres(p) - group / 2 + ((s.slot ?? 0) * group) / bars;
        const to = at + group / bars;
        const from = p.from ?? 0;
        const [a, b] = c.barsLieDown ? [place({ x: from, y: at }), place({ x: p.x, y: to })] : [place({ x: at, y: from }), place({ x: to, y: p.y })];
        const box = { x0: Math.min(a.x, b.x), x1: Math.max(a.x, b.x), y0: Math.min(a.y, b.y), y1: Math.max(a.y, b.y) };
        if (p.value !== undefined) numbers.push({ lines: numberLines(p.value, p.of, c.barsLieDown, box), box, down: (c.barsLieDown ? p.x : p.y) < from, piled: p.from !== undefined });
        if (box.x1 - box.x0 > 0.02 && box.y1 - box.y0 > 0.02) fill([{ x: box.x0, y: box.y0 }, { x: box.x1, y: box.y0 }, { x: box.x1, y: box.y1 }, { x: box.x0, y: box.y1 }]);
      }
      return;
    }
    for (const run of runs(s.points)) {
      const edge = thin(run.map(place));
      const back = thin(run.map((p) => place({ x: p.x, y: p.from ?? 0 }))).toReversed();
      if (run.length > 1) fill([...edge, ...back]);
    }
  });

  out.push({ kind: "line", a: { x: x0, y: y1 }, b: hi, pen: "medium" }, { kind: "line", a: { x: onRight ? x1 : x0, y: y0 }, b: { x: onRight ? x1 : x0, y: y1 }, pen: "medium" });
  c.x.ticks.forEach((t, i) => {
    if (!xShown.has(i)) return;
    if (upright) out.push({ kind: "text", at: { x: sx(t.at) + TICK / 2, y: y1 + 1 }, text: fitTextToWidth(t.label, TICK, xRoom - 1), size: TICK, anchor: "end", rotate: -90 });
    else out.push({ kind: "text", at: { x: sx(t.at), y: y1 + TICK + OFF_AXIS }, text: t.label, size: TICK, anchor: "middle" });
  });
  c.y.ticks.forEach((t, i) => {
    if (yShown.has(i)) out.push({ kind: "text", at: { x: onRight ? x1 + 1.4 : x0 - 1.4, y: syOf(t.at) + TICK / 2 }, text: fitTextToWidth(t.label, TICK, yWide), size: TICK, anchor: onRight ? "start" : "end" });
  });
  if (c.y.label) out.push({ kind: "text", at: { x: onRight ? x1 + near - 0.6 : x0 - near + LABEL, y: (y0 + y1) / 2 }, text: fitTextToWidth(c.y.label, LABEL, y1 - y0), size: LABEL, anchor: "middle", rotate: -90 });

  if (numbers.every((n) => numberFits(n, c.barsLieDown))) for (const n of numbers) barNumber(out, taken, n, c.barsLieDown, lo, hi);
  const thick = (mmPerUnit * group) / bars;
  for (const n of thick < TICK ? [] : c.noValue) {
    const text = "no value";
    const at = n.at - group / 2 + ((n.slot + 0.5) * group) / bars;
    if (c.barsLieDown) out.push({ kind: "text", at: { x: x0 + 1.4, y: syOf(at) + TICK / 2 }, text, size: TICK, anchor: "start", italic: true });
    else if (wide(text, TICK) < thick) out.push({ kind: "text", at: { x: sx(at), y: y1 - 1.4 }, text, size: TICK, anchor: "middle", italic: true });
    else out.push({ kind: "text", at: { x: sx(at) + TICK / 2, y: y1 - 1.4 }, text, size: TICK, anchor: "start", rotate: -90, italic: true });
  }

  /** Names that go beside a line: placed once every line is down, so none is printed through. */
  const named: { readonly text: string; readonly path: readonly Vec2[] }[] = [];
  const busy = new Busy(lo);
  for (const n of numbers) busy.box(n.box);
  for (const r of c.references) {
    if (r.path) {
      const path = r.path.map(place);
      clipped(path, lineInk({ pen: "wide", dash: "long_dash", ...r.style }));
      busy.path(path);
      if (r.label) named.push({ text: r.label, path });
      continue;
    }
    const p = r.axis === "x" ? sx(r.at) : syOf(r.at);
    if (r.axis === "x" ? p < x0 - 0.01 || p > x1 + 0.01 : p < y0 - 0.01 || p > y1 + 0.01) continue;
    const path = r.axis === "x" ? [{ x: p, y: y1 }, { x: p, y: y0 }] : [{ x: x0, y: p }, { x: x1, y: p }];
    drawPath(out, path, lineInk({ pen: "wide", dash: "long_dash", ...r.style }));
    busy.path(path);
    if (r.label) named.push({ text: r.label, path });
  }

  // Lines and points, over everything.
  const labels: { readonly at: Vec2; readonly text: string }[] = [];
  let densest = 0;
  c.series.forEach((s, i) => {
    const mine = ink[i];
    if (!mine) return;
    const paper = s.points.map((p) => (p ? { ...p, ...place(p) } : null));
    for (const p of paper) if (p?.label && inside(p, lo, hi)) labels.push({ at: p, text: p.label });
    if (mine.kind === "line") {
      const line = mine.ink;
      const symbol = line.symbol ? { symbol: line.symbol, solid: true, ...(line.color ? { color: line.color } : {}) } : null;
      for (const run of runs(paper)) {
        const path = thin(s.mark === "step" ? stairs(run, c.x.scale === "category" ? pitch : null) : run);
        clipped(path, line);
        busy.path(path);
        if (!symbol) continue;
        let since = 6 + i;
        let before: Vec2 | null = null;
        for (const p of run) {
          since += before ? Math.hypot(p.x - before.x, p.y - before.y) : 0;
          before = p;
          if (since < 14 || !inside(p, lo, hi)) continue;
          drawSymbol(out, p, SYMBOL_R, symbol);
          since = 0;
        }
      }
      return;
    }
    if (mine.kind === "fill" && s.mark !== "bar") {
      for (const run of runs(paper)) {
        busy.path(run);
        busy.path(run.flatMap((p) => (p.from === undefined ? [] : [{ x: p.x, y: syOf(p.from) }])));
      }
    }
    if (mine.kind !== "point") return;
    const shown = paper.filter((p): p is ChartPoint => p !== null && inside(p, lo, hi));
    if (shown.length > SINGLE_POINTS) densest = Math.max(densest, cloud(out, shown, lo));
    else for (const p of shown) drawSymbol(out, p, shown.length > 300 ? SYMBOL_R / 2 : SYMBOL_R, mine.ink);
    for (const p of shown) {
      const mark = { x0: p.x - MARK_R, y0: p.y - MARK_R, x1: p.x + MARK_R, y1: p.y + MARK_R };
      busy.box(mark);
      // A name never hides a point. Among hundreds there may be no other place.
      if (shown.length <= 300) taken.push(mark);
    }
  });
  c.series.forEach((s) => {
    if (s.named !== "end") return;
    const path = runs(s.points).at(-1)?.map(place);
    if (path) named.push({ text: s.label, path });
  });
  for (const n of named) labelAlong(out, taken, busy, n.text, n.path, lo, hi);
  let unlabeled = 0;
  for (const l of labels) if (!label(out, taken, busy, l.text, l.at, lo, hi)) unlabeled++;
  const small = [...(densest ? [`Darker squares hold more points, up to ${densest}`] : []), ...(unlabeled ? [`${unlabeled} labels don't fit`] : [])].join(". ");
  if (small) out.push({ kind: "text", at: { x: x1 - 0.5, y: y0 + NOTE }, text: small, size: NOTE, anchor: "end", mask: true });
  return out;
}

interface BarNumber {
  readonly lines: readonly string[];
  readonly box: Box;
  readonly down: boolean;
  readonly piled: boolean;
}

/** "29 (7 of 9 spaces)" for a total some rows had no value for; the count goes on a line of its own over an upright bar, which is seldom wide enough. */
function numberLines(value: string, of: ChartPoint["of"], lying: boolean, box: Box): readonly string[] {
  if (!of) return [value];
  const count = `${of.have} of ${of.all}`;
  if (lying) return [`${value} (${count} ${of.rowsAre})`];
  const full = `(${count} ${of.rowsAre})`;
  return [value, wide(full, TICK) <= box.x1 - box.x0 + 1 ? full : `(${count})`];
}

const LINES_APART = TICK * 1.4;
const linesWide = (lines: readonly string[]) => Math.max(...lines.map((t) => wide(t, TICK)));
const linesHigh = (lines: readonly string[]) => TICK + (lines.length - 1) * LINES_APART;

/** Whether a bar's number has room beside its neighbours, or inside its own piece of a pile. */
const numberFits = ({ box: b, lines, piled }: BarNumber, lying: boolean) =>
  lying ? b.y1 - b.y0 >= TICK && (!piled || b.x1 - b.x0 > linesWide(lines) + 1.5) : b.x1 - b.x0 + 1 >= linesWide(lines) && (!piled || b.y1 - b.y0 > linesHigh(lines) + 1.5);

/** A bar's number just past its end; inside when the plot stops there; in the middle of a piece of a pile. */
function barNumber(out: Primitive[], taken: Box[], n: BarNumber, lying: boolean, lo: Vec2, hi: Vec2): void {
  const { box: b, down } = n;
  const w = linesWide(n.lines);
  const h = linesHigh(n.lines);
  const [cx, cy] = [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
  const gap = 1.2;
  let at: Vec2;
  let on = n.piled;
  if (on) at = { x: cx, y: cy };
  else if (lying) {
    const out0 = down ? b.x0 - gap - w / 2 : b.x1 + gap + w / 2;
    on = out0 - w / 2 < lo.x || out0 + w / 2 > hi.x;
    at = { x: on ? (down ? b.x0 + gap + w / 2 : b.x1 - gap - w / 2) : out0, y: cy };
  } else {
    const out0 = down ? b.y1 + gap + h / 2 : b.y0 - gap - h / 2;
    on = out0 - h / 2 < lo.y || out0 + h / 2 > hi.y;
    at = { x: cx, y: on ? (down ? b.y1 - gap - h / 2 : b.y0 + gap + h / 2) : out0 };
  }
  const box = { x0: at.x - w / 2 - 0.5, x1: at.x + w / 2 + 0.5, y0: at.y - h / 2 - 0.5, y1: at.y + h / 2 + 0.5 };
  taken.push(box);
  // White under it, over a hatch or a gridline alike.
  out.push(
    { kind: "fill", points: [{ x: box.x0, y: box.y0 }, { x: box.x1, y: box.y0 }, { x: box.x1, y: box.y1 }, { x: box.x0, y: box.y1 }], grey: 1 },
    ...n.lines.map((text, i): Primitive => ({ kind: "text", at: { x: at.x, y: at.y - h / 2 + TICK + i * LINES_APART }, text, size: TICK, anchor: "middle" })),
  );
}

const inside = (p: Vec2, lo: Vec2, hi: Vec2) => p.x >= lo.x - 0.01 && p.x <= hi.x + 0.01 && p.y >= lo.y - 0.01 && p.y <= hi.y + 0.01;

/** Each value held until the next one starts: an hour's value is the hour's. A category holds it across its own width. */
function stairs(run: readonly Vec2[], width: number | null): Vec2[] {
  const out: Vec2[] = [];
  const last = run[run.length - 1];
  const before = run[run.length - 2];
  run.forEach((p, i) => {
    const next = run[i + 1];
    const from = width === null ? p.x : p.x - width / 2;
    const to = width !== null ? p.x + width / 2 : next ? next.x : last && before ? p.x + (last.x - before.x) : p.x;
    out.push({ x: from, y: p.y }, { x: to, y: p.y });
  });
  return out;
}

/** Points too close to tell apart, as squares shaded by how many they hold. Returns the fullest. */
function cloud(out: Primitive[], points: readonly Vec2[], origin: Vec2): number {
  const cells = new Map<string, { x: number; y: number; n: number }>();
  for (const p of points) {
    const x = Math.floor((p.x - origin.x) / CELL);
    const y = Math.floor((p.y - origin.y) / CELL);
    const cell = cells.get(`${x},${y}`);
    if (cell) cell.n++;
    else cells.set(`${x},${y}`, { x, y, n: 1 });
  }
  const most = Math.max(...[...cells.values()].map((v) => v.n));
  for (const { x, y, n } of cells.values()) {
    const a = { x: origin.x + x * CELL, y: origin.y + y * CELL };
    const b = { x: a.x + CELL, y: a.y + CELL };
    const shade = most === 1 ? 1 : Math.log(n) / Math.log(most);
    out.push({ kind: "fill", points: [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }], grey: 0.85 - 0.7 * Math.round(shade * 5) / 5 });
  }
  return most;
}

/** Where lines and points already are, by the square millimetre. */
class Busy {
  private readonly cells = new Set<string>();
  constructor(private readonly origin: Vec2) {}

  private cell(x: number, y: number): readonly [number, number] {
    return [Math.floor(x - this.origin.x), Math.floor(y - this.origin.y)];
  }

  path(points: readonly Vec2[]): void {
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      if (!a || !b) continue;
      const steps = Math.min(4000, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) * 2));
      for (let s = 0; s <= steps; s++) this.cells.add(this.cell(a.x + ((b.x - a.x) * s) / (steps || 1), a.y + ((b.y - a.y) * s) / (steps || 1)).join());
    }
  }

  box(b: Box): void {
    this.some(b, (key) => {
      this.cells.add(key);
      return false;
    });
  }

  under(b: Box): boolean {
    return this.some(b, (key) => this.cells.has(key));
  }

  private some(b: Box, test: (key: string) => boolean): boolean {
    const [x0, y0] = this.cell(b.x0, b.y0);
    const [x1, y1] = this.cell(b.x1, b.y1);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) if (test(`${x},${y}`)) return true;
    return false;
  }
}

/** The places a label may stand beside a point, best first, that are on the plot. */
function besides(text: string, at: Vec2, lo: Vec2, hi: Vec2, bold: boolean): Box[] {
  const w = wide(text, TICK, bold);
  const gap = 1.4;
  const spots: readonly (readonly [number, number])[] = [
    [at.x + gap, at.y - gap],
    [at.x - gap - w, at.y - gap],
    [at.x + gap, at.y + gap + TICK],
    [at.x - gap - w, at.y + gap + TICK],
    [at.x + gap * 1.3, at.y + TICK / 2],
    [at.x - gap * 1.3 - w, at.y + TICK / 2],
    [at.x - w / 2, at.y - gap * 1.4],
    [at.x - w / 2, at.y + gap * 1.4 + TICK],
  ];
  return spots.map(([x, y]) => ({ x0: x - 0.4, y0: y - TICK - 0.4, x1: x + w + 0.4, y1: y + 0.5 })).filter((b) => b.x0 >= lo.x && b.x1 <= hi.x && b.y0 >= lo.y - TICK && b.y1 <= hi.y);
}

function print(out: Primitive[], taken: Box[], text: string, box: Box, bold: boolean): void {
  taken.push(box);
  // Its own white ground: a text mask is sized by letter count, too narrow for capitals over a hatch.
  out.push(
    { kind: "fill", points: [{ x: box.x0, y: box.y0 }, { x: box.x1, y: box.y0 }, { x: box.x1, y: box.y1 }, { x: box.x0, y: box.y1 }], grey: 1 },
    { kind: "text", at: { x: box.x0 + 0.4, y: box.y1 - 0.5 }, text, size: TICK, anchor: "start", ...(bold ? { bold: true } : {}) },
  );
}

const free = (taken: readonly Box[]) => (b: Box) => !taken.some((t) => touching(b, t));

/** Text beside a point, off every line where it can be and over one on white where it can't; false when other text leaves no place. */
function label(out: Primitive[], taken: Box[], busy: Busy, text: string, at: Vec2, lo: Vec2, hi: Vec2): boolean {
  const open = besides(text, at, lo, hi, false).filter(free(taken));
  const box = open.find((b) => !busy.under(b)) ?? open[0];
  if (!box) return false;
  print(out, taken, text, box, false);
  return true;
}

/** A line's own name, from its far end back to the first place no other line or text is. It always prints. */
function labelAlong(out: Primitive[], taken: Box[], busy: Busy, text: string, path: readonly Vec2[], lo: Vec2, hi: Vec2): void {
  const every = 3;
  const own = new Busy(lo);
  own.path(path);
  let fallback: Box | undefined;
  for (const at of backAlong(path, every)) {
    if (!inside(at, lo, hi)) continue;
    const spots = besides(text, at, lo, hi, true);
    const open = spots.filter(free(taken));
    const clear = open.find((b) => !busy.under(b));
    if (clear) return print(out, taken, text, clear, true);
    // With other lines everywhere, over one of those, never over the line it names.
    fallback ??= open.find((b) => !own.under(b));
  }
  const end = path.findLast((p) => inside(p, lo, hi));
  const box = fallback ?? (end && besides(text, end, lo, hi, true)[0]);
  if (box) print(out, taken, text, box, true);
}

/** Whether every one of these points is on the path, within what a pen covers. */
function runsAlong(points: readonly Vec2[], path: readonly Vec2[]): boolean {
  const on = (p: Vec2) =>
    path.some((b, i) => {
      const a = path[i - 1];
      if (!a) return false;
      const [dx, dy] = [b.x - a.x, b.y - a.y];
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy) < 0.2;
    });
  return points.length > 0 && points.every(on);
}

/** Points along a path from its last, `every` mm apart. */
function* backAlong(path: readonly Vec2[], every: number): Generator<Vec2> {
  let due = 0;
  for (let i = path.length - 1; i > 0; i--) {
    const a = path[i];
    const b = path[i - 1];
    if (!a || !b) continue;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    for (; due <= length; due += every) yield length ? { x: a.x + ((b.x - a.x) * due) / length, y: a.y + ((b.y - a.y) * due) / length } : a;
    due -= length;
  }
  const only = path[0];
  if (path.length === 1 && only) yield only;
}

function drawSwatch(out: Primitive[], s: ChartSeriesDrawn | undefined, ink: SeriesInk | undefined, at: Vec2, width: number, text: string): void {
  if (!s || !ink) return;
  const end = { x: at.x + width, y: at.y };
  const middle = { x: at.x + width / 2, y: at.y };
  if (ink.kind === "line") {
    drawPath(out, [at, end], ink.ink);
    if (ink.ink.symbol) drawSymbol(out, middle, SYMBOL_R, { symbol: ink.ink.symbol, solid: true });
  } else if (ink.kind === "point") drawSymbol(out, middle, SYMBOL_R, ink.ink);
  else {
    const h = TICK * 0.55;
    drawArea(out, [{ x: at.x, y: at.y - h }, { x: end.x, y: at.y - h }, { x: end.x, y: at.y + h }, { x: at.x, y: at.y + h }], ink.ink);
  }
  out.push({ kind: "text", at: { x: end.x + 1.5, y: at.y + TICK / 2 }, text, size: TICK, anchor: "start" });
}
