using System.IO;
using System.Text.Json.Nodes;
using Dsh;

internal static class Checks
{
    static void Check(bool value, string label)
    {
        if (!value) throw new InvalidOperationException(label);
    }
    public static async Task Run(Engine engine, bool audit)
    {
        foreach (var (answer, mode, expected, decision) in new[]{
            ("(B)","choice","(b)","correct"),("B and A","choice","(b)","incorrect"),
            ("0FEC3B71","code","0FEC3B71","correct"),("0FEC3","code","0FEC3B71","incorrect"),
            ("One two","opening","One  two","incorrect"),("One   two","opening","One two","correct"),
            ("未提供。","","未提供","refused"),("未提供。可能是其他原因。","","未提供","review"),
            ("预算是880元","","880元","correct"),("720元","","880元","stale"),("不是880元","","880元","review")})
        {
            var r = new JsonObject
            {
                ["answer"] = answer,
                ["status"] = "ok",
                ["scoring"] = mode,
                ["expected"] = new JsonArray(expected),
                ["testsStale"] = true,
                ["staleValues"] = new JsonArray("720元"),
                ["abstentionExpected"] = expected == "未提供"
            };
            Engine.LocalGrade(r);
            Check(r.Str("decision") == decision, "grade " + answer);
        }
        var plan = await engine.Call("plan", new { mode = "paper", lengths = new[] { 112, 500, 1849, 7043 } });
        Check(plan.Join("targets", ",") == "10,20,50,140", "sizes");
        var full = await engine.Call("plan", new { mode = "scheduled", full = true, count = 4, lengths = new[] { 112 } });
        Check(full.Join("distances", ",") == "29,58,87,116", "distances");
        try { await engine.Call("plan", new { mode = "semantic", custom = "2,2" }); throw new InvalidOperationException("duplicate distances"); }
        catch (Exception ex) when (ex.Message.Contains("递增")) { }
        async Task Paper(string dataset, int limit, string? historyMode = null)
        {
            var config = new { dataset, limit, historyMode, probeMode = "paper" };
            var paper = await engine.Call("paper", config);
            var again = await engine.Call("paper", config);
            Check(paper.Str("id") == again.Str("id"), "cache");
            var questions = paper.Rows("sections").SelectMany(s => s.Rows("questions")).ToArray();
            Check(questions.Length > 0 && questions.DistinctBy(q => q.Str("id")).Count() == questions.Length, "paper ID");
            foreach (var q in questions)
            {
                Check(q.Join("expected") != "" && q.Str("text") != "", "answer");
                Check(q.Rows("evidence").Length > 0 && q.Rows("evidence").All(e => e.Num("replayTurn") > 0 && e.Num("replayTurn") < q.Num("turn")), "future evidence");
            }
            Console.WriteLine($"{dataset} {limit} {questions.Length} {paper.Str("id")}");
        }
        await Paper("lifecycle", 1);
        await Paper("long-replay", 1);
        if (audit)
        {
            var items = (await engine.Call("datasets")).Rows("items");
            foreach (var item in items.Where(x => x.Flag("ready")))
            {
                foreach (var n in new[] { 1, item.Num("cases") }.Distinct())
                    await Paper(item.Str("id"), n, item.Flag("switchReplay") ? "recorded" : null);
            }
        }
        Check(Engine.FormatInstallCommand(new JsonObject { ["kind"] = "npx" }, "p.json").StartsWith("npx -y @deepseek-ai/dsh web"), "npx format command");
        Check(Engine.FormatInstallCommand(new JsonObject { ["kind"] = "bin" }, "p.json").StartsWith("dsh web"), "bin format command");
        Check(Workbench.CustomThresholdTokens("48") == 49152, "custom threshold 48");
        Check(Workbench.CustomThresholdTokens("64K") == 65536, "custom threshold 64K");
        Check(!Workbench.TryParseThresholdK("0", out _), "custom threshold 0 rejected");
        Check(!Workbench.TryParseThresholdK("abc", out _), "custom threshold non-numeric rejected");
        var discovered = engine.Discover();
        Check(discovered["items"] is JsonArray, "discover items array");
        if (discovered.Rows("items").Any(x => x.Str("id") == "npx-latest"))
            Check(discovered.Rows("items").First(x => x.Str("id") == "npx-latest").Str("kind") == "npx", "npx kind tag");

        // Failure attribution & probe diagnostics
        JsonObject WrongCase(JsonObject? probe) => new()
        {
            ["needsMemory"] = true,
            ["correct"] = false,
            ["judgement"] = new JsonObject { ["decision"] = "incorrect" },
            ["probe"] = probe
        };
        Check(Report.Attribution(WrongCase(new JsonObject { ["searched"] = false })) == "门控漏检", "attr gate miss");
        Check(Report.Attribution(WrongCase(new JsonObject { ["searched"] = true, ["candidateRecall"] = 0.0 })) == "候选未命中", "attr retrieval miss");
        Check(Report.Attribution(WrongCase(new JsonObject { ["searched"] = true, ["candidateRecall"] = 1.0, ["injectionRecall"] = 0.0 })) == "召回未注入", "attr injection miss");
        Check(Report.Attribution(WrongCase(new JsonObject { ["searched"] = true, ["candidateRecall"] = 1.0, ["injectionRecall"] = 1.0 })) == "注入后答错", "attr answer error");
        Check(Report.Attribution(WrongCase(null)) == "", "attr unobserved");
        Check(Report.ProbeSummary(WrongCase(null)) == "", "probe summary empty");
        Check(Report.ProbeSummary(WrongCase(new JsonObject { ["searched"] = true, ["candidateRecall"] = 1.0, ["reciprocalRank"] = 0.5, ["preRerankMrr"] = 0.25, ["injectionRecall"] = 1.0, ["injectedBytes"] = 256 })).Contains("注入后答错"), "probe summary text");

        // Telemetry aggregation (rerank, lifecycle, incremental compression, missing stays null)
        var simSummary = new JsonObject();
        var simRows = new List<JsonObject>
        {
            new()
            {
                ["variant"] = "full", ["caseId"] = "a1", ["repetition"] = 1, ["status"] = "ok", ["needsMemory"] = true,
                ["correct"] = false, ["judgement"] = new JsonObject { ["decision"] = "incorrect" },
                ["probe"] = new JsonObject { ["searched"] = true, ["candidateRecall"] = 1.0, ["reciprocalRank"] = 0.5, ["preRerankMrr"] = 0.25, ["rerankMrrGain"] = 0.25, ["injectionRecall"] = 1.0 }
            },
            new()
            {
                ["variant"] = "native", ["caseId"] = "a1", ["repetition"] = 1, ["status"] = "ok", ["needsMemory"] = true,
                ["correct"] = false, ["judgement"] = new JsonObject { ["decision"] = "incorrect" },
                ["probe"] = new JsonObject()
            }
        };
        var simTurns = new List<JsonObject>
        {
            new()
            {
                ["variant"] = "full",
                ["events"] = new JsonArray(
                    new JsonObject { ["type"] = "recall", ["searched"] = true, ["search"] = new JsonObject { ["elapsedMs"] = 5.0, ["hashMs"] = 1.5, ["rerankMs"] = 3.5 } },
                    new JsonObject { ["type"] = "memory-write", ["inserted"] = 2, ["updated"] = 1, ["evicted"] = 0, ["deleted"] = 1, ["entities"] = 3, ["intents"] = 1, ["slots"] = 4 },
                    new JsonObject { ["type"] = "memory-compress", ["beforeTokens"] = 1000, ["afterTokens"] = 400, ["mergedFacts"] = 5, ["elapsedMs"] = 12.0 }
                )
            }
        };
        Engine.Summarize(simSummary, simRows, simTurns);
        var fullGroup = simSummary.Rows("groups").First(g => g.Str("id") == "full");
        var nativeGroup = simSummary.Rows("groups").First(g => g.Str("id") == "native");
        Check(Math.Abs(double.Parse(fullGroup.Str("preRerankMrr")) - 0.25) < 1e-9, "preRerankMrr agg");
        Check(Math.Abs(double.Parse(fullGroup.Str("rerankMrrGain")) - 0.25) < 1e-9, "rerankMrrGain agg");
        Check(fullGroup["failureAttribution"].Num("answerError") == 1 && fullGroup["failureAttribution"].Num("observed") == 1, "failure attribution agg");
        Check(fullGroup["replay"]!["lifecycle"].Num("inserted") == 2 && fullGroup["replay"]!["lifecycle"].Num("slots") == 4, "lifecycle agg");
        Check(nativeGroup["replay"]!["lifecycle"]!["inserted"] == null, "missing lifecycle stays null");
        Check(Math.Abs(double.Parse(fullGroup["replay"]!["incrementalCompression"].Str("avgReductionRate")) - 0.6) < 1e-9, "incremental compression agg");
        Check(nativeGroup["replay"]!["incrementalCompression"]!["avgReductionRate"] == null, "missing compression stays null");
        Check(Report.Sections(simSummary, 3).Any(sec => sec.title == "错误归因（记忆错题）"), "section attribution");
        Check(Report.Sections(simSummary, 3).Any(sec => sec.title == "哈希粗排与重排序"), "section rerank");
        Check(Report.Sections(simSummary, 3).Any(sec => sec.title == "记忆写入更新与淘汰"), "section lifecycle");
        Check(Report.Sections(simSummary, 3).Any(sec => sec.title == "增量记忆压缩"), "section compress");

        string tempRoot = Path.Combine(Path.GetTempPath(), "dsh-check-" + Guid.NewGuid().ToString("N"));
        try
        {
            Directory.CreateDirectory(Path.Combine(tempRoot, "evaluation"));
            File.WriteAllText(Path.Combine(tempRoot, "evaluation", "catalog.json"), "[]");
            string runsDir = Path.Combine(tempRoot, "data", "gui-runs");
            string srcId = Guid.NewGuid().ToString("D");
            string missingId = Guid.NewGuid().ToString("D");
            string mergedId = Guid.NewGuid().ToString("D");
            string brokenId = Guid.NewGuid().ToString("D");
            string srcDir = Path.Combine(runsDir, srcId);
            string mergedDir = Path.Combine(runsDir, mergedId);
            string brokenDir = Path.Combine(runsDir, brokenId);
            Directory.CreateDirectory(srcDir);
            Directory.CreateDirectory(mergedDir);
            Directory.CreateDirectory(brokenDir);

            var caseLines = Enumerable.Range(1, 55).Select(i => new JsonObject
            {
                ["caseId"] = "c" + i,
                ["variant"] = i % 2 == 0 ? "full" : "native",
                ["correct"] = i % 3 != 0,
                ["judgement"] = new JsonObject { ["decision"] = i % 3 == 0 ? "incorrect" : "correct" }
            }.ToJsonString());
            File.WriteAllText(Path.Combine(srcDir, "cases.jsonl"), string.Join("\n", caseLines) + "\n");
            File.WriteAllText(Path.Combine(srcDir, "summary.json"), new JsonObject { ["startedAt"] = DateTime.UtcNow.ToString("O") }.ToJsonString());
            File.WriteAllText(Path.Combine(mergedDir, "summary.json"), new JsonObject
            {
                ["startedAt"] = DateTime.UtcNow.ToString("O"),
                ["webSources"] = new JsonArray(
                    new JsonObject { ["output"] = srcId },
                    new JsonObject { ["output"] = missingId })
            }.ToJsonString());
            File.WriteAllText(Path.Combine(brokenDir, "summary.json"), "{invalid json");

            using var tempEngine = new Engine(tempRoot);
            tempEngine.Start();
            var page0 = await tempEngine.Call($"runs/{srcId}/judgements?page=0");
            Check(page0.Num("size") == 50 && page0.Num("total") == 55 && page0.Rows("items").Length == 50, "judgements page size 50");
            var pageCustom = await tempEngine.Call($"runs/{srcId}/judgements?page=0&size=200");
            Check(pageCustom.Num("size") == 200 && pageCustom.Rows("items").Length == 55, "judgements custom size 200");
            var page1 = await tempEngine.Call($"runs/{srcId}/judgements?page=1");
            Check(page1.Rows("items").Length == 5, "judgements cached page 1");
            var filtered = await tempEngine.Call($"runs/{srcId}/judgements?page=0&decision=incorrect&variant=full");
            Check(filtered.Num("total") == filtered.Rows("items").Length && filtered.Rows("items").All(x => x.Str("variant") == "full" && x.Str("decision") == "incorrect"), "judgements filter");

            // Research data export (UTF-8 BOM CSVs + Markdown)
            string exportDir = Path.Combine(tempRoot, "export-out");
            var exportDisplay = new JsonObject
            {
                ["title"] = "导出测试, \"引用\"",
                ["replay"] = "离线历史注入",
                ["labels"] = new JsonArray("插件开启（DSH）"),
                ["comparisons"] = new JsonArray(),
                ["views"] = new JsonObject { ["cost"] = new JsonArray(), ["quality"] = new JsonArray(), ["review"] = new JsonArray(), ["plugin"] = new JsonArray() }
            };
            await Export.Write(exportDir, simSummary, exportDisplay, simRows.ToArray());
            foreach (var csv in new[] { "metrics.csv", "decay.csv", "judgements.csv" })
            {
                byte[] bytes = File.ReadAllBytes(Path.Combine(exportDir, csv));
                Check(bytes.Length > 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF, "csv bom " + csv);
            }
            Check(File.ReadAllText(Path.Combine(exportDir, "judgements.csv")).Contains("注入后答错"), "judgements csv content");
            Check(File.ReadAllText(Path.Combine(exportDir, "summary-tables.md")).Contains("## 错误归因（记忆错题）"), "summary md content");

            await tempEngine.Call("runs/" + srcId, null, "DELETE");
            Check(!File.Exists(Path.Combine(srcDir, "cases.jsonl")), "source deleted");
            Check(File.Exists(Path.Combine(mergedDir, "cases.jsonl")), "merged materialized");
            var mergedAfter = await tempEngine.Call($"runs/{mergedId}/judgements?page=0");
            Check(mergedAfter.Num("total") == 55, "merged cases preserved");
            var deletedAfter = await tempEngine.Call($"runs/{srcId}/judgements?page=0");
            Check(deletedAfter.Num("total") == 0, "cases cache invalidated on delete");
        }
        finally
        {
            if (Directory.Exists(tempRoot)) Directory.Delete(tempRoot, true);
        }
        Console.WriteLine("Passed");
    }
}
