namespace Dsh;

internal sealed partial class Engine
{
    static readonly string[] ComparisonFields = ["experiment","experimentId","dataset","datasetSha256","historyMode","limit","repeat","compaction","compactionThreshold","extraTurns",
        "probeMode","probePlan","distances","pointCount","judgeModel","judgeModels","scoringVersion","models","harnessVersion","paperId"];
    internal static bool SameExperiment(JsonObject a, JsonObject b) =>
        ComparisonFields.All(k => JsonNode.DeepEquals(a[k], b[k])) && a["paper"].Str("id") == b["paper"].Str("id");
    static bool Eligible(JsonObject s) => s.Str("mode") == "web" && s["webSources"] == null && s.Rows("groups").Length == 1
        && s["models"] is JsonArray { Count: 1 } && s.Str("datasetSha256") != "" && s.Rows("groups")[0].Num("judgedQuestions") > 0
        && s.Rows("groups")[0].Num("runs") == s.Rows("groups")[0].Num("valid");
    static bool Completed(string dir) => !File.Exists(Path.Combine(dir,"state.json")) || Read(Path.Combine(dir,"state.json")).Str("status") == "completed";
    JsonObject Combine(string id, bool automatic)
    {
        var original = Read(Path.Combine(Folder(id), "summary.json"));
        if (!Eligible(original) || !Completed(Folder(id))) throw new Exception("合并需要单模型、已判题且没有无效题的完整记录。");
        var previous = new List<(string id, string[] sources)>();
        var sources = new Dictionary<string, (string dir, JsonObject s)>();
        var selected = original.Rows("groups")[0].Str("id");
        sources[selected] = (Folder(id), original);
        foreach (var dir in History())
        {
            if (!File.Exists(Path.Combine(dir, "summary.json"))) continue;
            JsonObject s;
            try { s = Read(Path.Combine(dir, "summary.json")); if (!Completed(dir)) continue; } catch (JsonException) { continue; }
            if (!SameExperiment(s, original)) continue;
            if (s["webSources"] != null) previous.Add((Path.GetFileName(dir), s.Rows("webSources").Select(x => x.Str("output")).ToArray()));
            if (!Eligible(s)) continue;
            var group = s.Rows("groups")[0].Str("id");
            if (group == selected || group is not ("native" or "float" or "full")) continue;
            if (!sources.TryGetValue(group, out var old) || string.CompareOrdinal(old.s.Str("startedAt"), s.Str("startedAt")) < 0) sources[group] = (dir, s);
        }
        if (automatic && (sources.Count != 3 || string.IsNullOrWhiteSpace(original.Str("experiment")))) return new();
        var ids = sources.Values.Select(x => Path.GetFileName(x.dir)).ToHashSet();
        foreach (var report in previous)
            if (ids.SetEquals(report.sources)) return Obj(new { id = report.id });
        if (sources.Count < 2) throw new Exception("没有可配对的其他组。请核对批次、数据、试卷、模型、裁判、压缩策略和版本。");
        var rows = new List<JsonObject>(); var turns = new List<JsonObject>(); var files = new List<string>();
        string? signature = null;
        foreach (var key in new[] { "native", "float", "full" }.Where(sources.ContainsKey))
        {
            var (dir, s) = sources[key]; var batch = Lines(dir, "cases");
            if (batch.Length == 0 || batch.Length != s.Rows("groups")[0].Num("runs") || batch.Any(x => x.Str("variant") != key)) throw new Exception("源记录不完整。");
            VerifyPaper(dir, s, batch);
            string fingerprint = Sha(Json(batch.OrderBy(RowKey).Select(x => new { key = RowKey(x), question = x["question"], expected = x["expected"], evidence = x.Rows("evidence").Select(e => e.Num("turn")) })));
            if ((signature ??= fingerprint) != fingerprint) throw new Exception("不同组的试题或证据位置不一致。");
            files.Add(dir); rows.AddRange(batch); turns.AddRange(Lines(dir, "turns"));
        }
        string result = Guid.NewGuid().ToString(), output = Path.Combine(Runs, result);

        if (!rows.Where(Judged).GroupBy(RowKey).Any(g => g.Count() > 1)) throw new Exception("没有共同已判题，不能合并。");
        Directory.CreateDirectory(output);
        original["webSources"] = JsonSerializer.SerializeToNode(files.Select(d => new { output = Path.GetFileName(d), variant = sources.First(p => p.Value.dir == d).Key }));
        original["startedAt"] = DateTime.UtcNow.ToString("O"); original.Remove("webGroup");
        if (original["paper"] != null) File.Copy(Path.Combine(Folder(id), "paper.json"), Path.Combine(output, "paper.json"));
        foreach (var name in new[] { "turns.jsonl", "calls.jsonl" }) foreach (var dir in files)
            if (File.Exists(Path.Combine(dir, name))) File.AppendAllLines(Path.Combine(output, name), File.ReadLines(Path.Combine(dir, name)));
        Finish(output, original, rows, turns);
        return Obj(new { id = result });
    }
    JsonObject Display(JsonObject s)
    {
        var groups = s.Rows("groups"); var pairs = s.Rows("pairs");
        string[] labels = groups.Select(g => Label(g.Str("id"))).ToArray();
        var comparisons = pairs.Select(p => Label(p.Str("candidate")) + " − " + Label(p.Str("baseline"))).ToArray();
        JsonNode? Get(JsonObject x, string key) => key == "" ? null : key == "wrong" ? JsonValue.Create(x.Num("judgedQuestions") - x.Num("correctQuestions")) :
            key.Split('.').Aggregate((JsonNode?)x, (v, k) => v?[k]);
        object Metric(string title, string key, string n = "", string delta = "", string dn = "", string unit = "ratio", string sample = " 题") =>
            new { title, unit, sample, values = groups.Select(g => new[] { Get(g, key), Get(g, n) }), changes = pairs.Select(p => new[] { Get(p, delta), Get(p, dn) }) };
        var memory = Metric("记忆题答对率", "memoryAccuracy", "memoryQuestions", "memoryDelta", "memoryPairs");
        var covered = Metric("证据全压缩后答对率", "coveredAccuracy", "coveredQuestions", "coveredDelta", "coveredPairs");
        var views = new
        {
            cost = new[]{memory,covered,Metric("整段会话平均 Token","averageTokens","completeUsage","tokenDelta","tokenPairs","tokens"," 段"),
                Metric("首字延迟中位数","ttft.p50","ttft.n","ttft.p50DeltaMs","ttft.n","ms"," 次")},
            quality = new[] { memory, covered, Metric("过期值误用率", "staleRate", "staleQuestions", "staleDelta", "stalePairs"), Metric("整轮延迟 p95", "turn.p95", "turn.n", "turn.p95DeltaMs", "turn.n", "ms", " 次") },
            review = new[]{Metric("计划题答对率","accuracy","runs"),Metric("已判答对率","judgedAccuracy","judgedQuestions","accuracyDelta","pairs"),
                Metric("已判错题","wrong",unit:"count"),Metric("待复核题","reviewQuestions",unit:"count")},
            plugin = new[]{Metric("候选 Recall@K","candidateRecall","retrievalQuestions","candidateRecall.delta","candidateRecall.n"),
                Metric("注入证据覆盖率","injectionRecall","injectionQuestions","injectionRecall.delta","injectionRecall.n"),
                Metric("检索耗时中位数","replay.lookup.p50",unit:"ms"),Metric("写入耗时中位数","replay.write.p50",unit:"ms")}
        };
        int compressed = groups.Sum(x => x.Num("compressedQuestions")), all = groups.Sum(x => x.Num("coveredQuestions"));
        string coverage = compressed == 0 ? "尚无压缩后作答的题目。增加历史轮数后可检查压缩后的记忆保持。" : $"压缩后作答 {compressed} 题次，其中 {all} 题次的全部证据已压缩。";
        var points = s.Rows("decay"); var bands = new List<JsonObject>();
        if (points.Length > 5)
        {
            int min = points.Min(x => x.Num("distance")), max = points.Max(x => x.Num("distance")), width = (max - min + 5) / 5;
            for (int i = 0; i < 5; i++)
            {
                int lo = min + i * width, hi = Math.Min(max, lo + width - 1);
                var group = points.Where(x => x.Num("distance") >= lo && x.Num("distance") <= hi).ToArray(); if (group.Length == 0) continue;
                int n = group.Sum(x => x.Num("n"));
                bands.Add(Obj(new { lo, hi, distance = (lo + hi) * .5, n, planned = group.Sum(x => x.Num("planned")), scores = group.SelectMany(g => g.Rows("scores")).GroupBy(x => x.Str("id")).Select(g => new { id = g.Key, correct = g.Sum(x => x.Num("correct")), accuracy = Rate(g.Sum(x => x.Num("correct")), n) }) }));
            }
        }
        string warning = groups.Any(g => g.Num("valid") < g.Num("runs") || g.Num("reviewQuestions") > 0) ? "有无效或待复核题，记忆题答对率以计划题数为分母。" : "";
        if (groups.Any(g => g.Str("id") is "float" or "full" && g.Num("gateObserved") == 0 && g["replay"].Num("writeEvents") == 0)) warning += " 未观测到插件事件，请核对开关。";
        return Obj(new { title = Title(s), labels, comparisons, views, bands, coverage, warning, replay = s.Str("historyMode", s.Str("historicalAssistant")) == "recorded" || s.Str("dataset").StartsWith("mrcr-") ? "离线历史注入" : "在线多轮生成" });
    }
}
