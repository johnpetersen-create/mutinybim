/** @jest-environment node */
import { SERVICE_POINT, SYSTEM_NAME_WORDS_POINT, systemNameWordsProblems, type ServiceRow, type SystemNameWordsDef } from "../src";
import { systemWords } from "../src/import/system-words";
import { PACK_CONTRACT_VERSION, PackSet, contribute, definePack, withPackSet } from "../src/packs";

const service = (id: string, label: string): ServiceRow => ({
  id, label, discipline: "mechanical", medium: "liquid", regime: "pressure", connector: "pipe", quantities: [], asSystem: true, asLoad: false,
  ifc: { system: "IfcDistributionSystem", predefinedType: "NOTDEFINED" }, flowUnit: "",
});
const addOn = (id: string, words: readonly SystemNameWordsDef[] | null, services: readonly ServiceRow[] = []) => definePack(
  { id, name: `Words (test ${id})`, version: "0.1.0", kernel: `^${PACK_CONTRACT_VERSION}`, description: "Made up, to test the words in a system's name." },
  [...(services.length > 0 ? [contribute(SERVICE_POINT, services)] : []), ...(words ? [contribute(SYSTEM_NAME_WORDS_POINT, words)] : [])],
);
const BRINE = addOn("zz", null, [service("zz.brine", "Brine")]);
const HOSE = addOn("yy", [{ id: "yy.words", words: ["hose", "loop"] }]), LOOP = addOn("xx", [{ id: "xx.words", words: ["loop", "coil"] }]);
const NAMES = ["Brinehose", "Brineloop 2", "BRINECOIL", "Brines", "Brinelike", "Hose", "Loophose"];
const read = (...packs: Parameters<typeof PackSet.create>[0]) => withPackSet(PackSet.create(packs), () => NAMES.map(systemWords));

describe("words files write in one with a system's name (`kernel.system_name_words`)", () => {
  it("split a word made up wholly of them and of service labels, and no other", () => {
    expect(read(BRINE, HOSE, LOOP)).toEqual([["brine", "hose"], ["brine", "loop"], ["brine", "coil"], ["brine"], ["brinelike"], ["hose"], ["loop", "hose"]]);
  });

  it("change nothing when an add-on contributes none", () => {
    const without = read(BRINE);
    expect(without).toEqual([["brinehose"], ["brineloop"], ["brinecoil"], ["brine"], ["brinelike"], ["hose"], ["loophose"]]);
    expect(read(BRINE, addOn("ww", []))).toEqual(without);
    expect(read(BRINE, addOn("ww", null))).toEqual(without);
  });

  it("read alike in any order of the add-ons, two of which give the same word", () => {
    const all = read(BRINE, HOSE, LOOP);
    for (const packs of [[LOOP, HOSE, BRINE], [HOSE, BRINE, LOOP], [LOOP, BRINE, HOSE]]) expect(read(...packs)).toEqual(all);
  });

  it("are single words in small letters", () => {
    expect(systemNameWordsProblems([{ id: "ok", words: ["hose"] }])).toEqual([]);
    for (const words of [[], [""], ["a"], ["two words"], ["Hose"], ["hose2"]]) expect(systemNameWordsProblems([{ id: "bad", words }])).toHaveLength(1);
  });
});
