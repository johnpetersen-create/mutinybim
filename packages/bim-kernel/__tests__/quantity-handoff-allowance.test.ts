import { measure } from '@permitzip/bim-units';
import { carryTakeoff, freezeQuantityHandoff, handoffAreaBases, quantityHandoff } from '../src';
import { modelOf, openingRecord, threeOffices, wallRecord } from './q7-fixtures';

it('keeps a round-off-sized net excess after removing a door but rejects a material excess', () => {
  const walls = [
    wallRecord('W1', { x: 0, y: 0 }, { x: 1123, y: 0 }, { height: 3000 }),
    wallRecord('W2', { x: 0, y: 3000 }, { x: 1137, y: 3000 }, { height: 3000 }),
  ];
  const before = modelOf([...walls, openingRecord('D', 'W1', 'door', 900, 2100, 560)]);
  const after = modelOf(walls);
  expect(handoffAreaBases(quantityHandoff(before).modelQuantities)[0]?.openingsDeduction.value).toBeCloseTo(1.89);
  carryTakeoff(before.elements, after.elements, ['D']);
  const rows = quantityHandoff(after).modelQuantities;
  const [basis] = handoffAreaBases(rows);
  expect(basis?.gross.value).toBeCloseTo(6.78);
  expect(basis?.net.value).toBeCloseTo(6.78);
  expect(basis?.openingsDeduction.value).toBe(0);
  const withNet = (value: number) => rows.map((r) => r.measure === 'qto.area_net' ? { ...r, value } : r);
  expect(handoffAreaBases(withNet(6.780000000000001))[0]?.openingsDeduction.value).toBe(0);
  expect(handoffAreaBases(withNet(6.781))).toEqual([]);
});

it('reconciles an exact native gross/net pair, waste and full packages without changing measured quantities', () => {
  const model = threeOffices();
  const plain = quantityHandoff(model);
  const [basis] = handoffAreaBases(plain.modelQuantities);
  expect(basis?.gross.value).toBeCloseTo(750 * 0.3048 ** 2);
  expect(basis?.openingsDeduction.value).toBeCloseTo(63 * 0.3048 ** 2);
  const allowance = { modelKey: basis!.modelKey, expectedGross: basis!.gross, expectedNet: basis!.net,
    expectedContributors: basis!.contributors,
    waste: measure('ratio', 10, '%'), packageArea: measure('area', 5, 'm2') };
  const report = quantityHandoff(model, { allowance });
  expect(report.modelQuantities).toEqual(plain.modelQuantities);
  expect(report.pdfMeasurements).toEqual(plain.pdfMeasurements);
  expect(report.planning).toMatchObject({ status: 'planned', waste: measure('ratio', 0.1, '1'), packaging: { packageCount: 15, orderArea: measure('area', 75, 'm2') } });
  expect(JSON.parse(freezeQuantityHandoff(report))).toEqual(report);
  expect(plain.planning).toBeUndefined();
});

it('does not pair different contributors, report an unreviewed basis, or infer unstated packaging', () => {
  const model = threeOffices();
  const rows = quantityHandoff(model).modelQuantities;
  const [basis] = handoffAreaBases(rows);
  expect(handoffAreaBases(rows.map((row) => row.key === basis!.grossKey ? { ...row, contributors: row.contributors.slice(1) } : row))).toEqual([]);
  const allowance = { modelKey: basis!.modelKey, expectedGross: basis!.gross, expectedNet: basis!.net, expectedContributors: basis!.contributors, waste: measure('ratio', 0, '%') };
  expect(quantityHandoff(model, { allowance }).planning).toMatchObject({ status: 'planned', requiredArea: basis!.net });
  expect(quantityHandoff(model, { allowance }).planning).not.toHaveProperty('packaging');
  expect(quantityHandoff(model, { allowance: { ...allowance, expectedNet: measure('area', 4, 'm2') } }).planning).toMatchObject({ status: 'not_checked', reason: 'basis_changed' });
  expect(quantityHandoff(model, { allowance: { ...allowance, packageArea: measure('length', 5, 'm') } }).planning).toMatchObject({ status: 'not_checked', reason: 'invalid_assumption' });
});

it('freezes two waste assumptions against the same measured quantities without rewriting the earlier handoff', () => {
  const model = threeOffices();
  const plain = quantityHandoff(model);
  const [basis] = handoffAreaBases(plain.modelQuantities);
  const allowance = { modelKey: basis!.modelKey, expectedGross: basis!.gross, expectedNet: basis!.net,
    expectedContributors: basis!.contributors, waste: measure('ratio', 10, '%'), packageArea: measure('area', 5, 'm2') };
  const old = JSON.parse(freezeQuantityHandoff(quantityHandoff(model, { allowance })));
  const newer = JSON.parse(freezeQuantityHandoff(quantityHandoff(model, { allowance: { ...allowance, waste: measure('ratio', 30, '%') } })));
  expect(old.planning).toMatchObject({ basis: { contributors: basis!.contributors }, packaging: { orderArea: measure('area', 75, 'm2') } });
  expect(newer.planning).toMatchObject({ basis: { contributors: basis!.contributors }, packaging: { orderArea: measure('area', 85, 'm2') } });
  expect(old.modelQuantities).toEqual(newer.modelQuantities);
  expect(old.modelQuantities).toEqual(plain.modelQuantities);
  expect(quantityHandoff(model, { allowance: { ...allowance, waste: measure('ratio', -1, '%') } }).planning)
    .toMatchObject({ status: 'not_checked', reason: 'invalid_assumption' });
});

it('does not silently carry reviewed assumptions to a changed contribution with the same aggregate totals', () => {
  const model = threeOffices();
  const [basis] = handoffAreaBases(quantityHandoff(model).modelQuantities);
  const replacement = basis!.contributors.map((row, i) => i === 0 ? { ...row, elementId: 'old-wall' } : row);
  const shifted = basis!.contributors.map((row, i) => i === 0 ? { ...row, netM2: row.netM2 + 1 } : i === 1 ? { ...row, netM2: row.netM2 - 1 } : row);
  expect(shifted).not.toEqual(basis!.contributors);
  const input = { modelKey: basis!.modelKey, expectedGross: basis!.gross, expectedNet: basis!.net,
    waste: measure('ratio', 10, '%') };
  for (const expectedContributors of [replacement, shifted]) {
    expect(quantityHandoff(model, { allowance: { ...input, expectedContributors } }).planning)
      .toEqual({ status: 'not_checked', modelKey: basis!.modelKey, reason: 'basis_changed' });
  }
});
