// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { annualProfiles } from "../src/annual-profiles";

it("reduces a full EnergyPlus weather year, excluding sizing days, and refuses a damaged series", async () => {
  const dir = mkdtempSync(join(tmpdir(), "annual-profile-test-"));
  const file = join(dir, "eplusout.sql");
  const db = new DatabaseSync(file);
  try {
    db.exec(`
      CREATE TABLE EnvironmentPeriods (EnvironmentPeriodIndex INTEGER PRIMARY KEY, EnvironmentType INTEGER);
      CREATE TABLE Time (TimeIndex INTEGER PRIMARY KEY, Year, Month, Day, Hour, Minute, Interval, IntervalType, WarmupFlag, EnvironmentPeriodIndex);
      CREATE TABLE ReportDataDictionary (ReportDataDictionaryIndex INTEGER PRIMARY KEY, KeyValue, Name, ReportingFrequency, Units);
      CREATE TABLE ReportData (ReportDataIndex INTEGER PRIMARY KEY, TimeIndex, ReportDataDictionaryIndex, Value);
      INSERT INTO EnvironmentPeriods VALUES (1,1),(2,3);
      INSERT INTO ReportDataDictionary VALUES
        (1,'room','Heat','Hourly','J'), (2,'room','Humidity','Zone Timestep','%'),
        (3,'room','Ratio','Zone Timestep',''), (4,'node','Flow','Zone Timestep','kg/s'),
        (5,'node','Ratio','Zone Timestep','kgWater/kgDryAir'), (6,NULL,'Electricity:Facility','Zone Timestep','J');
      INSERT INTO Time VALUES (0,2023,1,1,1,0,60,1,0,1);
      INSERT INTO ReportData VALUES (0,0,1,999999999);
      BEGIN;
      WITH RECURSIVE hours(h) AS (SELECT 0 UNION ALL SELECT h+1 FROM hours WHERE h<8759)
        INSERT INTO Time SELECT h+1,2023,CAST(strftime('%m','2023-01-01','+'||h||' hour') AS INTEGER),
        CAST(strftime('%d','2023-01-01','+'||h||' hour') AS INTEGER),h%24+1,0,60,1,0,2 FROM hours;
      INSERT INTO ReportData SELECT NULL,TimeIndex,1,3600000 FROM Time WHERE TimeIndex>0;
      INSERT INTO Time SELECT 8761+4*(TimeIndex-1)+q,Year,Month,Day,Hour-1+q/4,q*15%60,15,-1,0,2
        FROM Time CROSS JOIN (SELECT 1 q UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4) WHERE TimeIndex>0;
      INSERT INTO ReportData SELECT NULL,TimeIndex,2,60+TimeIndex%2 FROM Time WHERE IntervalType=-1;
      INSERT INTO ReportData SELECT NULL,TimeIndex,3,0.009 FROM Time WHERE IntervalType=-1;
      INSERT INTO ReportData SELECT NULL,TimeIndex,4,1 FROM Time WHERE IntervalType=-1;
      INSERT INTO ReportData SELECT NULL,TimeIndex,5,0.010 FROM Time WHERE IntervalType=-1;
      INSERT INTO ReportData SELECT NULL,TimeIndex,6,900000 FROM Time WHERE IntervalType=-1;
      COMMIT;`);
    const load = { op: "energy", inputs: [["ROOM", "Heat"]] };
    const meter = { inputs: [["", "Electricity:Facility"]], dates: Array.from({ length: 13 }, (_, i) =>
      new Date(Date.UTC(2023, i, 1)).toISOString().slice(0, 10)) };
    const values = await annualProfiles(file, [
      load, { ...load, op: "duration" }, { op: "hoursAbove", limit: 60, inputs: [["room", "Humidity"]] },
      { op: "netDrying", inputs: [["room", "Ratio"], ["node", "Flow"], ["node", "Ratio"]] },
      { ...meter, op: "billEnergy" }, { ...meter, op: "billDemand" },
    ]);
    expect(values[0]?.slice(0, 2)).toEqual([744, 672]);
    expect(values[1]).toEqual(Array(41).fill(1));
    expect(values[2]?.[0]).toBe(372);
    expect(values[3]?.[0]).toBeCloseTo(-2678.4);
    expect(values[4]?.[0]).toBe(744);
    expect(values[5]?.[0]).toBe(1);
    db.exec("DELETE FROM ReportData WHERE TimeIndex=30");
    expect(await annualProfiles(file, [load])).toEqual([null]);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
