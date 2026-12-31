import { ratedStreamFlow } from "../src/balance";

it("counts parallel ports on the requested boundary once and allows a complete opposite side", () => {
  const ports = [{ flowDirection: "in", flow: 7 }, { flowDirection: "in", flow: 4 }, { flowDirection: "out", flow: 11 }] as const;
  expect(ratedStreamFlow(ports, "in")).toBe(11);
  expect(ratedStreamFlow([...ports, { flowDirection: "in" }], "in")).toBe(11);
  expect(ratedStreamFlow([...ports, { flow: 1 }], "out")).toBeNull();
  expect(ratedStreamFlow([{ flow: 0 }, { flow: 0 }], "out")).toBe(0);
  for (const flow of [-1, Infinity, NaN]) expect(ratedStreamFlow([{ flow }], "out")).toBeNull();
});
