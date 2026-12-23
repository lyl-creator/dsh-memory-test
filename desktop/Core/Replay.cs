namespace Dsh;

internal sealed partial class Engine
{
    static double? Value(JsonNode? n, string key) => double.TryParse(n.Str(key), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out double v) ? v : null;
    static string Model(JsonNode n) => n.Str("provider") + "/" + n.Str("model");
    static JsonObject Tokens(JsonObject[] calls)
    {
        int input = 0, output = 0, read = 0, write = 0, missing = 0, cacheInput = 0;
        foreach (var call in calls)
        {
            var u = call["usage"];
            int i = u.Num("inputTokens", -1), o = u.Num("outputTokens", -1), r = u.Num("cacheReadTokens"), w = u.Num("cacheWriteTokens");
            if (i < 0 || o < 0 || r < 0 || w < 0 || u.Num("totalTokens", i + o + r + w) != i + o + r + w) { missing++; continue; }
            input += i; output += o; read += r; write += w;
            if (u?["cacheReadTokens"] != null) cacheInput += i + r + w;
        }
        return Obj(new { input, output, total = missing == 0 ? (int?)(input + output + read + write) : null, cacheRead = read, cacheWrite = write, cacheInput, calls = calls.Length, missing });
    }
    static JsonObject Probe(JsonObject[] trace, JsonObject[] evidence)
    {
        var r = trace.FirstOrDefault(x => x.Str("type") == "recall");
        var calls = trace.Where(x => x.Str("purpose") == "conversation").ToArray();
        var injection = calls.FirstOrDefault()?["injection"];
        bool usable = r != null && !r.Flag("failed");
        int Rank(JsonObject[] refs, JsonObject e) => Array.FindIndex(refs, x => x.Str("session") == e.Str("session") && x.Num("seq") == e.Num("seq")) + 1;
        double? Hits(JsonNode? item, string key) => !usable || item?[key] == null || evidence.Length == 0 ? null : evidence.Average(e => Rank(item.Rows(key), e) > 0 ? 1d : 0);
        int first = evidence.Select(e => Rank(r.Rows("candidates"), e)).Where(x => x > 0).DefaultIfEmpty().Min();
        double? reciprocalRank = !usable || evidence.Length == 0 || r?["candidates"] == null ? (double?)null : first > 0 ? 1d / first : 0;
        int firstPre = evidence.Select(e => Rank(r.Rows("preRerankCandidates"), e)).Where(x => x > 0).DefaultIfEmpty().Min();
        double? preRerankMrr = !usable || evidence.Length == 0 || r?["preRerankCandidates"] == null ? (double?)null : firstPre > 0 ? 1d / firstPre : 0;
        double? rerankMrrGain = reciprocalRank != null && preRerankMrr != null ? reciprocalRank - preRerankMrr : null;
        return Obj(new
        {
            searched = r?["searched"],
            searchFailed = trace.Any(x => x.Str("type") == "recall" && x.Flag("failed")),
            candidateRecall = Hits(r, "candidates"),
            reciprocalRank,
            preRerankMrr,
            rerankMrrGain,
            injectionRecall = Hits(injection, "references"),
            injectedBytes = calls.Any(x => x["injection"] != null) ? calls.Sum(x => x["injection"].Num("bytes")) : (int?)null
        });
    }
    void Progress(string key, object value)
    {
        lock (gate)
        {
            if (active == null || active.Flag("cancelling")) throw new OperationCanceledException();
            active[key] = JsonSerializer.SerializeToNode(value);
        }
    }
    static string Create(Client client, string dir, int index, string title, object? selection = null, bool judge = false)
    {
        var cwd = Path.Combine(dir, judge ? "judge-workspaces" : "workspaces", judge ? $"{index:D5}" : $"run-{index:D6}");
        Directory.CreateDirectory(cwd);
        return client.Request(new { kind = "create", cwd, title, selection, observe = !judge }).Str("session");
    }
    void ReplaySession(Client client, string dir, JsonObject c, Case test, int repetition, int index, int total, List<JsonObject> rows, List<JsonObject> turns, HashSet<string> models)
    {
        string variant = c.Str("webGroup");
        var session = Create(client, dir, index, "记忆评测 · " + Label(variant) + " · " + test.Id);
        // Keep handles per session but flush completed turns for live readers.
        using var turnLog = new StreamWriter(Path.Combine(dir, "turns.jsonl"), true);
        using var callLog = new StreamWriter(Path.Combine(dir, "calls.jsonl"), true);
        var users = new Dictionary<int, JsonObject>();
        var compactions = new List<(double? At, HashSet<int>? Shadowed)>();
        var calls = new List<JsonObject>();
        bool forced = false; string? failure = null; int start = turns.Count;
        for (int i = 0; i < test.Turns.Length; i++)
        {
            int turn = i + 1;
            Progress("turn", new { done = turns.Count, total });
            var t = test.Turns[i]; var check = t["check"];
            var category = check.Str("category", test.Category);
            string caseId = check != null && !test.Legacy ? test.Id + ":turn-" + turn : test.Id;
            bool forceCompaction = c.Str("compaction") == "fixed" && (check?["compact"]?.GetValue<bool>() ?? (!forced && check.Flag("needsMemory")));
            forced |= forceCompaction;
            var assistant = t["assistant"]; var prompt = t.Str("text");
            var result = failure != null ? new JsonObject() : client.Request(new { kind = "turn", session, prompt, compact = forceCompaction, timeout_ms = 180000, assistant, threshold = c["compactionThreshold"] });
            var trace = result.Rows("records");
            var main = trace.FirstOrDefault(x => x.Str("purpose") == "conversation");
            var bill = trace.Where(x => x.Str("type") == "call" && (assistant == null || x.Str("purpose") != "conversation")).ToArray();
            foreach (var item in bill)
            {
                item["variant"] = variant; item["repetition"] = repetition; item["conversationId"] = test.Id; item["caseId"] = caseId; item["turn"] = turn;
                if (item.Str("purpose") == "conversation" && item.Str("model") != "") models.Add(Model(item));
            }
            var elapsed = trace.Where(x => x.Str("type") == "compaction").ToArray();
            foreach (var evt in elapsed)
                compactions.Add((Value(evt, "at"), evt.Str("session") == session && evt["shadowed"] != null
                    ? Ints(evt["shadowed"]).ToHashSet() : null));
            bool bad = elapsed.Length == 0 || trace.Any(x => x.Str("type") == "compaction-error");
            var pressure = trace.FirstOrDefault(x => x.Str("type") == "pressure-check");
            if (failure == null)
            {
                if (result.Str("session") != session || main == null || result["error"] != null) failure = result.Str("error", $"第 {turn} 轮会话发生变化或未观测到调用。");
                if (c["compactionThreshold"] != null && (pressure.Num("tokens", -1) < 0 || pressure.Num("threshold") != c.Num("compactionThreshold") || pressure.Num("tokens") >= pressure.Num("threshold") && bad))
                    failure = $"第 {turn} 轮未确认压力检查或压缩成功。";
            }
            var user = trace.FirstOrDefault(x => x.Str("type") == "user");
            if (user != null) users[turn] = Obj(new { session, seq = user["seq"], turn });
            var tokens = Tokens(bill);
            var submitted = Value(result, "submittedAt");
            var end = trace.Where(x => x.Str("type") is "turn/end" or "memory-write").Select(x => Value(x, "at")).Max();
            var first = trace.Where(x => x.Str("purpose") == "conversation").Select(x => Value(x, "firstTextAt")).Min();
            var timing = Obj(new { ttftMs = first >= submitted ? first - submitted : null, turnMs = end >= submitted ? end - submitted : null, wallMs = result["wallMs"] });
            if (result.Count != 0)
            {
                calls.AddRange(bill);
                var record = Obj(new
                {
                    variant,
                    repetition,
                    conversationId = test.Id,
                    caseId,
                    category,
                    turn,
                    probing = check != null,
                    recordedAssistant = assistant != null,
                    forceCompaction,
                    session,
                    error = failure,
                    submittedAt = result["submittedAt"],
                    wallMs = result["wallMs"],
                    notification = result["notification"],
                    auxiliaryCalls = bill.Count(x => x.Str("purpose") != "conversation"),
                    peakConversationInputTokens = bill.Where(x => x.Str("purpose") == "conversation").Select(x => Value(x["usage"], "inputTokens")).Max(),
                    answer = result["answer"],
                    timing,
                    tokens,
                    events = trace.Where(x => x.Str("type") != "call"),
                    compacted = elapsed.Length > 0
                });
                turns.Add(record);
                turnLog.WriteLine(Json(record));
                if (check != null || i == test.Turns.Length - 1 || i % 16 == 0) turnLog.Flush();
                foreach (var item in bill) callLog.WriteLine(Json(item));
                if (bill.Length != 0) callLog.Flush();
            }
            if (check == null) continue;
            var positions = Ints(check["evidenceTurns"]);
            var evidence = positions.Where(users.ContainsKey).Select(n => users[n]).ToArray();
            var prior = compactions.Where(x => x.At <= (Value(main, "startedAt") ?? double.MaxValue)).ToArray();
            int compactedEvidence = evidence.Count(e => prior.Any(x => x.Shadowed?.Contains(e.Num("seq")) == true));
            var probe = Probe(trace, evidence);
            string? error = failure ?? (evidence.Length != positions.Length ? "未观测到完整的证据轮次。" : forceCompaction && (bad || compactedEvidence != evidence.Length) ? "强制压缩未覆盖全部证据。" : null);
            var row = Obj(new
            {
                caseId,
                conversationId = test.Id,
                variant,
                repetition,
                category,
                turn,
                status = error == null ? "ok" : "error",
                error,
                answer = result["answer"],
                question = prompt,
                expected = check["expected"],
                staleValues = check["stale"] ?? new JsonArray(),
                testsStale = check.Flag("currentState") && check["stale"] != null,
                abstentionExpected = check["abstention"]?.GetValue<bool>() ?? (category is "无证据拒答" or "abstention"),
                scoringEvidence = positions.Select(n => { var src = test.Turns[n - 1]; return src["assistant"] != null ? (object)new { user = src["text"], assistant = src["assistant"] } : src.Str("text"); }),
                needsMemory = check.Flag("needsMemory"),
                evidence,
                extraTurns = test.Extra,
                delay = test.Delay,
                recentDistance = positions.Length > 0 ? turn - positions.Max() : (int?)null,
                evidenceDistance = positions.Length > 0 ? turn - positions.Min() : (int?)null,
                compactedEvidence,
                afterCompaction = prior.Length > 0,
                compactions = prior.Length,
                probe,
                timing,
                tokens
            });
            foreach (var key in new[] { "scoring", "staleMatch", "criteria", "paperOrigin", "sourceId", "sourceSplit", "evidenceUnlocated" }) if (check[key] != null) row[key] = check[key]!.DeepClone();
            rows.Add(row);
        }
        rows[^1]["conversation"] = Obj(new { completed = failure == null, error = failure, turns = turns.Count - start, tokens = Tokens(calls.ToArray()) });
        Progress("log", failure ?? $"第 {index + 1} 段已回放 {turns.Count - start} 轮，观测到 {compactions.Count} 次压缩。");
    }
    void Execute(string id, JsonObject c, string address, bool rescore)
    {
        string dir = Path.Combine(Runs, id); var marker = Path.Combine(dir, "cancel");
        var settings = c.DeepClone().AsObject(); settings.Remove("webUrl");
        var rows = new List<JsonObject>(); var turns = new List<JsonObject>(); var models = new HashSet<string>();
        string status = "failed", log = "";
        try
        {
            var startedAt = DateTime.UtcNow.ToString("O");
            using var client = new Client(this, marker);
            client.Request(new { kind = "connect", url = address });
            JsonObject? bridge = null;
            try { bridge = client.Request(new { kind = "replay" }); }
            catch when (c.Str("judgeModel") == "" && c["compactionThreshold"] == null && c.Str("historyMode") != "recorded" && !c.Str("dataset").StartsWith("mrcr-")) { }
            if (c.Str("judgeModel") != "" && !bridge.Flag("judge") || c["compactionThreshold"] != null && !bridge.Flag("pressure")) throw new Exception("请使用工具启动支持当前功能的 Harness。");
            JsonObject manifest;
            if (rescore)
            {
                var source = Folder(c.Str("id"));
                manifest = Read(Path.Combine(source, "summary.json"));
                if (manifest["webSources"] != null) throw new Exception("请重新评分单组记录后合并。");
                rows.AddRange(Lines(source, "cases")); turns.AddRange(Lines(source, "turns"));
                foreach (var m in manifest["models"]!.AsArray()) models.Add(m!.ToString());
                VerifyPaper(source, manifest, rows);
                foreach (var file in new[] { "paper.json", "calls.jsonl", "turns.jsonl" }) if (File.Exists(Path.Combine(source, file))) File.Copy(Path.Combine(source, file), Path.Combine(dir, file));
                manifest["rescoredFrom"] = c.Str("id"); manifest["startedAt"] = startedAt; manifest["judgeModel"] = c["judgeModel"]?.DeepClone();
            }
            else
            {
                var data = Prepare(c);
                if (c.Str("lockedDigest") is { Length: > 0 } digest && digest != data.Digest)
                    throw new Exception("数据内容与首组不符，请恢复原文件或新建实验。");
                settings.Remove("lockedDigest");
                if (data.Paper != null)
                {
                    File.Copy(data.Paper.Str("path"), Path.Combine(dir, "paper.json"));
                    var qs = data.Paper.Rows("sections").SelectMany(x => x.Rows("questions")).ToArray();
                    settings["paper"] = Obj(new
                    {
                        id = data.Paper.Str("id"),
                        total = qs.Length,
                        requested = data.Paper.Rows("sections").Sum(x => x.Num("requested")),
                        turns = data.Tests.Sum(x => x.Turns.Length),
                        counts = qs.CountBy(x => x.Str("category")).ToDictionary(),
                        origins = qs.CountBy(x => x.Str("origin")).ToDictionary()
                    });
                }
                settings.Remove("dataPath"); settings.Remove("paperId");
                manifest = settings;
                manifest["schemaVersion"] = 3; manifest["protocol"] = "replay"; manifest["harness"] = "Web";
                manifest["questionPolicy"] = "skip"; manifest["transportEncoding"] = "utf-8";
                manifest["datasetName"] = Title(c); manifest["baseCases"] = data.Tests.Length;
                manifest["historicalAssistant"] = c.Str("historyMode", c.Str("dataset").StartsWith("mrcr-") ? "recorded" : "live");
                if (data.Paper != null) manifest["paperId"] = data.Paper.Str("id");
                if (c.Str("probeMode") is not ("" or "original"))
                {
                    manifest["probePlan"] = c.Str("probeMode") == "paper" ? Obj(new { mode = "paper", count = c["pointCount"], version = 6 }) :
                        Obj(new { mode = c.Str("probeMode"), distances = c.Str("distances").Split(',').Select(int.Parse), version = 1 });
                }
                manifest["startedAt"] = startedAt; manifest["datasetSha256"] = data.Digest;
                manifest["harnessVersion"] = bridge?["harnessVersion"]?.DeepClone();
                var tests = Enumerable.Range(1, c.Num("repeat", 1)).SelectMany(rep => Expand(data.Tests, c, rep).Select(t => (t, rep))).ToArray();
                manifest["cases"] = tests.Length / c.Num("repeat", 1);
                int total = tests.Sum(x => x.t.Turns.Length), index = 0;
                if (total == 0) throw new Exception("当前会话缺少可用评分点。");
                foreach (var (test, rep) in tests) ReplaySession(client, dir, c, test, rep, index++, total, rows, turns, models);
                manifest["models"] = JsonSerializer.SerializeToNode(models.Order());
            }
            Grade(client, dir, rows, c.Str("judgeModel"), models);
            manifest["judgeModels"] = JsonSerializer.SerializeToNode(rows.Select(x => x["judgement"].Str("judgeModel")).Where(s => s != "").Distinct());
            manifest["scoringVersion"] = "semantic-v6";
            Finish(dir, manifest, rows, turns);
            if (c.Flag("archiveSessions"))
            {
                Progress("archiving", true);
                try { Save(Path.Combine(dir, "archive.json"), Json(client.Request(new { kind = "archive" }))); }
                catch { Save(Path.Combine(dir, "archive.json"), Json(new { failed = true })); }
            }
            status = "completed";
        }
        catch (Exception ex)
        {
            status = File.Exists(marker) ? "cancelled" : "failed"; log = status == "failed" ? ex.Message : "已终止，保留本次会话。";
        }
        finally
        {
            lock (gate)
            {
                try { if (active.Flag("cancelling")) { status = "cancelled"; log = "已终止。"; } Save(Path.Combine(dir, "state.json"), Json(new { id, status, log, startedAt = active.Str("startedAt") })); }
                finally { active = null; }
            }
        }
    }
}
