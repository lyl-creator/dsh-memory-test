namespace Dsh;

internal sealed partial class Engine
{
    JsonObject? active;
    string? cachedCasesKey;
    long cachedCasesStamp;
    JsonObject[] cachedCases = [];
    void InvalidateCasesCache()
    {
        cachedCasesKey = null;
        cachedCasesStamp = 0;
        cachedCases = [];
    }
    JsonObject[] LoadCases(string key, string folder)
    {
        var casesFile = Path.Combine(folder, "cases.jsonl");
        long stamp = 0;
        bool hasDirect = File.Exists(casesFile);
        if (hasDirect)
        {
            stamp = File.GetLastWriteTimeUtc(casesFile).Ticks;
        }
        else
        {
            var summaryFile = Path.Combine(folder, "summary.json");
            if (File.Exists(summaryFile))
            {
                var summaryTicks = File.GetLastWriteTimeUtc(summaryFile).Ticks;
                long hash = summaryTicks;
                try
                {
                    foreach (var source in Read(summaryFile).Rows("webSources"))
                    {
                        var name = Path.GetFileName(source.Str("output"));
                        if (!Guid.TryParseExact(name, "D", out _)) continue;
                        var sf = Path.Combine(Runs, name, "cases.jsonl");
                        if (File.Exists(sf)) hash = HashCode.Combine(hash, name, File.GetLastWriteTimeUtc(sf).Ticks);
                    }
                }
                catch (JsonException) { }
                stamp = hash;
            }
        }
        if (cachedCasesKey == key && cachedCasesStamp == stamp) return cachedCases;
        var rows = hasDirect ? Lines(folder, "cases") : [];
        if (rows.Length == 0 && File.Exists(Path.Combine(folder, "summary.json")))
        {
            try
            {
                var refs = Read(Path.Combine(folder, "summary.json")).Rows("webSources");
                rows = refs.SelectMany(source =>
                {
                    var name = Path.GetFileName(source.Str("output"));
                    return Guid.TryParseExact(name, "D", out _) && Directory.Exists(Path.Combine(Runs, name)) ? Lines(Folder(name), "cases") : [];
                }).ToArray();
            }
            catch (JsonException) { rows = []; }
        }
        foreach (var x in rows) x["decision"] = x["judgement"].Str("decision", x.Str("decision", "unavailable"));
        cachedCasesKey = key;
        cachedCasesStamp = stamp;
        cachedCases = rows;
        return rows;
    }
    static string Label(string id) => id switch { "native" => "插件关闭", "float" => "插件开启（浮点）", "full" => "插件开启（DSH）", _ => id };
    string Folder(string id)
    {
        if (!Guid.TryParseExact(id, "D", out _)) throw new Exception("记录编号无效。");
        var dir = Path.Combine(Runs, id);
        if (!Directory.Exists(dir) || File.GetAttributes(dir).HasFlag(FileAttributes.ReparsePoint)) throw new Exception("记录不存在。");
        return dir;
    }
    static JsonObject[] Lines(string dir, string file)
    {
        var f = Path.Combine(dir, file + ".jsonl");
        return !File.Exists(f) ? [] : File.ReadLines(f).Where(s => s.Trim() != "").Select(s => JsonNode.Parse(s)!.AsObject()).ToArray();
    }
    void Cancel(string id)
    {
        if (active == null || active.Str("id") != id || active.Flag("archiving")) return;
        active["cancelling"] = true; Save(Path.Combine(Folder(id), "cancel"), "stop");
    }
    JsonObject InfoFor(string dir, bool full = false)
    {
        string id = Path.GetFileName(dir);
        if (active.Str("id") == id) return active!.DeepClone().AsObject();
        JsonObject? Load(string file) => File.Exists(Path.Combine(dir, file + ".json")) ? Read(Path.Combine(dir, file + ".json")) : null;
        var s = Load("summary"); var state = Load("state");
        var gs = s.Rows("groups");
        string title = Title(s);
        var info = Obj(new
        {
            id,
            title,
            status = state.Str("status", s == null ? "failed" : "completed"),
            log = state.Str("log"),
            output = dir,
            startedAt = s.Str("startedAt", state.Str("startedAt", Directory.GetCreationTimeUtc(dir).ToString("O"))),
            models = s?["models"],
            experiment = s.Str("experiment"),
            harnessVersion = s.Str("harnessVersion"),
            labels = gs.Select(g => Label(g.Str("id"))),
            judged = gs.Sum(g => g.Num("judgedQuestions")),
            runs = gs.Sum(g => g.Num("runs")),
            review = gs.Sum(g => g.Num("reviewQuestions"))
        });
        if (s != null && info.Str("status") == "completed" && s.Str("experiment") != "" && Eligible(s))
        {
            var design = new JsonObject();
            foreach (var k in ComparisonFields) design[k] = s[k]?.DeepClone();
            design["paper"] = s["paper"]?.DeepClone();
            info["design"] = design;
            info["variant"] = gs[0].Str("id");
        }
        if (full && s != null) { info["display"] = Display(s); info["summary"] = s; info["archive"] = Load("archive"); }
        return info;
    }
    IEnumerable<string> History() => Directory.EnumerateDirectories(Runs).Where(d => Guid.TryParseExact(Path.GetFileName(d), "D", out _) && !File.GetAttributes(d).HasFlag(FileAttributes.ReparsePoint) && (File.Exists(Path.Combine(d, "summary.json")) || File.Exists(Path.Combine(d, "state.json")))).ToArray();
    string Title(JsonNode? s) => catalog.FirstOrDefault(x => x.Str("id") == s.Str("dataset")).Str("label", s.Str("datasetName", s.Str("dataset") switch
    {
        "builtin" => "内置中文短用例",
        "long-replay" => "内置长对话",
        "lifecycle" => "记忆诊断",
        "cases" => "自备 JSONL",
        _ => "记忆评测"
    }));
    JsonObject Reports(string path, JsonObject c, string method)
    {
        if (path == "runs" && method == "GET")
        {
            var items = new List<JsonObject>();
            foreach (var dir in History()) try { items.Add(InfoFor(dir)); } catch (JsonException) { items.Add(Obj(new { id = Path.GetFileName(dir), status = "failed", title = "报告文件损坏" })); }
            return Obj(new { items = items.OrderByDescending(x => x.Str("startedAt")) });
        }
        if (path is "runs" or "rescore" or "compare-web")
        {
            if (active != null) throw new Exception("已有评测在进行。");
            if (path == "compare-web") return Combine(c.Str("id"), c.Flag("automatic"));
            var address = c.Str("webUrl"); if (address == "") address = url;
            if (address == "") throw new Exception("请先连接本机 Harness。");
            var id = Guid.NewGuid().ToString();
            Directory.CreateDirectory(Path.Combine(Runs, id));
            active = Obj(new { id, status = "running", startedAt = DateTime.UtcNow.ToString("O"), log = "正在连接本机 Harness…" });
            Save(Path.Combine(Runs, id, "state.json"), Json(new { id, status = "failed", startedAt = active["startedAt"], log = "评测意外中断。" }));
            _ = Task.Run(() => Execute(id, c, address, path == "rescore"));
            return Obj(new { id });
        }
        var parts = path.Split('?')[0].Split('/');
        var key = parts[1]; var folder = Folder(key);
        if (parts.Last() == "cancel") { Cancel(key); return new(); }
        if (method == "DELETE")
        {
            if (active != null) throw new Exception("评测期间不能删除报告。");
            // Old merged summaries pointed to the source directories. Materialize
            // their question rows before removing a source, without following saved paths.
            foreach (var d in History())
            {
                if (d == folder || File.Exists(Path.Combine(d, "cases.jsonl")) || !File.Exists(Path.Combine(d, "summary.json"))) continue;
                JsonObject[] webSources;
                try { webSources = Read(Path.Combine(d, "summary.json")).Rows("webSources"); }
                catch (JsonException) { continue; }
                var refs = webSources.Select(x => Path.GetFileName(x.Str("output"))).ToArray();
                if (!refs.Contains(key)) continue;
                var copy = refs.SelectMany(k => Guid.TryParseExact(k, "D", out _) && Directory.Exists(Path.Combine(Runs, k)) ? Lines(Folder(k), "cases") : []);
                Save(Path.Combine(d, "cases.jsonl"), string.Concat(copy.Select(x => Json(x) + "\n")), false);
            }
            foreach (var file in new[] { "archive.json", "state.json", "paper.json", "summary.json", "report.md", "cases.jsonl", "turns.jsonl", "calls.jsonl", "cancel" })
                File.Delete(Path.Combine(folder, file));
            InvalidateCasesCache();
            return new();
        }
        if (parts.Length == 2) return InfoFor(folder, true);
        var query = System.Web.HttpUtility.ParseQueryString(new Uri("http://localhost/" + path).Query);
        string? decision = query["decision"], variant = query["variant"];
        int size = parts.Last() == "pdf" ? 150 : int.TryParse(query["size"], out var reqSize) ? Math.Clamp(reqSize, 1, 10000) : 50;
        int page = int.TryParse(query["page"], out var n) ? Math.Max(0, n) : 0;
        var rows = LoadCases(key, folder);
        var selected = rows.Where(x => (string.IsNullOrEmpty(variant) || variant == x.Str("variant")) &&
            (string.IsNullOrEmpty(decision) || decision == x.Str("decision") || decision == "wrong" && Judged(x) && !x.Flag("correct"))).ToArray();
        return Obj(new { size, total = selected.Length, items = selected.Skip(page * size).Take(size) });
    }
    static void VerifyPaper(string dir, JsonObject s, IEnumerable<JsonObject> rows)
    {
        if (s["paper"] == null) return;
        var p = Read(Path.Combine(dir, "paper.json")); var id = p.Str("id"); p.Remove("id");
        var questions = p.Rows("sections").SelectMany(x => x.Rows("questions")).ToDictionary(x => x.Str("id"));
        var seen = new HashSet<(int, string)>();
        if (id != s["paper"].Str("id") || Sha(Json(p, true)) != id) throw new Exception("报告试卷校验失败。");
        foreach (var r in rows)
        {
            if (r.Num("repetition") < 1 || r.Num("repetition") > s.Num("repeat", 1) || !questions.TryGetValue(r.Str("sourceId"), out var q) || r.Str("question") != q.Str("text") || !JsonNode.DeepEquals(r["expected"], q["expected"]) ||
               r.Num("turn") != q.Num("turn") || !seen.Add((r.Num("repetition"), r.Str("sourceId"))) ||
               !r.Rows("evidence").Select(e => e.Num("turn")).SequenceEqual(q.Rows("evidence").Select(e => e.Num("replayTurn"))))
                throw new Exception("逐题记录与试卷不一致。");
        }
        if (seen.Count != questions.Count * s.Num("repeat", 1)) throw new Exception("试卷答题记录不完整。");
    }
    static bool Judged(JsonObject r) => r["judgement"].Str("decision", r.Str("decision")) is "correct" or "incorrect" or "stale" or "refused";
    void Finish(string dir, JsonObject s, List<JsonObject> rows, List<JsonObject> turns)
    {
        Save(Path.Combine(dir, "cases.jsonl"), string.Concat(rows.Select(r => Json(r) + "\n")));
        Summarize(s, rows, turns);
        Save(Path.Combine(dir, "report.md"), "# " + Title(s) + "\n\n" + string.Join("\n", s.Rows("groups").Select(g => Label(g.Str("id")) + "  " + g.Str("correctQuestions") + " / " + g.Str("judgedQuestions") + "  已判题答对数，待复核 " + g.Str("reviewQuestions") + "  \n")));
        Save(Path.Combine(dir, "summary.json"), Json(s, true));
        lock (gate) InvalidateCasesCache();
    }
}
