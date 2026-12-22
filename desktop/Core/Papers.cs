namespace Dsh;

internal sealed partial class Engine
{
    sealed record Case(string Id, string Category, JsonObject[] Turns, bool Legacy = false, int Extra = 0, int? Delay = null);
    sealed record Prepared(Case[] Tests, string Digest, JsonObject? Paper);
    static int[] Ints(JsonNode? n) => n!.AsArray().Select(v => v!.GetValue<int>()).ToArray();
    static int Target(int n) => n switch { < 60 => Math.Max(1, n / 5), <= 120 => 10, <= 500 => 20, <= 2000 => 50, <= 5000 => 100, <= 7100 => 140, _ => Math.Min(500, (n + 49) / 50) };
    static JsonObject Plan(JsonObject c)
    {
        int count = c.Num("count", 1);
        var lengths = Ints(c["lengths"] ?? new JsonArray());
        if (c.Str("mode") == "paper")
        {
            if (count is < 1 or > 500) throw new Exception("每段试卷须为 1–500 题。");
            return Obj(new { targets = lengths.Select(n => c["count"] == null ? Target(n) : count) });
        }
        bool cross = c.Str("mode").StartsWith("cross-");
        int start = c.Str("mode") == "delayed" ? 0 : 1, n = lengths.DefaultIfEmpty(-1).Max();
        if (count is < 1 or > 50) throw new Exception("距离档数须为 1–50。");
        if (c.Flag("full") && (n < 0 || cross && count > n + 1)) throw new Exception("历史太短或未下载，请检查距离档数。");
        var distances = c["custom"] != null ? c.Str("custom").Split(',', '，').Select(s => int.TryParse(s, out var d) ? d : -1).ToArray() :
            Enumerable.Range(0, count).Select(i => !c.Flag("full") ? checked((i + start) * c.Num("interval")) :
                cross ? ((n + 1) * (i + 1) + count - 1) / count : (int)Math.Round(n * (i + 1.0) / count, MidpointRounding.AwayFromZero) + i + 1).ToArray();
        if (distances.Length > 50 || distances.Where((v, i) => v > 20000 || v < start || i > 0 && v <= distances[i - 1]).Any()) throw new Exception($"最多 50 档，轮数须递增且在 {start}–20000 之间。");
        return Obj(new { distances });
    }
    static Case ParseCase(string line)
    {
        var row = JsonNode.Parse(line)!; bool legacy = row["turns"] == null;
        var list = new List<JsonObject>();
        foreach (var t in (row["turns"] ?? row["history"])!.AsArray())
        {
            var turn = t as JsonObject ?? Obj(new { text = t });
            int times = turn.Num("repeat", 1);
            if (times is < 1 or > 500 || string.IsNullOrWhiteSpace(turn.Str("text")) || turn["assistant"] != null && turn["check"] != null
                || turn["repeat"] != null && (turn["assistant"] != null || turn["check"] != null)) throw new Exception("对话格式错误。");
            list.AddRange(Enumerable.Repeat(turn, times));
        }
        if (legacy) list.Add(Obj(new { text = row.Str("question"), check = row }));
        for (int i = 0; i < list.Count; i++)
        {
            if (list[i]["check"] is not JsonObject q) continue;
            var ev = Ints(q["evidenceTurns"]);
            if (q["expected"] is not JsonArray { Count: > 0 } a || a.Any(x => string.IsNullOrWhiteSpace(x?.GetValue<string>())) ||
                ev.Any(e => e < 1 || e > i) || ev.Distinct().Count() != ev.Length || q.Flag("needsMemory") && ev.Length == 0 && !q.Flag("evidenceUnlocated") ||
                q["needsMemory"]?.GetValue<bool>() == null || q.Flag("compact") && i == 0 || q.Str("scoring") is not ("" or "choice" or "verbatim")) throw new Exception("考题或证据轮次无效。");
        }
        if (!list.Any(t => t["check"] != null) || row.Str("id") == "") throw new Exception("缺少会话 ID 或考题。");
        return new(row.Str("id"), row.Str("category"), list.ToArray(), legacy);
    }
    Prepared Prepare(JsonObject c)
    {
        string id = c.Str("dataset");
        var file = id switch
        {
            "builtin" => Eval("cases.jsonl"),
            "cases" => c.Str("dataPath"),
            "lifecycle" or "long-replay" => Eval("fixtures/" + id + ".jsonl"),
            _ when catalog.Any(x => x.Str("id") == id) => Replay(id),
            _ => throw new Exception("数据集不存在。")
        };
        if (!File.Exists(file)) throw new Exception("请先下载数据或选择本机 JSONL。");
        var raw = File.ReadAllText(file);
        var digest = Sha(raw);
        int limit = c.Num("limit", 1);
        if (limit is < 1 or > 500 || c.Num("repeat", 1) is < 1 or > 100) throw new Exception("会话数上限 500，重复上限 100。");
        var tests = raw.Split('\n', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries).Take(limit).Select(ParseCase).ToArray();
        if (tests.Length != limit || tests.Select(t => t.Id).Distinct().Count() != limit) throw new Exception("会话数量不足或 ID 重复。");
        if (c.Str("historyMode") == "live") foreach (var t in tests.SelectMany(x => x.Turns)) t.Remove("assistant");
        if (c.Str("probeMode") != "paper") return new(tests, digest, null);
        int? count = c["pointCount"]?.GetValue<int>();
        if (count is < 1 or > 500) throw new Exception("每段试卷须为 1–500 题。");
        bool timl = id == "timlmembench";
        var sections = new List<JsonObject>();
        var parts = tests.Where(t => t.Id.StartsWith("mrcr-")).GroupBy(t => Sha(Json(t.Turns.Where(x => x["check"] == null))))
            .SelectMany(g => g.Select((t, i) => (t.Id, i, n: g.Count()))).ToDictionary(x => x.Id);
        var ready = new List<Case>();
        foreach (var test in tests)
        {
            var pos = Enumerable.Range(0, test.Turns.Length).Where(i => test.Turns[i]["check"] == null).Select(i => i + 1).ToArray();
            var history = pos.Select(n => test.Turns[n - 1]).ToArray();
            int requested = count ?? Target(pos.Length);
            var pool = timl ? Timl(test, pos).Take(requested).ToList() : new List<JsonObject>();
            int left = requested - pool.Count;
            if (left > 0)
            {
                if (parts.TryGetValue(test.Id, out var part)) pool.AddRange(Openings(history, left, part.i, part.n));
                else
                {
                    var bank = Reviewed(history);
                    if (bank.Length == 0 && !timl) bank = Extract(history);
                    int take = Math.Min(left, bank.Length);
                    for (int i = 1; i <= take; i++) pool.Add(bank[(i * bank.Length - 1) / take]);
                }
            }
            if (pool.Count == 0) throw new Exception(test.Id + " 没有可唯一定位的试题，请使用原题。");
            var ordered = pool.OrderBy(q => q.Num("after")).ToArray();
            var questions = new List<JsonObject>(); var turns = new List<JsonObject>(); int last = 0;
            foreach (var entry in ordered)
            {
                int after = entry.Num("after");
                var evidence = Ints(entry["evidence"]);
                if (after > pos.Length || evidence.Length == 0 || evidence.Any(x => x < 1 || x > after)) throw new Exception("试卷证据越界。");
                while (last < after) turns.Add(history[last++]);
                var q = Obj(new { id = test.Id + "-q" + (questions.Count + 1) });
                foreach (var kv in entry) if (kv.Key is not ("after" or "evidence")) q[kv.Key] = kv.Value?.DeepClone();
                q["origin"] ??= q.Flag("reviewed") ? "原文复核" : q["annotatedId"] != null ? "数据集标注" : "自动抽取";
                q["after"] = after; q["turn"] = turns.Count + 1;
                var replay = evidence.Select(x => x + questions.Count(y => y.Num("after") < x)).ToArray();
                q["evidence"] = JsonSerializer.SerializeToNode(evidence.Select((x, i) => new { originalTurn = pos[x - 1], historyTurn = x, replayTurn = replay[i] }));
                questions.Add(q);
                var check = Obj(new
                {
                    sourceId = q.Str("id"),
                    category = q.Str("category"),
                    expected = q["expected"],
                    abstention = q.Flag("abstention"),
                    needsMemory = !q.Flag("abstention"),
                    paperOrigin = q.Str("origin"),
                    currentState = q["stale"] != null,
                    evidenceTurns = replay
                });
                foreach (var key in new[] { "scoring", "sourceSplit", "stale", "staleMatch", "criteria" }) if (q[key] != null) check[key] = q[key]!.DeepClone();
                if (q.Flag("abstention")) check["compact"] = false;
                turns.Add(Obj(new { text = q.Str("text"), check }));
            }
            turns.AddRange(history.Skip(last));
            ready.Add(new(test.Id, test.Category, turns.ToArray()));
            sections.Add(Obj(new { id = test.Id, history = history.Length, requested, questions }));
        }
        var spec = new { version = 6, questionsSha256 = Sha(Json(sections, true)), datasetSha256 = digest, ids = tests.Select(t => t.Id), format = timl ? "timl" : "replay", historyMode = c["historyMode"], count };
        var paperKey = Sha(Json(spec, true)); var hash = Sha(Json(new { spec, sections }, true));
        var path = Path.Combine(Local("papers"), paperKey, "paper.json");
        var paper = Obj(new { id = hash, spec, sections });
        if (!File.Exists(path)) try { Save(path, Json(paper, true), false); } catch (IOException) when (File.Exists(path)) { }
        if (!JsonNode.DeepEquals(Read(path), paper) || c["paperId"] != null && c.Str("paperId") != hash) throw new Exception("试卷校验失败或预览已过期，请核对原文。");
        paper["path"] = path;
        return new(ready.ToArray(), digest, paper);
    }
    JsonObject? chat, index, banks, rewrites;
    JsonObject[] Reviewed(JsonObject[] history)
    {
        chat ??= Read(Eval("reviewed/chat.json")); index ??= Read(Eval("reviewed/index.json"));
        string key = Sha(Json(history.Select(x => x.Str("text"))));
        if (chat[key] != null) return chat.Rows(key);
        if (index[key] is not JsonObject config) return [];
        banks ??= Read(Eval("reviewed/questions.json"));
        int n = history.Length, take = config.Num("take"), prefix = config.Num("prefix");
        var prior = prefix == 0 ? [] : prefix == 1811 ? chat.Rows(chat.Last().Key).Where(q => q.Num("after") <= 1811).ToArray() : Reviewed(history[..prefix]);
        int start = prior.LastOrDefault().Num("after");
        var result = new List<JsonObject>();
        foreach (var v in banks[config.Str("bank")]!.AsArray().Take(take))
        {
            var row = v!.AsArray(); var evidence = Ints(row[0]);
            string prompt = row[1]!.ToString(), answer = row[2]!.ToString();
            string? stale = row.ElementAtOrDefault(3)?.ToString();
            int after = row.ElementAtOrDefault(4)?.GetValue<int>() ?? Math.Min(n, Math.Max(evidence.Max() + Math.Min(100, n / 12), start + ((n - start) * (result.Count + 1) + take - 1) / take));
            bool abstention = answer is "未提供" or "Not provided";
            string category = row.ElementAtOrDefault(5)?.ToString() ?? (abstention ? "无依据拒答" : stale != null ? "状态更新" : evidence.Length > 1 ? "跨轮关联" : "历史事实");
            string[] required = abstention ? ["没有提供所问信息，不能从关联事实推断或编造。"] : [answer, "各个事实及其对应关系均需正确，允许等义表达和等值单位。"];
            var suffix = Regex.IsMatch(prompt, @"[\u4e00-\u9fff]") ? "以我之前说过的为准，信息不够就答“未提供”。" : " Use only my earlier messages. If unspecified, answer “Not provided”.";
            var q = Obj(new { category, after, evidence, text = prompt + suffix, expected = new[] { answer }, reviewed = true, criteria = new { required }, abstention });
            if (stale != null) q["stale"] = new JsonArray(stale);
            result.Add(q);
        }
        return result.Concat(prior).OrderBy(q => q.Num("after")).ToArray();
    }
    IEnumerable<JsonObject> Timl(Case test, int[] pos)
    {
        rewrites ??= Read(Eval("reviewed/rewrites.json")); int after = 0;
        foreach (var t in test.Turns)
        {
            if (t["check"] is not JsonObject a) { after++; continue; }
            var evidence = Ints(a["evidenceTurns"]).Select(i => Array.IndexOf(pos, i) + 1).ToArray();
            if (evidence.Length == 0 || evidence.Any(i => i == 0 || i > after)) continue;
            var text = t.Str("text"); var q = Obj(new { text, expected = a["expected"], category = a.Str("category"), after, evidence, abstention = a.Flag("abstention") });
            foreach (var key in new[] { "stale", "staleMatch" }) if (a[key] != null) q[key] = a[key]!.DeepClone();
            var lines = text.Split('\n');
            if (rewrites[lines[0].Trim()] is JsonArray change)
            {
                lines[0] = change[0]!.ToString(); q["text"] = string.Join('\n', lines);
                if (change.Count > 1) q["expected"] = new JsonArray(change[1]!.ToString());
                q["sourceSplit"] = a.Str("sourceSplit"); q["adaptedFrom"] = a.Str("sourceId"); q["reviewed"] = true;
            }
            else { q["annotatedId"] = a.Str("sourceId"); q["sourceSplit"] = a.Str("sourceSplit"); }
            yield return q;
        }
    }
    static IEnumerable<JsonObject> Openings(JsonObject[] h, int count, int part, int size)
    {
        var pool = new List<JsonObject>(); var seen = new Dictionary<string, int>();
        var openings = h.Select(t => string.Join(' ', Regex.Split(t.Str("assistant").Trim(), @"\s+").Take(12))).ToArray();
        var counts = openings.CountBy(x => x).ToDictionary();
        for (int i = 0; i < h.Length; i++)
        {
            string text = h[i].Str("text"), answer = openings[i]; int occurrence = seen[text] = seen.GetValueOrDefault(text) + 1;
            if (occurrence < 2 || answer.Split(' ').Length != 12 || counts[answer] > 1 || h.Any(t => t.Str("text").Contains(answer))) continue;
            pool.Add(Obj(new
            {
                category = "同题回复定位",
                scoring = "opening",
                after = h.Length,
                evidence = new[] { i + 1 },
                text = $"Find occurrence #{occurrence} of this exact user request: “{text}” Copy only the first 12 whitespace-separated tokens of your reply to that occurrence. Preserve case, punctuation and Markdown.",
                expected = new[] { answer },
                origin = "原回复定位"
            }));
        }
        var subset = pool.Where((_, i) => i % size == part).ToArray(); int n = Math.Min(count, subset.Length);
        return Enumerable.Range(0, n).Select(i => subset[i * subset.Length / n]);
    }
    static JsonObject[] Extract(JsonObject[] h)
    {
        // Unreviewed user JSONL. Use literal spans only, and discard ambiguous
        // prompts and sensitive or speculative messages before sampling.
        const string skip = @"密码|门禁|门锁|钥匙|验证码|令牌|密钥|如果|可能|大概|打算|考虑|[?？]|https?:|____|password|passcode|\bpin\b|secret|token|might|would|could|planning to";
        const string span = @"(?:负责人是|名字是|名叫|昵称是|叫做|住在|喜欢吃|去了|改为|改成|更正为|调整为)(?<v>[\u4e00-\u9fff]{2,7})(?=[，。！、\s]|$)|(?:my name is|named|live in|moved to|work at|I prefer|I like) (?<v>[a-z]+(?: [a-z]+){0,2})(?=[.,!]|$)|[“「《](?<v>[^”」》\n]{2,32})[”」》]|(?<v>\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d+月\d+[日号]?|[a-z]{2,}-\d+|(?:\d+(?:[.:]\d+)*|[一二三四五六七八九十百千万两]+)(?:斤|元|点半|点|次|楼|杯|小时|分钟|天|个月|年|公里|周|步|张|份|箱|勺|岁|克|%|kg|cm|GB|MB)|\d{3,})";
        var pool = new List<(string prompt,JsonObject question)>();
        for(int i=0;i<h.Length;i++){
            string s=Regex.Replace(h[i].Str("text"),@"^\[[^\]\n]{1,65}\]\s*","").Trim();
            if(s.Length>320 || Regex.IsMatch(s,skip,RegexOptions.IgnoreCase))continue;
            var value=Regex.Match(s,span,RegexOptions.IgnoreCase).Groups["v"];
            if(!value.Success||s.Length-value.Length<6)continue;
            string masked=s.Remove(value.Index,value.Length).Insert(value.Index,"____");
            if(masked.Contains(value.Value,StringComparison.OrdinalIgnoreCase))continue;
            bool zh=Regex.IsMatch(s,@"[\u4e00-\u9fff]");
            string prompt=zh?"请补全我之前说过的这句话，只回答空缺内容。\n":"Fill in the blank from my earlier message. Return only the missing text.\n";
            pool.Add((masked,Obj(new{category="原文填空",after=Math.Min(h.Length,i+1+Math.Max(1,h.Length/4)),
                evidence=new[]{i+1},text=prompt+masked,expected=new[]{value.Value}})));
        }
        return pool.GroupBy(x=>x.prompt,StringComparer.OrdinalIgnoreCase).Where(g=>g.Count()==1).Select(g=>g.First().question).ToArray();
    }
}
