using System.Globalization;
using Windows.UI;

namespace Dsh;

internal static class Report
{
    public static readonly string[] Focus = ["cost", "quality", "review", "plugin"];
    public static string Format(JsonNode? n, string unit = "", bool diff = false)
    {
        if (n == null) return "—";
        if (!double.TryParse(n.ToString(), NumberStyles.Float, CultureInfo.InvariantCulture, out double x)) return n.ToString();
        var sign = diff && x > 0 ? "+" : "";
        return sign + (unit switch
        {
            "ratio" => (x * 100).ToString("0.##") + (diff ? " 个百分点" : "%"),
            "ms" => x.ToString("#,0.##") + " ms",
            _ => x.ToString("#,0.##")
        });
    }
    public static string[][] Matrix(JsonNode d, int index, int selected = 0)
    {
        var labels = d["labels"]!.AsArray().Select(x => x!.ToString()).ToArray();
        var cols = Enumerable.Range(0, labels.Length).Where(i => selected == 0 || i == selected - 1).ToArray();
        var diffs = selected == 0 ? d["comparisons"]!.AsArray().Select(x => x!.ToString()).ToArray() : [];
        var rows = new List<string[]> { new[] { "指标" }.Concat(cols.Select(i => labels[i])).Concat(diffs).ToArray() };
        foreach (var metric in d["views"].Rows(Focus[index]))
        {
            string Cell(JsonNode? v, bool delta)
            {
                if (v is not JsonArray a || a.Count == 0 || a[0] == null) return "—";
                var sample = a.Count > 1 && a[1] != null ? "\n" + a[1] + (delta ? " 对" : metric.Str("sample")) : "";
                return Format(a[0], metric.Str("unit"), delta) + sample;
            }
            rows.Add(new[] { metric.Str("title") }.Concat(cols.Select(i => Cell(metric["values"]![i], false)))
                .Concat(diffs.Select((_, i) => Cell(metric["changes"]![i], true))).ToArray());
        }
        return rows.ToArray();
    }

    static SolidColorBrush? tableHeadBrush, tableOddBrush, tableEvenBrush;
    static SolidColorBrush TableHeadBrush => tableHeadBrush ??= new(Color.FromArgb(32, 130, 146, 158));
    static SolidColorBrush TableOddBrush => tableOddBrush ??= new(Color.FromArgb(8, 130, 146, 158));
    static SolidColorBrush TableEvenBrush => tableEvenBrush ??= new(Color.FromArgb(16, 130, 146, 158));

    public static FrameworkElement Table(IEnumerable<string[]> rows, bool highlight = false)
    {
        var g = new Grid { Margin = new(0, 0, 0, 8) };
        int row = 0;
        foreach (var values in rows)
        {
            if (row == 0)
                foreach (var v in values)
                    g.ColumnDefinitions.Add(new() { Width = new GridLength(v == "指标" ? 1.25 : 1, GridUnitType.Star), MinWidth = v == "指标" ? 116 : 92 });
            g.RowDefinitions.Add(new() { Height = GridLength.Auto });
            var background = row == 0 ? TableHeadBrush : row % 2 == 1 ? TableOddBrush : TableEvenBrush;
            for (int col = 0; col < values.Length; col++)
            {
                var cell = values[col].Split('\n');
                var main = Txt(cell[0], row == 0 ? 12 : highlight ? 15 : 14, row == 0 || highlight && col > 0);
                main.TextAlignment = col == 0 ? TextAlignment.Left : TextAlignment.Right;
                UIElement child;
                if (cell.Length == 1)
                {
                    child = main;
                }
                else
                {
                    var body = Col(main);
                    foreach (var line in cell.Skip(1))
                    {
                        var sub = Note(line);
                        sub.TextAlignment = main.TextAlignment;
                        sub.Margin = new(0);
                        body.Children.Add(sub);
                    }
                    child = body;
                }
                var b = new Border { Child = child, Padding = new(10, 6, 10, 6), Background = background };
                Grid.SetColumn(b, col);
                Grid.SetRow(b, row);
                g.Children.Add(b);
            }
            row++;
        }
        return new Border
        {
            Child = Scroll(g, horizontal: true),
            CornerRadius = new(6),
            BorderThickness = new(1),
            BorderBrush = (Brush)Application.Current.Resources["CardStrokeColorDefaultBrush"],
            Margin = new(0, 4, 0, 6)
        };
    }

    public static string Verdict(JsonNode q) => q.Str("decision") switch
    {
        "correct" => "正确",
        "stale" => "过期值误用",
        "incorrect" => "错误",
        "unavailable" => "无有效回答",
        "review" => "待复核",
        "refused" => q.Flag("correct") ? "正确拒答" : "误拒答",
        _ => q.Str("decision", "—")
    };

    public static string Evidence(JsonNode q)
    {
        var turns = q.Rows("evidence").Where(e => e["turn"] != null).Select(e => e.Num("turn")).ToArray();
        var distance = q.Str("recentDistance", turns.Length > 0 && q["turn"] != null ? (q.Num("turn") - turns.Max()).ToString() : "—");
        return q.Flag("evidenceUnlocated") ? "证据未定位" : $"证据轮次  {(turns.Length == 0 ? "—" : string.Join("、", turns))}    已压缩 {q.Str("compactedEvidence", "—")} / {turns.Length}    记忆距离 {distance} 轮";
    }

    public static string Attribution(JsonNode q)
    {
        if (!q.Flag("needsMemory") || q["probe"] is not JsonObject p) return "";
        string d = q["judgement"].Str("decision", q.Str("decision"));
        if (d is not ("incorrect" or "stale" or "refused") || q.Flag("correct")) return "";
        static double? NumOpt(JsonNode n, string key) =>
            double.TryParse(n.Str(key), NumberStyles.Float, CultureInfo.InvariantCulture, out var v) ? v : null;
        if (p["searched"] != null && !p.Flag("searched")) return "门控漏检";
        if (p.Flag("searched") && NumOpt(p, "candidateRecall") == 0) return "候选未命中";
        if (NumOpt(p, "candidateRecall") > 0 && NumOpt(p, "injectionRecall") == 0) return "召回未注入";
        if (NumOpt(p, "injectionRecall") > 0) return "注入后答错";
        return "";
    }

    public static string ProbeSummary(JsonNode q)
    {
        if (q["probe"] is not JsonObject p) return "";
        var parts = new List<string>();
        if (p["searched"] != null) parts.Add("检索  " + (p.Flag("searched") ? "已触发" : "未触发"));
        if (p.Flag("searchFailed")) parts.Add("检索异常");
        if (p["candidateRecall"] != null) parts.Add("候选 Recall  " + Format(p["candidateRecall"], "ratio"));
        if (p["reciprocalRank"] != null) parts.Add("MRR  " + Format(p["reciprocalRank"]));
        if (p["preRerankMrr"] != null) parts.Add("重排前 MRR  " + Format(p["preRerankMrr"]));
        if (p["injectionRecall"] != null) parts.Add("注入覆盖  " + Format(p["injectionRecall"], "ratio"));
        if (p["injectedBytes"] != null) parts.Add("注入  " + Format(p["injectedBytes"]) + " B");
        var attr = Attribution(q);
        if (attr != "") parts.Add("归因  " + attr);
        return string.Join("    ", parts);
    }

    public static string Reason(JsonNode q) => q.Str("error", q["judgement"].Str("reason", q["judgement"].Str("method", Verdict(q))));

    public static string Counts(JsonNode s)
    {
        var gs = s.Rows("groups");
        int total = gs.Sum(g => g.Num("runs")), valid = gs.Sum(g => g.Num("valid")), review = gs.Sum(g => g.Num("reviewQuestions"));
        int judged = gs.Sum(g => g.Num("judgedQuestions", g.Num("valid") - g.Num("reviewQuestions")));
        string wrong = gs.All(g => g["correctQuestions"] != null) ? (judged - gs.Sum(g => g.Num("correctQuestions"))).ToString() : "—";
        return $"{judged} / {total} 已判     {wrong} 答错     {review} 待复核     {total - valid} 无有效回答";
    }

    public static IEnumerable<(string title, string[][] rows)> Sections(JsonNode s, int view)
    {
        var gs = s.Rows("groups");
        static string Value(JsonNode n, string key)
        {
            var keys = key.Split(':'); JsonNode? item = n;
            foreach (var k in keys[0].Split('.')) item = item?[k];
            return Format(item, keys.Length > 1 ? keys[1] : "");
        }
        string[][] GridData(string heading, string fields, JsonObject[]? source = null, string? sub = null)
        {
            var result = new List<string[]> { heading.Split('|') };
            foreach (var g in source ?? gs)
            {
                foreach (var line in sub == null ? new[] { g } : g.Rows(sub))
                {
                    var row = fields.Split(' ').Select(k => k switch
                    {
                        "id" => Group(g.Str(k)),
                        "pair" => Group(g.Str("candidate")) + " − " + Group(g.Str("baseline")),
                        "compacted" => line.Flag(k) ? "有压缩" : "无压缩",
                        _ => Value(line, k)
                    });
                    result.Add(row.ToArray());
                }
            }
            return result.ToArray();
        }
        if (view == 0)
        {
            yield return ("各组答题情况", GridData("组别|已判|计划|待复核|已判答对率|记忆题|证据全压缩", "id judgedQuestions runs reviewQuestions judgedAccuracy:ratio memoryQuestions coveredQuestions"));
        }
        if (view == 1)
        {
            yield return ("判分与记忆保持", GridData("组别|已判答对率|压缩后题数|压缩后答对率|全压缩后答对率|过期值误用率", "id judgedAccuracy:ratio compressedQuestions compressedAccuracy:ratio coveredAccuracy:ratio staleRate:ratio"));
            yield return ("拒答情况", GridData("组别|应拒答|正确拒答|误拒答|待复核|跳过题数", "id abstentionQuestions correctRefusals unexpectedRefusals reviewQuestions skippedQuestions"));
            yield return ("题型", GridData("组别|题型|题数|答对率|压缩后题数|压缩后答对率", "id category n accuracy:ratio compressedN compressedAccuracy:ratio", sub: "categories"));
            yield return ("试题来源", GridData("组别|来源|已判|计划|答对率|全压缩题数|全压缩后答对率", "id origin judged planned accuracy:ratio covered coveredAccuracy:ratio", sub: "paperBreakdown"));
            yield return ("干扰轮次", GridData("组别|追加轮数|题数|答对率", "id distance n accuracy:ratio", sub: "controlledRetention"));
            yield return ("配对变化", GridData("对照|题对|错变对|对变错|压缩题对|压缩后错变对|压缩后对变错", "pair pairs fixed regressed compressedPairs compressedFixed compressedRegressed", s.Rows("pairs")));
        }
        if (view == 2)
        {
            yield return ("评分轮延迟", GridData("组别|首字 p50|首字 p95|整轮 p50|整轮 p95", "id ttft.p50:ms ttft.p95:ms turn.p50:ms turn.p95:ms"));
            yield return ("Token 用量", GridData("组别|平均输入|平均输出|平均总用量|完整会话|缓存命中率|命中 Token|输入 Token", "id averageInputTokens averageOutputTokens averageTokens completeUsage cacheHitRate:ratio cache.read cache.input"));
            yield return ("压缩触发", GridData("组别|窗口|检查轮数|轮前估算峰值|达到额外阈值|压缩次数|压缩后题数", "id replay.contextWindow replay.pressure.checks replay.pressure.peak replay.pressure.triggers replay.compactionCount compressedQuestions"));
            yield return ("逐轮延迟与压缩", GridData("组别|轮次状态|轮数|首字 p50|整轮 p50|平均输入|输入峰值|辅助调用", "id compacted turns ttft.p50:ms turn.p50:ms averageInputTokens peakConversationInputTokens auxiliaryCalls", sub: "byCompaction", source: gs.Select(g => new JsonObject { ["id"] = g.Str("id"), ["byCompaction"] = g["replay"]?["byCompaction"]?.DeepClone() }).ToArray()));
            yield return ("同题延迟与用量", GridData("对照|首字配对|首字 p50 差|整轮 p50 差|用量配对|Token 节省率", "pair ttft.n ttft.p50DeltaMs:ms turn.p50DeltaMs:ms tokenPairs tokenSavings:ratio", s.Rows("pairs")));
        }
        if (view == 3)
        {
            yield return ("召回与注入", GridData("组别|观测题|Recall@K|MRR@K|注入覆盖率|平均注入字节", "id retrievalQuestions candidateRecall:ratio reciprocalRank injectionRecall:ratio injectedBytes"));
            yield return ("门控", GridData("组别|已观测|漏检率|误检率|异常", "id gateObserved gateFalseNegative:ratio gateFalsePositive:ratio gateErrors"));
            if (gs.Any(g => g["failureAttribution"].Num("observed") > 0))
                yield return ("错误归因（记忆错题）", GridData("组别|已观测错题|门控漏检|候选未命中|召回未注入|注入后答错", "id failureAttribution.observed failureAttribution.gateMiss failureAttribution.retrievalMiss failureAttribution.injectionMiss failureAttribution.answerError"));
            if (gs.Any(g => g["replay"]?["hashLookup"].Num("n") > 0 || g["replay"]?["rerank"].Num("n") > 0 || g["preRerankMrr"] != null))
                yield return ("哈希粗排与重排序", GridData("组别|粗排 p50|粗排 p95|重排 p50|重排 p95|重排前 MRR|重排后 MRR|MRR 提升", "id replay.hashLookup.p50:ms replay.hashLookup.p95:ms replay.rerank.p50:ms replay.rerank.p95:ms preRerankMrr reciprocalRank rerankMrrGain"));
            string[] lifeKeys = ["inserted", "updated", "evicted", "deleted", "entities", "intents", "slots"];
            if (gs.Any(g => g["replay"]?["lifecycle"] is JsonObject lc && lifeKeys.Any(k => lc[k] != null)))
                yield return ("记忆写入更新与淘汰", GridData("组别|新增|更新|淘汰|删除|实体|意图|槽位", "id replay.lifecycle.inserted replay.lifecycle.updated replay.lifecycle.evicted replay.lifecycle.deleted replay.lifecycle.entities replay.lifecycle.intents replay.lifecycle.slots"));
            if (gs.Any(g => g["replay"]?["incrementalCompression"].Num("events") > 0))
                yield return ("增量记忆压缩", GridData("组别|压缩次数|耗时 p50|耗时 p95|平均压缩率|合并条数", "id replay.incrementalCompression.events replay.incrementalCompression.elapsed.p50:ms replay.incrementalCompression.elapsed.p95:ms replay.incrementalCompression.avgReductionRate:ratio replay.incrementalCompression.mergedFacts"));
            foreach (var p in new[] { "p50", "p95" })
                yield return ("事件与阶段耗时 · " + p, GridData("组别|召回事件|写入事件|检索|规则抽取|模型抽取|写入|压缩", "id replay.recallEvents replay.writeEvents " + string.Join(" ", new[] { "lookup", "ruleExtraction", "modelExtraction", "write", "compaction" }.Select(k => $"replay.{k}.{p}:ms"))));
            yield return ("等规模索引 · 字节", GridData("记忆条数|配对轮数|浮点编码|DSH 编码|节省率|浮点数据库|DSH 数据库", "facts pairs floatCodeBytes dshCodeBytes codeSavings:ratio floatDatabaseBytes dshDatabaseBytes", s["matchedIndex"].Rows("sizes")));
            yield return ("等规模检索", GridData("扫描条数|配对轮数|浮点 p50|浮点 p95|DSH p50|DSH p95", "facts pairs float.p50:ms float.p95:ms dsh.p50:ms dsh.p95:ms", s["matchedIndex"].Rows("searches")));
        }
    }
}
