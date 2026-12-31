/**
 * @jest-environment node
 *
 * A pipe size written in millimetres on an imported elbow: rounded from its inch size or its DN name, and never taken
 * for a neighbouring size, however close the small sizes lie.
 */
import { pipeProducts, type RunSize } from "../src";
import { pipeMaterialRow } from "../src/routing/pipe/material-rows";
import { nominalDn, writtenAsSize } from "../src/routing/pipe/nominal-size";

const IN = 25.4;
type PipeSize = Extract<RunSize, { shape: "pipe" }>;
const sizes = pipeProducts().flatMap((product) => product.sizes.map((row): PipeSize & { of: string } => ({ of: `${product.id} ${row.nominalIn}`, shape: "pipe", nominalMm: row.nominalIn * IN, material: pipeMaterialRow(product.materialId)!.fallback, materialId: product.materialId, spec: product.spec })));

it("takes every size by its nominal and its DN size, and by no other size of its product", () => {
  expect(sizes.length).toBeGreaterThan(20);
  for (const size of sizes) {
    const others = sizes.filter((s) => s.materialId === size.materialId && s.spec === size.spec && Math.abs(s.nominalMm - size.nominalMm) > 0.01);
    for (const mm of [size.nominalMm, nominalDn(size.nominalMm)]) {
      const names = others.some((o) => Math.min(Math.abs(o.nominalMm - mm), Math.abs(nominalDn(o.nominalMm) - mm)) < 0.01);
      expect([size.of, mm, writtenAsSize(mm, size)]).toEqual([size.of, mm, true]);
      if (!names) for (const other of others) expect([size.of, other.of, writtenAsSize(mm, other)]).toEqual([size.of, other.of, false]);
    }
  }
});

it("tells 1/4 in. from 1/8 in., which lie closer than a millimetre", () => {
  const copper = (inches: number): PipeSize => ({ shape: "pipe", nominalMm: inches * IN, material: "copper" });
  expect(writtenAsSize(6.35, copper(0.25))).toBe(true);
  expect(writtenAsSize(6.35, copper(0.125))).toBe(false);
  expect(writtenAsSize(6, copper(0.25))).toBe(false);
  expect(writtenAsSize(13, copper(0.5))).toBe(true);
  expect(writtenAsSize(10, copper(0.5))).toBe(false);
});
