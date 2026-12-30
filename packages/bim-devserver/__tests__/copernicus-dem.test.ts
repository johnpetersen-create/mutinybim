/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { deflateSync } from "node:zlib";
import { copernicusGlo30 } from "../src/copernicus-dem";
import { fetchSiteDem } from "@permitzip/bim-site-context";

// Construct a synthetic TIFF directory and a predictor-3 scanline, without
// shipping any Copernicus pixels or calling a live provider.
function fixture() {
  const header = Buffer.alloc(16384);
  header.writeUInt32LE(0x002a4949);
  header.writeUInt32LE(8, 4);
  let fields = 0, offset = 512;
  function field(tag: number, values: number[], real = false) {
    const at = 10 + fields++ * 12;
    header.writeUInt16LE(tag, at);
    header.writeUInt16LE(real ? 12 : 4, at + 2);
    header.writeUInt32LE(values.length, at + 4);
    if (values.length === 1 && !real) header.writeUInt32LE(values[0]!, at + 8);
    else {
      header.writeUInt32LE(offset, at + 8);
      for (const value of values) offset = real ? header.writeDoubleLE(value, offset) : header.writeUInt32LE(value, offset);
    }
  }
  const raw = Buffer.alloc(1024 ** 2 * 4);
  const pixel = Buffer.alloc(4);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      pixel.writeFloatBE(y * 16 + x - 100.25);
      for (let b = 0; b < 4; b++) raw[y * 4096 + x + 1024 * b] = pixel[b]!;
    }
    for (let i = y * 4096 + 4095; i > y * 4096; i--) raw[i] = raw[i]! - raw[i - 1]!;
  }
  const bytes = deflateSync(raw);
  for (const [tag, value] of [[256,3600],[257,3600],[258,32],[259,8],[277,1],[317,3],[322,1024],[323,1024],[339,3]] as const)
    field(tag, [value]);
  field(324, [20000]);
  field(325, [bytes.length]);
  field(33550, [1/3600,1/3600,0], true);
  field(33922, [0,0,0,-80,43,0], true);
  field(34735, [1,1,0,2,1025,0,1,2,2048,0,1,4326]);
  header.writeUInt16LE(fields, 8);
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    const headers = new Headers(init?.headers);
    const range = headers.get("range")!;
    calls.push(String(url) + " " + range);
    const body = range === "bytes=0-16383" ? header : bytes;
    return new Response(body, { status: 206, headers: { etag: '"tile"', "content-length": String(body.length),
      "content-range": range.replace("=", " ") + "/50000" } });
  };
  return { header, fetchImpl, calls };
}

const origin = { latitudeDeg: 43 - 8 / 3600, longitudeDeg: -80 + 8 / 3600 };

it("decodes real-format float planes, pins the cell, and reuses only a validated cached block", async () => {
  const { fetchImpl, calls } = fixture();
  const source = copernicusGlo30();
  for (let i = 0; i < 2; i++) {
    const { demGrid, demCoverage } = await fetchSiteDem(fetchImpl, origin, 120, source);
    expect(demCoverage).toMatchObject({ dimension: 9, received: 81, status: "complete" });
    expect(demGrid?.elevationsM[40]).toBe(35.75);
    expect(demGrid?.elevationsM[0]).toBe(-33.25);
    expect(demGrid?.demSource?.notice).toContain("WorldDEM-30");
  }
  expect(calls).toHaveLength(3);
  expect(calls[0]).toContain("N42_00_W080_00_DEM.tif bytes=0-16383");
  expect(calls[1]).toContain("bytes=20000-");
});

it("refuses a full response, an unsupported layout, a changed object and a missing adjacent tile", async () => {
  const { fetchImpl, header } = fixture();
  const full = await fetchSiteDem(async () => new Response("not a range"), origin, 120, copernicusGlo30());
  expect(full.demGrid).toBeUndefined();
  const stale = await fetchSiteDem(async (url, init) => {
    const reply = await fetchImpl(url, init);
    if (new Headers(init?.headers).has("if-match")) reply.headers.set("etag", '"new"');
    return reply;
  }, origin, 120, copernicusGlo30());
  expect(stale.demGrid).toBeUndefined();
  const seam = await fetchSiteDem(fetchImpl, { ...origin, longitudeDeg: -80 }, 120, copernicusGlo30());
  expect(seam.demCoverage).toMatchObject({ status: "partial", received: 45 });
  expect(seam.demGrid).toBeUndefined();
  header[0] = 0;
  expect((await fetchSiteDem(fetchImpl, origin, 120, copernicusGlo30())).demGrid).toBeUndefined();
});

it("withholds the grid when GDAL marks an in-range height as missing", async () => {
  const { fetchImpl, header, calls } = fixture();
  const count = header.readUInt16LE(8), at = 10 + count * 12;
  header.writeUInt16LE(count + 1, 8);
  header.writeUInt16LE(42113, at);
  header.writeUInt16LE(2, at + 2); // ASCII
  header.writeUInt32LE(6, at + 4);
  header.writeUInt32LE(16000, at + 8);
  header.write("35.75\0", 16000, "ascii"); // the center post of the otherwise complete grid
  const reply = await fetchSiteDem(fetchImpl, origin, 120, copernicusGlo30());
  expect(reply.demGrid).toBeUndefined();
  expect(calls).toHaveLength(1);
});

it("refuses a tile whose width isn't a whole number, instead of reporting made-up heights of 0 m", async () => {
  const { fetchImpl, header } = fixture();
  const locations = [{ latitude: 43, longitude: -79.01 }, { latitude: 43, longitude: -80 }];
  const read = async () => {
    const heights: number[] = [];
    await copernicusGlo30().read({ locations, fetchImpl, signal: new AbortController().signal, accept: (_index, z) => { heights.push(z); } });
    return heights;
  };
  // The width is the first field and the pixel scale the twelfth. Eleven whole posts read normally.
  const pixelScaleAt = header.readUInt32LE(10 + 11 * 12 + 8);
  header.writeUInt32LE(11, 10 + 8);
  header.writeDoubleLE(1 / 11, pixelScaleAt);
  expect(await read()).toEqual([-90.25, -100.25]);
  header.writeUInt16LE(12, 10 + 2);
  header.writeUInt32LE(16000, 10 + 8);
  header.writeDoubleLE(10.5, 16000);
  header.writeDoubleLE(1 / 10.5, pixelScaleAt);
  expect(await read()).toEqual([]);
});

it("scales Copernicus grid density across 100 m, 500 m, 2 km and 10 km radii and reads across a four-tile intersection", async () => {
  // Multi-tile fixture serving all 4 tiles meeting at (43 N, -80 W) and all 16 blocks per tile.
  const tileOrigin = { latitudeDeg: 43, longitudeDeg: -80 };
  const makeMultiTileFetch = () => {
    const raw = Buffer.alloc(1024 ** 2 * 4);
    const pixel = Buffer.alloc(4);
    pixel.writeFloatBE(125.5);
    for (let y = 0; y < 1024; y++) {
      for (let x = 0; x < 1024; x++) {
        for (let b = 0; b < 4; b++) raw[y * 4096 + x + 1024 * b] = pixel[b]!;
      }
      for (let i = y * 4096 + 4095; i > y * 4096; i--) raw[i] = raw[i]! - raw[i - 1]!;
    }
    const blockBytes = deflateSync(raw);
    const makeHeader = (west: number, south: number) => {
      const header = Buffer.alloc(16384);
      header.writeUInt32LE(0x002a4949);
      header.writeUInt32LE(8, 4);
      let fields = 0, offset = 512;
      const field = (tag: number, values: number[], real = false) => {
        const at = 10 + fields++ * 12;
        header.writeUInt16LE(tag, at);
        header.writeUInt16LE(real ? 12 : 4, at + 2);
        header.writeUInt32LE(values.length, at + 4);
        if (values.length === 1 && !real) header.writeUInt32LE(values[0]!, at + 8);
        else {
          header.writeUInt32LE(offset, at + 8);
          for (const value of values) offset = real ? header.writeDoubleLE(value, offset) : header.writeUInt32LE(value, offset);
        }
      };
      for (const [tag, value] of [[256, 3600], [257, 3600], [258, 32], [259, 8], [277, 1], [317, 3], [322, 1024], [323, 1024], [339, 3]] as const) {
        field(tag, [value]);
      }
      field(324, Array(16).fill(20000));
      field(325, Array(16).fill(blockBytes.length));
      field(33550, [1 / 3600, 1 / 3600, 0], true);
      field(33922, [0, 0, 0, west, south + 1, 0], true);
      field(34735, [1, 1, 0, 2, 1025, 0, 1, 2, 2048, 0, 1, 4326]);
      header.writeUInt16LE(fields, 8);
      return header;
    };
    const headers = new Map<string, Buffer>([
      ["N42_00_W080_00", makeHeader(-80, 42)],
      ["N42_00_W081_00", makeHeader(-81, 42)],
      ["N43_00_W080_00", makeHeader(-80, 43)],
      ["N43_00_W081_00", makeHeader(-81, 43)],
    ]);
    const touchedTiles = new Set<string>();
    const fetchImpl: typeof fetch = async (url, init) => {
      const m = String(url).match(/([NS]\d{2}_00_[EW]\d{3}_00)/);
      const key = m?.[1] ?? "";
      const hdr = headers.get(key);
      if (!hdr) return new Response(null, { status: 404 });
      touchedTiles.add(key);
      const range = new Headers(init?.headers).get("range")!;
      const body = range === "bytes=0-16383" ? hdr : blockBytes;
      return new Response(new Uint8Array(body), {
        status: 206,
        headers: { etag: `"${key}"`, "content-length": String(body.length), "content-range": `${range.replace("=", " ")}/500000` },
      });
    };
    return { fetchImpl, touchedTiles };
  };

  const { fetchImpl, touchedTiles } = makeMultiTileFetch();
  const source = copernicusGlo30();
  for (const [radiusM, expectedDim] of [[100, 9], [500, 35], [2_000, 61], [10_000, 61]] as const) {
    const { demGrid, demCoverage } = await fetchSiteDem(fetchImpl, tileOrigin, radiusM, source);
    expect(demCoverage).toMatchObject({
      dimension: expectedDim,
      requested: expectedDim ** 2,
      received: expectedDim ** 2,
      status: "complete",
    });
    expect(demGrid?.cols).toBe(expectedDim);
    expect(demGrid?.rows).toBe(expectedDim);
    expect(demGrid?.elevationsM[0]).toBe(125.5);
    expect(demGrid?.demSource?.spacingM).toBeCloseTo((2 * radiusM) / (expectedDim - 1), 6);
  }
  expect(touchedTiles.size).toBe(4);
});
