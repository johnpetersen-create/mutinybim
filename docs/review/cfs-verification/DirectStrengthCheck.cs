// SPDX-License-Identifier: Apache-2.0
// The Direct Strength Method's curves as github.com/runtosolve/AISIS100.cs (MIT) writes
// them, for the cases in cfs-direct-strength.test.ts. Written for commit
// dd6d888e549d5cfcba2ac76badf36f70731479f0. Nothing from that project is copied here.
//
// To run: as AisiS100Check.cs says, then dotnet run > direct-strength-s100.json
using System.Text.Json;
using E3 = AISIS100.ChapterECompression;
using F3 = AISIS100.ChapterFFlexure;

var rows = new List<object>();
// Ratios of the elastic buckling load to the one it is compared with, on both sides of every limit in E3.2, E4, F3.2 and F4.
foreach (double x in new[] { 0.05, 0.12, 0.27, 0.5, 0.67, 0.85, 1.0, 1.3, 1.65, 1.66, 1.67, 2.2, 2.21, 3.17, 3.18, 3.2, 5.0 })
    foreach (double whole in new[] { 0.3, 0.7, 1.0 })
    {
        const double y = 50;
        rows.Add(new
        {
            critical = x * y, whole = whole * y, yield = y,
            pnl = E3.LocalBucklingStrengthPnl(whole * y, x * y), pnd = E3.DistortionalBucklingStrengthPnd(y, x * y),
            mnl = F3.LocalBucklingStrengthMnl(whole * y, y, x * y), mnd = F3.DistortionalBucklingStrengthMnd(y, x * y),
        });
    }
Console.WriteLine(JsonSerializer.Serialize(new { commit = "dd6d888e549d5cfcba2ac76badf36f70731479f0", rows }, new JsonSerializerOptions { WriteIndented = false }).Replace("},{", "},\n  {"));
