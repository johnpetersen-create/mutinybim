import type { FigureList } from "../items/figure-list";

/** Everyone here is from the Microsoft Rocketbox Avatar Library, Copyright (c) 2020 Microsoft, under the MIT license. */
const ROCKETBOX = { author: "Microsoft, Copyright (c) 2020", license: "MIT", url: "https://github.com/microsoft/Microsoft-Rocketbox" } as const;
const MOTIONS = { still: "Idle", walk: "Walk" } as const;

/**
 * The people MutinyBIM offers by name. Their files come with it, in this
 * package's `figures` folder, and one is read only when somebody is placed
 * (`withPeople` in ../node-fs) or walked as. `tools/characters` makes the files and this data.
 */
export const PEOPLE: FigureList = {
  format: "mutinybim-figures", version: 1,
  everyday: ["people.construction-woman", "people.construction-man", "people.vest-man"],
  figures: [
    {
      id: "people.casual-woman", name: "Woman in a T-shirt and jeans",
      digest: "sha384:8b4172c800180c9f703468bbec2af121d1e23699d36e4946f9deef034185e696221ded91e5c7add222b4cb84f37cd7d5", bytes: 3_353_977,
      source: { title: "Woman in a T-shirt and jeans", ...ROCKETBOX }, motions: MOTIONS, head: "Bip01_Head",
      hands: { hand: "#d39f88", finish: "skin" },
    },
    {
      id: "people.office-man", name: "Man in a blue shirt",
      digest: "sha384:5c0fbafc84aa323c32151d92ac3f32cf3010af26c7b3db2519fb894af4f2c393674c7d120a7629a0a0040ff5b8c3cc2c", bytes: 3_061_977,
      source: { title: "Man in a blue shirt", ...ROCKETBOX }, motions: MOTIONS, head: "Bip01_Head",
      hands: { hand: "#bd836e", sleeve: "#8391a7", finish: "skin" },
    },
    {
      id: "people.casual-man", name: "Man in a denim jacket",
      digest: "sha384:753143db127ce81c8de0fe017720ac1a26f4e247d2b44ae4756d351c2fe9eacbd5b92adef5d97a391add7cdec9c18b76", bytes: 3_081_420,
      source: { title: "Man in a denim jacket", ...ROCKETBOX }, motions: MOTIONS, head: "Bip01_Head",
      hands: { hand: "#8a5841", sleeve: "#2f323b", finish: "skin" },
    },
    {
      id: "people.construction-woman", name: "Woman in construction clothes",
      digest: "sha384:ddbae36c28e4a5317edcb0c704209307da53dec352cf03378a63cf13c7394a78b0727aeed967dade7a528307b53e9784", bytes: 2_625_993,
      source: { title: "Woman in construction clothes", ...ROCKETBOX }, motions: MOTIONS, head: "Bip01_Head",
      hands: { hand: "#48433e", sleeve: "#0d3d73", finish: "glove" },
    },
    {
      id: "people.construction-man", name: "Man in coveralls with a tool belt",
      digest: "sha384:6cdab1e683e4125017ee2532db774bac92959f86c8e2576f60a53c03c57b8c408b52758196eefdd867507b87b13b1ee3", bytes: 1_941_802,
      source: { title: "Man in coveralls with a tool belt", ...ROCKETBOX }, motions: MOTIONS, head: "Bip01_Head",
      hands: { hand: "#8b5841", sleeve: "#0f407b", finish: "skin" },
    },
    {
      id: "people.vest-man", name: "Man in an orange safety vest",
      digest: "sha384:974cdc1f28d1ba5a56113ddd6a00e491e72fba46933621a9673deae76e0a207c358159b77bd6f32515d88c62824e03be", bytes: 1_719_464,
      source: { title: "Man in an orange safety vest", ...ROCKETBOX }, motions: MOTIONS, head: "Bip01_Head",
      hands: { hand: "#c6917d", sleeve: "#1b538a", finish: "skin" },
    },
  ],
};
