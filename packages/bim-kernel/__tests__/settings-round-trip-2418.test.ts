/**
 * @jest-environment node
 *
 * #2418: saving and reopening a model must give back the same settings.
 * A plain JSON save wrote an add-on pin's kept fields under `extensions`, one
 * level deeper on each save, and `readModelSettings` dropped settings keys it
 * didn't know. `writeModelSettings` is the one settings writer: pins flat with
 * their kept fields, unknown keys kept. The reader lifts `extensions` that a
 * plain save already nested, so models saved before the fix heal on open.
 */
import { DEFAULT_SETTINGS, readModelSettings, writeModelSettings, type ModelSettings } from "../src";
import { readStoredPackPin, storedPackPin, writePackPin } from "../src/packs";

const digest: `sha256:${string}` = `sha256:${"a".repeat(64)}`;
const stored = {
  ...DEFAULT_SETTINGS,
  packs: [
    { id: "acme", version: "1.2.0", digest, tier: "data", catalogue: "https://packages.example.com" },
    { id: "odd", version: "2.0.0", tier: "isolate", digest: "blake3:abcdef0123456789" },
  ],
  futureSetting: { keep: true },
};
const reopen = (settings: unknown): ModelSettings => readModelSettings(JSON.parse(JSON.stringify(settings)));

describe("model settings survive save and reopen (#2418)", () => {
  const first = readModelSettings(stored);

  it("reads the pins with their kept fields and keeps the unknown key", () => {
    expect(first.packs).toEqual([
      { id: "acme", version: "1.2.0", digest, tier: "data", extensions: { catalogue: "https://packages.example.com" } },
      { id: "odd", version: "2.0.0", tier: "isolate", extensions: { digest: "blake3:abcdef0123456789" } },
    ]);
    expect((first as unknown as Record<string, unknown>).futureSetting).toEqual({ keep: true });
  });

  it("writes the stored shape back exactly", () => {
    expect(writeModelSettings(first)).toEqual(stored);
  });

  it("three saves through the settings writer give the same settings each time", () => {
    let settings = first;
    for (let cycle = 1; cycle <= 3; cycle += 1) {
      const text = JSON.stringify(writeModelSettings(settings));
      expect(JSON.parse(text)).toEqual(stored);
      settings = readModelSettings(JSON.parse(text));
      expect(settings).toEqual(first);
    }
  });

  it("three plain JSON saves (no writer) still give the same settings each time", () => {
    let settings = first;
    for (let cycle = 1; cycle <= 3; cycle += 1) {
      settings = reopen(settings);
      expect(settings).toEqual(first);
    }
  });

  it("keeps the foreign digest's note on every reopen", () => {
    let settings = first;
    for (let cycle = 1; cycle <= 3; cycle += 1) {
      settings = reopen(settings);
      const odd = settings.packs?.find((p) => p.id === "odd");
      const read = readStoredPackPin(JSON.parse(JSON.stringify(odd)));
      if (!read.ok) throw new Error(read.reason);
      expect(read.notes.some((n) => n.includes("blake3:abcdef0123456789") && n.includes("can't check"))).toBe(true);
    }
  });

  it("heals settings a plain save already nested", () => {
    const nested = {
      ...DEFAULT_SETTINGS,
      packs: [
        { id: "acme", version: "1.2.0", digest, tier: "data", extensions: { extensions: { extensions: { catalogue: "https://packages.example.com" } } } },
        { id: "odd", version: "2.0.0", tier: "isolate", extensions: { extensions: { extensions: { digest: "blake3:abcdef0123456789" } } } },
      ],
    };
    const healed = readModelSettings(nested);
    expect(healed.packs).toEqual(first.packs);
    expect(writeModelSettings(healed).packs).toEqual(stored.packs);
  });

  it("a field already at the top of a pin wins over a nested copy", () => {
    const read = readStoredPackPin({ id: "acme", version: "1.2.0", digest, tier: "data", catalogue: "top", extensions: { catalogue: "nested", digest: "blake3:00" } });
    if (!read.ok) throw new Error(read.reason);
    expect(read.pin).toEqual({ id: "acme", version: "1.2.0", digest, tier: "data", extensions: { catalogue: "top" } });
  });

  it("reading settings it returned gives the same settings", () => {
    expect(readModelSettings(first)).toEqual(first);
    expect(readModelSettings(readModelSettings(first))).toEqual(first);
  });

  it("storedPackPin preserves every pin readStoredPackPin returns, and reading the result gives the pin back", () => {
    const pins: unknown[] = [
      ...stored.packs,
      { id: "struct", version: "0.1.0" },
      { id: "a", version: "1", digest, tier: "data" },
      { id: "b", version: "1", digest },
      { id: "c", version: "1", tier: "code" },
      { id: "d", version: "1", digest: "blake3:ff" },
      { id: "e", version: "1", digest, tier: 7 },
      { id: "f", version: "1", digest: 12, tier: "" },
      { id: "g", version: "1", digest, tier: "data", extensions: "a newer field named extensions" },
    ];
    for (const raw of pins) {
      const read = readStoredPackPin(raw);
      if (!read.ok) throw new Error(read.reason);
      const written = storedPackPin(read.pin);
      expect(written).toEqual(raw);
      const again = readStoredPackPin(JSON.parse(JSON.stringify(written)));
      expect(again).toEqual(read);
    }
  });

  it("writePackPin still refuses incomplete and conflicting identity fields", () => {
    expect(() => writePackPin({ id: "x", version: "1", digest })).toThrow(/together/);
    expect(() => writePackPin({ id: "x", version: "1", tier: "data" })).toThrow(/together/);
    expect(() => writePackPin({ id: "x", version: "1", digest: "blake3:ff" as `sha256:${string}` })).toThrow(/sha256/);
    expect(() => writePackPin({ id: "x", version: "1", tier: "data", extensions: { digest } })).toThrow(/kept pin field/);
    expect(() => writePackPin({ id: "x", version: "1", digest, tier: "data", extensions: { tier: "code" } })).toThrow(/can't be named "tier"/);
    expect(() => writePackPin({ id: "x", version: "1", extensions: { id: "y" } })).toThrow(/can't be named "id"/);
  });

  it("writeModelSettings reads a pin still in its stored shape before writing it", () => {
    const made = { ...DEFAULT_SETTINGS, packs: stored.packs } as unknown as ModelSettings;
    expect(writeModelSettings(made).packs).toEqual(stored.packs);
  });

  it("will not promote an id or version supplied only by nested fields", () => {
    expect(readStoredPackPin({ version: "1", extensions: { id: "other" } }).ok).toBe(false);
    expect(readStoredPackPin({ id: "x", extensions: { version: "2" } }).ok).toBe(false);
  });

  it("a settings key named __proto__ is kept as a key", () => {
    const raw = JSON.parse(`{"minStraightMm":150,"tapEndClearanceMm":300,"minTapSpacingMm":600,"connectorToleranceMm":0.5,"__proto__":{"polluted":true}}`) as unknown;
    const read = readModelSettings(raw);
    expect(Object.hasOwn(read, "__proto__")).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(JSON.parse(JSON.stringify(writeModelSettings(read)))).toEqual(raw);
  });
});
