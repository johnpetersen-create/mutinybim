// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import * as THREE from "three";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { elementSolids } from "../src/native-geometry";
import { TemperatureCloud } from "../src/temperature-cloud";

installFirstPartyAddOns();

function fixture(operation: string, partitioning = "SINGLE_PANEL") {
  const m = twoLevels("opening-motion");
  m.ok({ type:"create_element", elementId:"w", kind:"wall", levelId:"L1", size:{thicknessMm:200,heightMm:3000},
    placement:{kind:"line",start:{x:5000,y:6000},end:{x:5000,y:12000}} });
  m.ok({ type:"create_element_type", typeId:"win", name:"Window", classId:"arch.window", forKinds:["opening"],
    values:{"architecture.window_operation":operation,"architecture.window_partitioning":partitioning} });
  m.ok({ type:"create_hosted",elementId:"glass",kind:"opening",openingType:"window",typeId:"win",mark:"W",hostId:"w",
    s:1500,side:1,size:{widthMm:1200,heightMm:1200},values:{"opening.sill_mm":900} });
  m.ok({ type:"create_hosted",elementId:"door",kind:"opening",openingType:"door",mark:"D",hostId:"w",
    s:3500,side:1,size:{widthMm:900,heightMm:2100},values:{"architecture.door_operation":"SINGLE_SWING_RIGHT"} });
  const solids = new Map(["glass","door"].map(id => [id,elementSolids(m.head.elements[id]!,undefined,m.head)]));
  const scene = new THREE.Scene();
  const finish = new THREE.MeshStandardMaterial();
  const hidden = new Set<string>();
  const context = {
    scene, edge:new THREE.LineBasicMaterial(), material:() => finish, solids:(id: string) => solids.get(id),
    hide(id: string) { hidden.add(id); return [() => { hidden.delete(id); }]; },
  };
  const cloud = new TemperatureCloud({
    originM:[5,6,0], widths:[[3],[6],[3]],
    frames:[2,6,14].map(endS => ({endS,temperaturesK:[300],terminals:["glass","door"].map(openingId => ({
      openingId,band:"low" as const,patch:"xMin" as const,fromM:[1,0] as const,toM:[2,1] as const,
      travel:endS === 6 ? 1 : 0,flowM3s:0,
    }))})),
  });
  function draw(second: number) {
    expect(cloud.seek(second)).toBe(true);
    const pivots: THREE.Object3D[] = [];
    cloud.openings.draw(context,() => {
      for (const group of scene.children) {
        const pivot = group.children.find(o => o instanceof THREE.Group);
        if (!pivot) throw Error("No moving leaf");
        pivots.push(pivot);
        expect(group.children.some(o => o instanceof THREE.Mesh)).toBe(true);
      }
    });
    expect(scene.children).toHaveLength(0);
    expect(hidden.size).toBe(0);
    return pivots;
  }
  return {cloud,draw,context,hidden,finish};
}

it("turns actual opposite-hand leaves about their offset host and reverses without drift", () => {
  const {draw,cloud,context,hidden,finish} = fixture("CASEMENT_LEFT");
  for (const [seconds,f] of [[2,0],[4,.5],[6,1],[12,.25],[14,0],[3,.25]] as const) {
    const [window,door] = draw(seconds);
    expect(window?.rotation.y).toBeCloseTo(f*Math.PI/2);
    expect(door?.rotation.y).toBeCloseTo(-f*Math.PI/2);
    expect(window?.position.x).toBeCloseTo(5);
    expect(window?.position.z).toBeCloseTo(-6.945);
  }
  const release = jest.spyOn(finish,"dispose");
  expect(() => cloud.openings.draw(context,() => { throw Error("draw"); })).toThrow("draw");
  expect(hidden.size).toBe(0);
  expect(context.scene.children).toHaveLength(0);
  cloud.dispose();
  expect(release).not.toHaveBeenCalled();
});

it("lifts only the selected hung pane and never swings fixed or incompatible glazing", () => {
  const {draw,cloud} = fixture("HUNG_BOTTOM","DOUBLE_PANEL_HORIZONTAL");
  const shut = draw(2)[0]!.position.y;
  expect(draw(6)[0]!.position.y).toBeGreaterThan(shut+.5);
  expect(draw(14)[0]!.position.y).toBeCloseTo(shut);
  cloud.dispose();
  for (const operation of ["FIXED","HUNG_TOP"]) {
    const f = fixture(operation);
    expect(f.draw(6)).toHaveLength(1);
    f.cloud.dispose();
  }
});
