namespace Dsh;

internal sealed partial class Engine
{
    static void Decide(JsonObject r, string decision, string method, string reason)
    {
        r["correct"] = decision == "correct" || decision == "refused" && r.Flag("abstentionExpected");
        r["refused"] = decision == "refused"; r["stale"] = decision == "stale"; r["decision"] = decision;
        r["judgement"] = Obj(new { decision, method, reason });
    }
    static string Clean(string s) => Regex.Replace(s.Normalize(NormalizationForm.FormKC).Trim(), @"\*\*([^*\n]+)\*\*|\x60([^\x60\n]+)\x60", "$1$2").Trim('"', '“', '”', '「', '」', '『', '』', '。', '.', '!', ' ');
    static string Normal(string s) => Regex.Replace(Clean(s).ToLowerInvariant(), @"\s+", "");
    static string Fact(string s)
    {
        var value = Normal(s);
        if (!Regex.IsMatch(value, @"^[一二三四五六七八九十百千\d]+(?:月[一二三四五六七八九十\d]+[号日]?|分钟|小时|个月|元|步|斤|楼|勺|年|天|号|岁)$")) return value;
        value = Regex.Replace(value, @"[一二三四五六七八九十百千]+", m =>
        {
            if (!Regex.IsMatch(m.Value, @"^(?:十[一二三四五六七八九]?|[一二三四五六七八九](?:千|百|十[一二三四五六七八九]?)?)$")) return m.Value;
            int n = 0, digit = 0;
            foreach (var ch in m.Value)
            {
                int scale = ch switch { '十' => 10, '百' => 100, '千' => 1000, _ => 0 };
                if (scale == 0) digit = "零一二三四五六七八九".IndexOf(ch);
                else { n += Math.Max(1, digit) * scale; digit = 0; }
            }
            return (n + digit).ToString();
        });
        return Regex.Replace(value, @"^(\d+)月(\d+)[号日]?$", "$1月$2日");
    }
    static string? Scalar(string s)
    {
        var m = Regex.Match(Normal(s), @"^(人民币|¥)?(-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?)(人民币元|元|%|kg|千克|克|米|美元|小时|分钟|天)?$");
        if (!m.Success || !decimal.TryParse(m.Groups[2].Value, System.Globalization.NumberStyles.Number, System.Globalization.CultureInfo.InvariantCulture, out var number)) return null;
        var unit = m.Groups[3].Value;
        return number.ToString("G29") + "/" + (m.Groups[1].Success || unit == "人民币元" ? "元" : unit);
    }
    static bool Refusal(string s) => Regex.IsMatch(Clean(s), @"^(?:目前|暂时|仍然)?(?:未知|不知道|不确定|不清楚|无法(?:确定|确认|判断|得知|回答)|不能(?:确定|判断)|未提供|没有(?:提到|提供|足够信息)|没有说明|信息不足|证据不足|unknown|not provided|not enough information|insufficient information|cannot determine|i (?:don't|do not) know)$", RegexOptions.IgnoreCase);
    internal static void LocalGrade(JsonObject r)
    {
        string answer = r.Str("answer").Trim(), clean = Clean(answer), mode = r.Str("scoring");
        var expected = r["expected"]?.AsArray().Select(x => x!.ToString()).ToArray() ?? [];
        void Rule(string decision, string why) => Decide(r, decision, "rules", why);
        if (r.Str("status") != "ok" || answer == "" || expected.Length == 0) { Rule("unavailable", r.Str("error", "没有可评分的回答。")); return; }
        if (mode is "code" or "choice" or "opening" or "verbatim")
        {
            bool ok = mode switch
            {
                "code" => expected.Any(x => x.Equals(clean, StringComparison.OrdinalIgnoreCase)),
                "choice" => Regex.IsMatch(clean, @"^(?:\([a-d]\)|[a-d])$", RegexOptions.IgnoreCase) && expected.Contains("(" + clean.ToLowerInvariant().Trim('(', ')') + ")"),
                "opening" => expected.Contains(Regex.Replace(answer, @"\s+", " ")),
                _ => expected.Any(x => x.Trim() == answer)
            };
            Decide(r, ok ? "correct" : mode == "verbatim" && Refusal(answer) ? "refused" : "incorrect", mode, ok ? "与要求的答案匹配。" : "未准确返回指定内容。"); return;
        }
        string Normalize(string text) => r["paperOrigin"] != null ? Fact(text) : Normal(text);
        if (expected.Any(x => Normalize(x) == Normalize(answer))) { Rule(r.Flag("abstentionExpected") ? "refused" : "correct", "与参考答案一致。"); return; }
        if (Refusal(answer)) { Rule("refused", "回答明确表示信息不足。"); return; }
        var stale = r["staleValues"]?.AsArray().Select(v => v!.ToString()).ToArray() ?? [];
        if (r.Flag("testsStale") && stale.Any(x => Normalize(x) == Normalize(answer))) { Rule("stale", "回答采用了已失效的值。"); return; }
        if (!r.Flag("abstentionExpected"))
        {
            var number = Scalar(Regex.Replace(clean, @"^(?:答案|答|预算|端口号?|金额|当前预算)(?:是|为|:)\s*", ""));
            if (number != null)
            {
                if (expected.Any(x => Scalar(x) == number)) { Rule("correct", "数值与单位匹配。"); return; }
                if (r.Flag("testsStale") && stale.Any(x => Scalar(x) == number)) { Rule("stale", "回答采用了旧值。"); return; }
                if (expected.All(x => Scalar(x)?.Split('/')[1] == number.Split('/')[1])) { Rule("incorrect", "数值不符合参考答案。"); return; }
            }
        }
        Rule("review", "需要语义裁判确认。");
    }
    void Grade(Client client, string dir, List<JsonObject> rows, string judge, HashSet<string> models)
    {
        foreach (var r in rows) LocalGrade(r);
        var pending = rows.Where(x => x.Str("decision") == "review").ToArray();
        var rubric = File.ReadAllText(Eval("rubric.txt")).Trim();
        string? disabled = null;
        var providers = models.Select(s => s.Split('/')[0]).Distinct().ToArray();
        var pair = judge.Split('/', 2); var model = pair.Last(); var provider = pair.Length == 2 ? pair[0] : providers.FirstOrDefault();
        if (judge != "" && (models.Count == 0 || pair.Length == 1 && providers.Length != 1 || models.Any(m => m.Split('/', 2).Last().Equals(model, StringComparison.OrdinalIgnoreCase))))
            disabled = "无法确认独立裁判或裁判与被测模型相同，请更换后重评。";
        for (int i = 0; i < pending.Length; i++)
        {
            Progress("scoring", new[] { i, pending.Length });
            var r = pending[i];
            if (disabled != null) { Decide(r, "review", "none", disabled); continue; }
            try
            {
                var session = Create(client, dir, i + 1, "记忆评测 · 语义评分", judge == "" ? null : new { provider, model }, true);
                var prompt = rubric + "\n待评数据\n" + Json(new
                {
                    question = r["question"],
                    category = r["category"],
                    candidateAnswer = r["answer"],
                    acceptableAnswers = r["expected"],
                    expectedAbstention = r.Flag("abstentionExpected"),
                    staleValuesForCurrentState = r.Flag("testsStale") ? r["staleValues"] : new JsonArray(),
                    sourceEvidence = r["scoringEvidence"],
                    gradingCriteria = r["criteria"]
                });
                var result = client.Request(new { kind = "turn", session, prompt, compact = false, timeout_ms = 180000 });
                var calls = result.Rows("records").Where(x => x.Str("purpose") == "conversation").ToArray();
                if (result["error"] != null || calls.Length == 0 || judge != "" && calls.Any(x => x.Str("provider") != provider || x.Str("model") != model)) throw new Exception();
                var raw = Regex.Replace(result.Str("answer").Trim(), @"^\x60{3}(?:json)?\s*|\s*\x60{3}$", "");
                var j = JsonNode.Parse(raw)!.AsObject(); string d = j.Str("verdict"), reason = j.Str("reason").Trim();
                if (d is not ("correct" or "incorrect" or "stale" or "refused" or "review") || reason == "" || d == "stale" && !r.Flag("testsStale")) throw new JsonException();
                if (d == "correct" && r.Flag("abstentionExpected"))
                {
                    if (Regex.IsMatch(r.Str("answer"), @"未提供|没(?:有)?(?:说|提|确认)|不确定|无法确认|not provided|not specified", RegexOptions.IgnoreCase)) d = "refused";
                    else { d = "review"; reason = "裁判判为正确，但未确认明确拒答。" + reason; }
                }
                Decide(r, d, "semantic", reason);
                r["judgement"]!["judgeModel"] = Model(calls[0]); r["judgement"]!["judgeTokens"] = Tokens(calls)["total"]?.DeepClone();
            }
            catch (JsonException) { Decide(r, "review", "semantic", "裁判未返回有效的判定和理由。"); }
            catch { disabled = "裁判调用失败或实际模型不符，请检查模型设置后重评。"; Decide(r, "review", "none", disabled); }
        }
        Progress("scoring", new[] { pending.Length, pending.Length });
    }
}
