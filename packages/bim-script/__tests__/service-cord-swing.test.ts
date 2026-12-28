/**
 * @jest-environment node
 *
 * #2396: fixed-length straight-line service cord through a planar hinge swing.
 *
 * Synthetic fixture (no project or field data):
 *   - hinge pivot H = (0, 0) m
 *   - moving leaf attachment P(θ) = (cos θ, sin θ) m (radius r = 1 m)
 *   - fixed anchor A = (0, −2) m (distance D = 2 m, direction φ = −90°)
 *   - swing θ = 0° → 180°
 *   - straight-line distance d(θ) = hypot(cos θ, sin θ + 2) = sqrt(5 + 4·sin θ)
 *
 * Hand calculations:
 *   - endpoints (0° and 180°): d = sqrt(5) ≈ 2.2360679775 m (passes a 2.5 m cord)
 *   - maximum (90°):            d = 1 + 2 = 3.0 m (exceeds 2.5 m by 0.5 m)
 *   - limiting angles (L = 2.5 m):
 *       5 + 4·sin θ = 6.25  →  sin θ = 1.25 / 4 = 0.3125
 *       first limiting angle: θ = asin(0.3125) ≈ 18.2099568643°, P ≈ (0.9499177596, 0.3125) m
 *       exit limiting angle:  θ = 180° − asin(0.3125) ≈ 161.7900431357°
 *       (strict exceedance d > 2.5 m occurs on the open interval between them)
 *
 * Seam status on main (e4fb03128):
 *   - By source inspection, `checks.move` / `@permitzip/bim-moves` only supports
 *     `kind: "slide" | "unsupported"`, so `kind: "unsupported"` fails closed as
 *     `not-proven` (`unsupported-path`).
 *   - `packages/bim-pack-openings/src/rules/swing.ts` (`doorSweeps`) is a clean-room
 *     add-on rule that only checks 90° quarter-disc plan overlap against furniture/casework;
 *     it is not exported from `bim-pack-openings` and has no angle sweep,
 *     attachment/anchor pair, or cord length.
 *
 * Note on fixture binding: the anchor position is read from `model.elements[anchorId]`.
 * The moving point P(θ) is independently declared planar hinge geometry (not derived
 * from the leaf part's box, pose, or mark); `attachmentId` only verifies a distinct
 * named part record exists.
 *
 * Scope boundary: straight-line planar distance bound only. No cable routing,
 * tension, bend radius, flexible-body simulation, electrical safety, or claim
 * of installed clearance.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, isPlaced, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import type { MoveAnswer } from "@permitzip/bim-moves";
import { qty, to, type Quantity } from "@permitzip/bim-units";
import { checks, defineScript, runScript, sliceModel, units } from "../src";

installFirstPartyAddOns();

const DIST_TOL_M = 1e-12;
const COS_TOL = 1e-12;
const ANGLE_TOL_RAD = 1e-12;
const LEAF_ID = "leaf-attachment";
const LEAF_NAME = "Leaf cord lug";
const ANCHOR_ID = "fixed-anchor";
const ANCHOR_NAME = "Cabinet bulkhead anchor";

interface Point2M {
  readonly xM: number;
  readonly yM: number;
}

interface PathWitness {
  readonly angleDeg: number;
  readonly attachmentName: string;
  readonly attachmentM: Point2M;
  readonly anchorName: string;
  readonly anchorM: Point2M;
  readonly requiredM: number;
  readonly excessM: number;
}

type SwingPathSpec =
  | {
    readonly kind: "hinge";
    readonly from: Quantity<"angle">;
    readonly to: Quantity<"angle">;
  }
  | {
    readonly kind: "unsupported";
    readonly reason: string;
  };

interface CordSwingInput {
  readonly model: ModelState;
  readonly hingeM: Point2M;
  readonly attachmentId: string;
  readonly attachmentName: string;
  readonly attachmentRadius: Quantity<"length">;
  readonly anchorId: string | null;
  readonly anchorName: string;
  readonly availableCord: Quantity<"length"> | null;
  readonly path: SwingPathSpec;
}

interface CordSwingReceipt {
  readonly state: "Clear" | "Exceeded" | "Not proven";
  readonly method: "analytic planar straight-line hinge-to-anchor bound; no routing or tension";
  readonly attachmentId: string;
  readonly attachmentName: string;
  readonly anchorId: string | null;
  readonly anchorName: string;
  readonly availableCordM: number | null;
  readonly startDistanceM: number | null;
  readonly endDistanceM: number | null;
  readonly firstViolation: PathWitness | null;
  readonly exitViolationDeg: number | null;
  readonly maximum: PathWitness | null;
  readonly reason: string;
}

const rec = (id: string, kind: string, data: Record<string, unknown>): BimElement =>
  ({ id, kind, version: 1, authoredRev: {}, ...data }) as unknown as BimElement;

function buildFixture(opts: { readonly includeAnchor?: boolean } = {}): ModelState {
  const { includeAnchor = true } = opts;
  const elements: BimElement[] = [
    rec("floor", "level", { name: "floor", elevationMm: 0 }),
    rec("leaf-type", "part_type", {
      definition: {
        familyName: "Test",
        typeName: "HingedLeaf",
        category: "generic",
        typeParams: [],
        typeValues: {},
        instanceParams: [],
        // 1 m leaf extending along +x from the hinge at (0, 0).
        geometry: [{ kind: "box", center: [500, 0, 100], size: [1000, 40, 200] }],
        symbol: [],
        connectors: [],
        tagFields: [],
        source: { kind: "builtin", libraryVersion: "1" },
      },
    }),
    rec(LEAF_ID, "part", {
      typeId: "leaf-type",
      levelId: "floor",
      position: { x: 0, y: 0 },
      offsetMm: 0,
      rotationDeg: 0,
      values: {},
      mark: LEAF_NAME,
    }),
  ];
  if (includeAnchor) {
    elements.push(
      rec("anchor-type", "part_type", {
        definition: {
          familyName: "Test",
          typeName: "CordAnchor",
          category: "generic",
          typeParams: [],
          typeValues: {},
          instanceParams: [],
          geometry: [{ kind: "box", center: [0, 0, 100], size: [80, 80, 200] }],
          symbol: [],
          connectors: [],
          tagFields: [],
          source: { kind: "builtin", libraryVersion: "1" },
        },
      }),
      rec(ANCHOR_ID, "part", {
        typeId: "anchor-type",
        levelId: "floor",
        // Fixed anchor at (0, -2) m = (0, -2000) mm.
        position: { x: 0, y: -2000 },
        offsetMm: 0,
        rotationDeg: 0,
        values: {},
        mark: ANCHOR_NAME,
      }),
    );
  }
  return {
    modelId: "service-cord-swing-2396",
    revision: 1 as ModelState["revision"],
    elements: Object.fromEntries(elements.map((e) => [e.id, e])),
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function pointOnLeaf(hingeM: Point2M, radiusM: number, thetaRad: number): Point2M {
  return {
    xM: hingeM.xM + radiusM * Math.cos(thetaRad),
    yM: hingeM.yM + radiusM * Math.sin(thetaRad),
  };
}

function distanceM(a: Point2M, b: Point2M): number {
  return Math.hypot(a.xM - b.xM, a.yM - b.yM);
}

function witnessAt(
  thetaRad: number,
  hingeM: Point2M,
  radiusM: number,
  anchorM: Point2M,
  attachmentName: string,
  anchorName: string,
  availableCordM: number,
): PathWitness {
  const attachmentM = pointOnLeaf(hingeM, radiusM, thetaRad);
  const requiredM = distanceM(attachmentM, anchorM);
  return {
    angleDeg: (thetaRad * 180) / Math.PI,
    attachmentName,
    attachmentM,
    anchorName,
    anchorM,
    requiredM,
    excessM: requiredM - availableCordM,
  };
}

function notProven(input: CordSwingInput, reason: string, availableCordM: number | null = null): CordSwingReceipt {
  return {
    state: "Not proven",
    method: "analytic planar straight-line hinge-to-anchor bound; no routing or tension",
    attachmentId: input.attachmentId,
    attachmentName: input.attachmentName,
    anchorId: input.anchorId,
    anchorName: input.anchorName,
    availableCordM,
    startDistanceM: null,
    endDistanceM: null,
    firstViolation: null,
    exitViolationDeg: null,
    maximum: null,
    reason,
  };
}

function readAnchorMeters(model: ModelState, anchorId: string | null): Point2M | null {
  if (!anchorId) return null;
  const el = model.elements[anchorId];
  if (el?.kind !== "part" || !isPlaced(el)) return null;
  if (!Number.isFinite(el.position.x) || !Number.isFinite(el.position.y)) return null;
  return { xM: to(qty("length", el.position.x, "mm"), "m"), yM: to(qty("length", el.position.y, "mm"), "m") };
}

function evaluateCordSwing(input: CordSwingInput): CordSwingReceipt {
  if (!input.attachmentName.trim() || !input.anchorName.trim()) {
    return notProven(input, "Attachment and anchor must both have explicit names.");
  }
  if (input.anchorId && input.attachmentId === input.anchorId) {
    return notProven(input, "Attachment and anchor must be distinct elements.");
  }
  const leaf = input.model.elements[input.attachmentId];
  if (leaf?.kind !== "part" || !isPlaced(leaf)) {
    return notProven(input, `Moving attachment "${input.attachmentId}" is missing or has not been placed.`);
  }
  const anchorM = readAnchorMeters(input.model, input.anchorId);
  if (!anchorM) {
    return notProven(input, `Fixed anchor "${input.anchorId ?? "<none>"}" is missing or has not been placed.`);
  }
  if (input.path.kind !== "hinge") {
    return notProven(input, `Unsupported motion path: ${input.path.reason}`);
  }
  if (!input.availableCord) {
    return notProven(input, "Declared available cord length is missing.");
  }
  const cordM = to(input.availableCord, "m");
  const radiusM = to(input.attachmentRadius, "m");
  const fromRad = to(input.path.from, "rad");
  const toRad = to(input.path.to, "rad");
  if (![cordM, radiusM, fromRad, toRad, input.hingeM.xM, input.hingeM.yM].every(Number.isFinite)) {
    return notProven(input, "Cord length, hinge radius, pivot, and sweep angles must all be finite.");
  }
  if (cordM <= 0) {
    return notProven(input, "Declared available cord length must be positive.", cordM);
  }
  if (radiusM <= 0) {
    return notProven(input, "Attachment radius from the hinge must be positive.", cordM);
  }

  const startDistanceM = distanceM(pointOnLeaf(input.hingeM, radiusM, fromRad), anchorM);
  const endDistanceM = distanceM(pointOnLeaf(input.hingeM, radiusM, toRad), anchorM);

  const dir = toRad >= fromRad ? 1 : -1;
  const lo = Math.min(fromRad, toRad);
  const hi = Math.max(fromRad, toRad);
  const ax = anchorM.xM - input.hingeM.xM;
  const ay = anchorM.yM - input.hingeM.yM;
  const anchorDistM = Math.hypot(ax, ay);
  const phi = Math.atan2(ay, ax);

  // Collect exact analytic candidates for maximum distance on [lo, hi].
  const maxCandidates: number[] = [fromRad, toRad];
  if (anchorDistM > 0) {
    const kMin = Math.floor((lo - phi) / Math.PI) - 1;
    const kMax = Math.ceil((hi - phi) / Math.PI) + 1;
    for (let k = kMin; k <= kMax; k += 1) {
      const candidate = phi + k * Math.PI;
      if (candidate >= lo && candidate <= hi) maxCandidates.push(candidate);
    }
  }
  let maxTheta = fromRad;
  let maxDistM = -Infinity;
  for (const theta of maxCandidates) {
    const d = distanceM(pointOnLeaf(input.hingeM, radiusM, theta), anchorM);
    if (d > maxDistM) {
      maxDistM = d;
      maxTheta = theta;
    }
  }
  const maximum = witnessAt(
    maxTheta,
    input.hingeM,
    radiusM,
    anchorM,
    input.attachmentName,
    input.anchorName,
    cordM,
  );

  if (maxDistM - cordM <= DIST_TOL_M) {
    return {
      state: "Clear",
      method: "analytic planar straight-line hinge-to-anchor bound; no routing or tension",
      attachmentId: input.attachmentId,
      attachmentName: input.attachmentName,
      anchorId: input.anchorId,
      anchorName: input.anchorName,
      availableCordM: cordM,
      startDistanceM,
      endDistanceM,
      firstViolation: null,
      exitViolationDeg: null,
      maximum,
      reason: `Required straight-line cord length never exceeds ${cordM.toFixed(3)} m across the sweep.`,
    };
  }

  // Solve d^2(θ) = r^2 + D^2 - 2·r·D·cos(θ - φ) = L^2 for boundary crossings.
  const travel = (theta: number) => dir * (theta - fromRad);
  const sweepLen = Math.abs(toRad - fromRad);
  const crossings: number[] = [];
  if (anchorDistM > 0) {
    const rawCos = (radiusM * radiusM + anchorDistM * anchorDistM - cordM * cordM) / (2 * radiusM * anchorDistM);
    const clampedCos = Math.abs(rawCos) <= 1 + COS_TOL ? Math.max(-1, Math.min(1, rawCos)) : rawCos;
    if (Math.abs(clampedCos) <= 1) {
      const delta = Math.acos(clampedCos);
      const kMin = Math.floor((lo - phi - delta) / (2 * Math.PI)) - 1;
      const kMax = Math.ceil((hi - phi + delta) / (2 * Math.PI)) + 1;
      for (let k = kMin; k <= kMax; k += 1) {
        for (const angle of [phi + delta + 2 * Math.PI * k, phi - delta + 2 * Math.PI * k]) {
          if (angle >= lo - ANGLE_TOL_RAD && angle <= hi + ANGLE_TOL_RAD) {
            crossings.push(Math.max(lo, Math.min(hi, angle)));
          }
        }
      }
      crossings.sort((a, b) => travel(a) - travel(b));
    }
  }

  // If already above the limit at θ0, the start of the sweep is the first violation.
  // Otherwise take the earliest boundary crossing where distance becomes strictly greater
  // than L along the sweep: either positive slope (dir·sin(θ - φ) > 0) or a minimum
  // tangency (cos(θ - φ) > 0) followed by remaining sweep travel.
  const firstTheta = startDistanceM - cordM > DIST_TOL_M
    ? fromRad
    : crossings.find((angle) => {
      const s = dir * Math.sin(angle - phi);
      if (s > ANGLE_TOL_RAD) return true;
      return Math.abs(s) <= ANGLE_TOL_RAD
        && Math.cos(angle - phi) > 0
        && travel(angle) < sweepLen - ANGLE_TOL_RAD;
    }) ?? maxTheta;

  const exitTheta = crossings.find((angle) => {
    return travel(angle) > travel(firstTheta) + ANGLE_TOL_RAD && dir * Math.sin(angle - phi) < -ANGLE_TOL_RAD;
  }) ?? null;

  const firstViolation = witnessAt(
    firstTheta,
    input.hingeM,
    radiusM,
    anchorM,
    input.attachmentName,
    input.anchorName,
    cordM,
  );
  const exitDeg = exitTheta === null ? null : (exitTheta * 180) / Math.PI;
  const endText = exitDeg === null ? "the end of the sweep" : `${exitDeg.toFixed(2)}°`;
  return {
    state: "Exceeded",
    method: "analytic planar straight-line hinge-to-anchor bound; no routing or tension",
    attachmentId: input.attachmentId,
    attachmentName: input.attachmentName,
    anchorId: input.anchorId,
    anchorName: input.anchorName,
    availableCordM: cordM,
    startDistanceM,
    endDistanceM,
    firstViolation,
    exitViolationDeg: exitDeg,
    maximum,
    reason: `Cord exceeds ${cordM.toFixed(3)} m from ${firstViolation.angleDeg.toFixed(2)}° to ${endText} (peak ${maximum.requiredM.toFixed(3)} m at ${maximum.angleDeg.toFixed(2)}°).`,
  };
}

function baseInput(overrides: Partial<CordSwingInput> = {}): CordSwingInput {
  return {
    model: buildFixture(),
    hingeM: { xM: 0, yM: 0 },
    attachmentId: LEAF_ID,
    attachmentName: LEAF_NAME,
    attachmentRadius: qty("length", 1, "m"),
    anchorId: ANCHOR_ID,
    anchorName: ANCHOR_NAME,
    availableCord: qty("length", 2.5, "m"),
    path: {
      kind: "hinge",
      from: qty("angle", 0, "deg"),
      to: qty("angle", 180, "deg"),
    },
    ...overrides,
  };
}

async function runNativeMoveCheck(kind: "slide" | "unsupported"): Promise<MoveAnswer> {
  const model = buildFixture();
  const script = defineScript({
    kind: "layout",
    parameters: {},
    reads: { all: true },
    async run(ctx) {
      ctx.report("answer", await checks.move(ctx, {
        partId: LEAF_ID,
        kind,
        localAxis: [1, 0, 0],
        from: units.mm(0),
        to: units.mm(0),
      }));
    },
  });
  const out = await runScript(script, {
    slice: sliceModel(model, { all: true }, [], [], {}, { moveLinkInventoryComplete: true }),
    scriptHash: `sha256:service-cord-swing-${kind}`,
    values: {},
  });
  return out.report?.[0]?.value as unknown as MoveAnswer;
}

describe("service cord swing bound (#2396)", () => {
  it("reports a 2.5 m cord violation through 0°→180° even though both endpoints fit", () => {
    const receipt = evaluateCordSwing(baseInput());
    const expectedFirstDeg = (Math.asin(0.3125) * 180) / Math.PI;
    const expectedExitDeg = 180 - expectedFirstDeg;

    expect(receipt.state).toBe("Exceeded");
    expect(receipt.attachmentName).toBe(LEAF_NAME);
    expect(receipt.anchorName).toBe(ANCHOR_NAME);
    expect(receipt.startDistanceM).toBeCloseTo(Math.sqrt(5), 10);
    expect(receipt.endDistanceM).toBeCloseTo(Math.sqrt(5), 10);
    // Both endpoints pass a 2.5 m cord — proving an endpoint-only check misses the fault.
    expect(receipt.startDistanceM).toBeLessThan(2.5);
    expect(receipt.endDistanceM).toBeLessThan(2.5);

    expect(receipt.firstViolation?.angleDeg).toBeCloseTo(expectedFirstDeg, 9);
    expect(receipt.firstViolation?.attachmentM.xM).toBeCloseTo(Math.sqrt(1 - 0.3125 * 0.3125), 9);
    expect(receipt.firstViolation?.attachmentM.yM).toBeCloseTo(0.3125, 9);
    expect(receipt.firstViolation?.requiredM).toBeCloseTo(2.5, 9);
    expect(receipt.firstViolation?.excessM).toBeCloseTo(0, 9);
    expect(receipt.exitViolationDeg).toBeCloseTo(expectedExitDeg, 9);

    expect(receipt.maximum?.angleDeg).toBeCloseTo(90, 9);
    expect(receipt.maximum?.attachmentM.xM).toBeCloseTo(0, 9);
    expect(receipt.maximum?.attachmentM.yM).toBeCloseTo(1, 9);
    expect(receipt.maximum?.anchorM).toEqual({ xM: 0, yM: -2 });
    expect(receipt.maximum?.requiredM).toBeCloseTo(3, 9);
    expect(receipt.maximum?.excessM).toBeCloseTo(0.5, 9);
  });

  it("matches an independent 0.01° brute-force sweep of hypot(cos θ, sin θ + 2)", () => {
    const receipt = evaluateCordSwing(baseInput());
    const stepDeg = 0.01;
    let firstExceededDeg: number | null = null;
    let lastClearBeforeDeg: number | null = null;
    let lastExceededDeg: number | null = null;
    let sampledMaxM = -Infinity;
    let sampledMaxDeg = 0;

    for (let i = 0; i <= 18000; i += 1) {
      const deg = i * stepDeg;
      const rad = (deg * Math.PI) / 180;
      const d = Math.hypot(Math.cos(rad), Math.sin(rad) + 2);
      if (d > sampledMaxM) {
        sampledMaxM = d;
        sampledMaxDeg = deg;
      }
      if (d > 2.5) {
        if (firstExceededDeg === null) firstExceededDeg = deg;
        lastExceededDeg = deg;
      } else if (firstExceededDeg === null) {
        lastClearBeforeDeg = deg;
      }
    }

    expect(receipt.firstViolation).not.toBeNull();
    expect(receipt.exitViolationDeg).not.toBeNull();
    expect(receipt.maximum).not.toBeNull();

    // Analytic crossing is bracketed strictly between the last clear and first violated sample.
    expect(lastClearBeforeDeg).not.toBeNull();
    expect(firstExceededDeg).not.toBeNull();
    expect(receipt.firstViolation!.angleDeg).toBeGreaterThanOrEqual(lastClearBeforeDeg!);
    expect(receipt.firstViolation!.angleDeg).toBeLessThanOrEqual(firstExceededDeg!);
    expect(firstExceededDeg! - lastClearBeforeDeg!).toBeCloseTo(stepDeg, 10);

    // Analytic exit limiting angle is bracketed between the last exceeded sample and the next step.
    expect(lastExceededDeg).not.toBeNull();
    expect(receipt.exitViolationDeg!).toBeGreaterThanOrEqual(lastExceededDeg!);
    expect(receipt.exitViolationDeg!).toBeLessThanOrEqual(lastExceededDeg! + stepDeg);

    // Sampled maximum agrees with the closed-form peak (3.0 m at 90°).
    expect(sampledMaxDeg).toBeCloseTo(receipt.maximum!.angleDeg, 2);
    expect(sampledMaxM).toBeCloseTo(receipt.maximum!.requiredM, 9);
  });

  it("clears when the declared cord reaches or exceeds the 3.0 m peak (positive control)", () => {
    const exactBoundary = evaluateCordSwing(baseInput({ availableCord: qty("length", 3, "m") }));
    expect(exactBoundary.state).toBe("Clear");
    expect(exactBoundary.firstViolation).toBeNull();
    expect(exactBoundary.exitViolationDeg).toBeNull();
    expect(exactBoundary.maximum?.requiredM).toBeCloseTo(3, 9);
    expect(exactBoundary.maximum?.angleDeg).toBeCloseTo(90, 9);
    expect(exactBoundary.maximum?.excessM).toBeCloseTo(0, 9);

    const withMargin = evaluateCordSwing(baseInput({ availableCord: qty("length", 3.1, "m") }));
    expect(withMargin.state).toBe("Clear");
    expect(withMargin.firstViolation).toBeNull();
    expect(withMargin.maximum?.excessM).toBeCloseTo(-0.1, 9);
  });

  it("reports the tangential start angle when the cord is taut at the minimum and exceeded immediately after", () => {
    const receipt = evaluateCordSwing(baseInput({
      availableCord: qty("length", 1, "m"),
      path: {
        kind: "hinge",
        from: qty("angle", -90, "deg"),
        to: qty("angle", 90, "deg"),
      },
    }));

    expect(receipt.state).toBe("Exceeded");
    expect(receipt.startDistanceM).toBeCloseTo(1, 10);
    expect(receipt.firstViolation?.angleDeg).toBeCloseTo(-90, 9);
    expect(receipt.firstViolation?.requiredM).toBeCloseTo(1, 9);
    expect(receipt.firstViolation?.excessM).toBeCloseTo(0, 9);
    expect(receipt.exitViolationDeg).toBeNull();
    expect(receipt.maximum?.angleDeg).toBeCloseTo(90, 9);
    expect(receipt.maximum?.requiredM).toBeCloseTo(3, 9);
    expect(receipt.maximum?.excessM).toBeCloseTo(2, 9);
  });

  it.each([ANCHOR_ID, LEAF_ID])("withholds the bound when %s is planned and its location is a placeholder", (id) => {
    const model = buildFixture();
    const part = model.elements[id];
    if (part?.kind !== "part") throw new Error("Missing fixture part");
    const planned = { ...part, planned: {}, position: { x: 0, y: 0 }, offsetMm: 0 };
    const input = baseInput({ model: { ...model, elements: { ...model.elements, [id]: planned } } });
    expect(evaluateCordSwing(input)).toMatchObject({ state: "Not proven", maximum: null, firstViolation: null });
  });

  it("fails closed as Not proven for missing or non-distinct elements, unsupported path, or invalid cord", () => {
    const cases: readonly CordSwingInput[] = [
      baseInput({ model: buildFixture({ includeAnchor: false }) }),
      baseInput({ anchorId: null }),
      baseInput({ anchorId: LEAF_ID }),
      baseInput({ attachmentId: "missing-leaf" }),
      baseInput({ anchorName: "" }),
      baseInput({ path: { kind: "unsupported", reason: "hinge swing not supported by checks.move" } }),
      baseInput({ availableCord: null }),
      baseInput({ availableCord: qty("length", 0, "m") }),
      baseInput({ availableCord: qty("length", -2.5, "m") }),
    ];

    for (const input of cases) {
      const receipt = evaluateCordSwing(input);
      expect(receipt.state).toBe("Not proven");
      expect(receipt.firstViolation).toBeNull();
      expect(receipt.maximum).toBeNull();
      expect(receipt.reason.length).toBeGreaterThan(0);
    }
  });

  it("verifies checks.move refuses kind: \"unsupported\" as not-proven (zero-travel slide stays clear)", async () => {
    const unsupported = await runNativeMoveCheck("unsupported");
    expect(unsupported.state).toBe("not-proven");
    expect(unsupported.contacts).toEqual([]);
    expect(unsupported.unresolved).toEqual([LEAF_ID]);
    expect(unsupported.unresolvedEvidence).toEqual([
      {
        obstacleId: LEAF_ID,
        reason: "unsupported-path",
        earliestPossibleMm: 0,
        possibleSpanMm: null,
      },
    ]);
    expect(unsupported.firstContactMm).toBeNull();
    expect(unsupported.clearBeforeMm).toBe(0);
    expect(unsupported.prefix.includesLimit).toBe(false);

    // Zero-travel slide succeeds only because it is a translation; it does not check a swing or cord.
    const zeroSlide = await runNativeMoveCheck("slide");
    expect(zeroSlide.state).toBe("clear");
    expect(zeroSlide.unresolved).toEqual([]);
  });
});
