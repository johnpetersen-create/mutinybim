// SPDX-License-Identifier: Apache-2.0
// S100-16 equations as github.com/runtosolve/AISIS100.cs (MIT) writes them, for the
// cases in cfs-outside-programs.test.ts. Written for commit
// dd6d888e549d5cfcba2ac76badf36f70731479f0. Nothing from that project is copied here.
//
// To run: make a console project (dotnet new console) with a project reference to
// AISIS100/AISIS100.csproj in a clone of it, use this file as Program.cs, then
// dotnet run -- results.json > s100.json
using System.Text.Json;
using AISIS100;
using G = AISIS100.ChapterGShearWebCripplingTorsion;

const double E = 29500, GG = 11300;
var steel = new Dictionary<string, object>();
using var file = JsonDocument.Parse(File.ReadAllText(args[0]));
foreach (var row in file.RootElement.GetProperty("sections").EnumerateObject())
{
    var d = row.Value.GetProperty("dimensions");
    double N(string k) => d.GetProperty(k).GetDouble();
    double fy = row.Value.GetProperty("fyKsi").GetDouble(), t = N("thicknessIn"), R = N("radiusIn"), h = N("webIn") - 2 * (R + t);
    var g = row.Value.GetProperty("gross");
    var q = row.Value.GetProperty("squareCorners");
    double P(string k) => g.GetProperty(k).GetDouble();
    double A = P("area"), xo = q.GetProperty("xo").GetDouble(), cw = q.GetProperty("cw").GetDouble();
    xo = q.GetProperty("xoFromWeb").GetDouble() - P("centroid");
    double ro = Math.Sqrt((P("ix") + P("iy")) / A + xo * xo);
    var global = new Dictionary<string, object>();
    foreach (double L in new double[] { 60, 96, 144, 192 })
    {
        double pcre = Appendix2Buckling.Section2_3_1_1_2(E, GG, P("ix"), P("iy"), P("j"), cw, xo, ro, 1, L, 1, L, 1, L);
        double pey = Appendix2Buckling.Eq2_3_1__2(E, P("iy"), 1, L), pt = Appendix2Buckling.Eq2_3_1__3(ro, GG, P("j"), E, cw, 1, L);
        double fcre = pcre / A, fb = Appendix2Buckling.Eq2_3_1_2_1__1(1, ro, pey, pt) / (P("ix") / (N("webIn") / 2));
        global[L.ToString()] = new { columnFcre = fcre, columnFn = ChapterECompression.GlobalBucklingStressFn(fy, fcre), beamFcre = fb, beamFn = ChapterFFlexure.GlobalBucklingStressFn(fy, fb) };
    }
    var crippling = new Dictionary<string, object>();
    void Web(string name, double bearing, Func<string, double> f)
    {
        try { crippling[$"{name}@{bearing}"] = new { asd = f("ASD"), lrfd = f("LRFD") }; }
        catch (Exception e) { crippling[$"{name}@{bearing}"] = new { refused = e.Message }; }
    }
    var on = G.SupportAndFlangeConditions.FastenedToSupport;
    foreach (double b in new[] { 1.5, 3.5 })
    {
        foreach (var (name, at) in new[] {
            ("end-one-flange", G.LoadCases.OneFlangeLoadingOrReactionEnd), ("interior-one-flange", G.LoadCases.OneFlangeLoadingOrReactionInterior),
            ("end-two-flange", G.LoadCases.TwoFlangeLoadingOrReactionEnd), ("interior-two-flange", G.LoadCases.TwoFlangeLoadingOrReactionInterior) })
        {
            Web(name, b, m => G.AvailableCSectionWebCripplingStrengthPn(t, fy, 90, R, b, h, on, at, m));
            if (name.EndsWith("one-flange")) Web("built-up " + name, b, m => G.AvailableBuiltUpSectionWebCripplingStrengthPn(t, fy, R, b, h, on, at, m));
            // Table G5-1 gives loads on both flanges only for flanges that aren't fastened to the support.
            else Web("built-up " + name, b, m => G.AvailableBuiltUpSectionWebCripplingStrengthPn(t, fy, R, b, h, G.SupportAndFlangeConditions.UnfastenedStiffenedOrPartiallyStiffenedFlanges, at, m));
        }
        Web("loose end-one-flange", b, m => G.AvailableCSectionWebCripplingStrengthPn(t, fy, 90, R, b, h, G.SupportAndFlangeConditions.UnfastenedStiffenedOrPartiallyStiffenedFlanges, G.LoadCases.OneFlangeLoadingOrReactionEnd, m));
    }
    steel[row.Name] = new { global, crippling };
}
var screws = new List<object>();
foreach (var (t1, f1, t2, f2) in new[] { (0.0346, 45.0, 0.0346, 45.0), (0.0346, 45.0, 0.0566, 65.0), (0.0566, 65.0, 0.0346, 45.0), (0.0346, 45.0, 0.0713, 65.0), (0.0283, 45.0, 0.1017, 65.0), (0.1017, 65.0, 0.0283, 45.0) })
    foreach (double dia in new[] { 0.164, 0.19, 0.25 })
        screws.Add(new { t1, f1, t2, f2, dia, shear = ChapterJConnections.SingleShearScrewConnectionStrengthTiltingBearing(t1, t2, f1, f2, dia) });
Console.WriteLine(JsonSerializer.Serialize(new { commit = "dd6d888e549d5cfcba2ac76badf36f70731479f0", steel, screws }));
