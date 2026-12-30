// SPDX-License-Identifier: Apache-2.0
import { allocateSeatingGains, type AllocateSeatingGainsSpec } from "../src/gains/seating-gains";

const room: AllocateSeatingGainsSpec = {
  spaceId: "auditorium", source: "ticket count", interval: "matinee",
  people: 100, totalWPerPerson: 125, sensibleWPerPerson: 75, lightingW: 1000,
  areas: [{ id: "balcony", people: 30, lightingW: 200 }],
};

it("replaces a single allowance without duplicating watts as more areas are described", () => {
  const first = allocateSeatingGains(room);
  expect(first.remaining).toEqual({ people: 70, sensibleW: 5250, latentW: 3500, lightingW: 800 });
  const final = allocateSeatingGains({ ...room, areas: [...room.areas, { id: "stalls", people: 70, lightingW: 800 }] });
  expect(final.remaining).toEqual({ people: 0, sensibleW: 0, latentW: 0, lightingW: 0 });
  for (const result of [first, final]) {
    const rows = [...result.areas, result.remaining];
    expect(rows.reduce((sum, r) => sum + r.people, 0)).toBe(100);
    expect(rows.reduce((sum, r) => sum + r.sensibleW + r.latentW + r.lightingW, 0)).toBe(result.totalW);
    expect(result.totalW).toBe(13500);
  }
});

it("rejects repeated seating, excess allowances and physically invalid inputs", () => {
  for (const patch of [{ people: 29 }, { lightingW: 199 }, { areas: [...room.areas, ...room.areas] },
    { people: 100.5 }, { sensibleWPerPerson: 126 }, { lightingW: NaN }, { totalWPerPerson: Number.MAX_VALUE }]) {
    expect(() => allocateSeatingGains({ ...room, ...patch })).toThrow();
  }
});

it("refuses an array-like object and an incomplete area list", () => {
  const invalid = { 0: room.areas[0], length: 1 };
  expect(() => allocateSeatingGains({ ...room, areas: invalid as unknown as AllocateSeatingGainsSpec["areas"] })).toThrow(/seating areas/);
  expect(() => allocateSeatingGains({ ...room, areas: Array<AllocateSeatingGainsSpec["areas"][number]>(2) })).toThrow(/unique ID/);
});

it("balances reported lighting exactly without granting extra watts for rounding", () => {
  const seats = (lightingW: number, ...lights: number[]) => allocateSeatingGains({
    ...room, lightingW, areas: lights.map((watts, index) => ({ id: String(index), people: 0, lightingW: watts })),
  });
  expect(seats(0.3, 0.1, 0.2).remaining.lightingW).toBe(0);
  expect(seats(0.3, 0.2).remaining.lightingW).toBe(0.1);
  expect(() => seats(0.3, 0.30000000000000004)).toThrow(/exceed/);
  expect(() => seats(1e16, 1e16, 0.1)).toThrow(/exceed/);
});
