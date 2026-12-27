// SPDX-License-Identifier: Apache-2.0
import { firstPartyStoredOwner } from "../src/packs/first-party/manifests";

it("identifies a missing catalog pack by reserved namespace while retaining bare record owners", () => {
  expect(firstPartyStoredOwner("catalog", "mechanical.custom_list")).toBe("mechanical");
  expect(firstPartyStoredOwner("catalog", "struct.custom_list")).toBe("struct");
  expect(firstPartyStoredOwner("catalog", "energy_code")).toBe("mechanical");
  for (const name of ["custom_list", "outside.custom_list", "struct.", "struct.x.y"]) {
    expect(firstPartyStoredOwner("catalog", name)).toBeNull();
  }
});
