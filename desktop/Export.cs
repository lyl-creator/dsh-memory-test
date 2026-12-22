using static Dsh.Report;

namespace Dsh;

internal static class Export
{
    static readonly UTF8Encoding Utf8Bom = new(true);

    static string CsvCell(string? value)
    {
        var s = value ?? "";
        return s.IndexOfAny([',', '"', '\r', '\n']) >= 0 ? "\"" + s.Replace("\"", "\"\"") + "\"" : s;
    }

    static string CsvLine(IEnumerable<string?> cells) => string.Join(",", cells.Select(CsvCell));

    static string MdCell(string? value) => (value ?? "").Replace("\r", "").Replace("\n", " / ").Replace("|", "\\|");

    static void WriteAtomic(string path, string content)
    {
        var tmp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            File.WriteAllText(tmp, content, Utf8Bom);
            File.Move(tmp, path, true);
        }
        finally { if (File.Exists(tmp)) File.Delete(tmp); }
    }

    public static Task Write(string folder, JsonNode s, JsonNode d, JsonObject[] cases) => Task.Run(() =>
    {
        Directory.CreateDirectory(folder);

        // 1. metrics.csv (overview matrix + all sections)
        var metricsLines = new List<string> { CsvLine(["分区", "表头/指标", "内容"]) };
        var md = new StringBuilder();
        md.AppendLine("# " + d.Str("title"));
        md.AppendLine();
        md.AppendLine($"- 时间：{s.DisplayTime()}");
        md.AppendLine($"- 模型：{s.Join("models")}");
        if (s.Str("experiment") != "") md.AppendLine($"- 批次：{s.Str("experiment")}");
        md.AppendLine($"- 回放：{d.Str("replay")}    Harness：{s.Str("harnessVersion", "未记录")}");
        md.AppendLine($"- 汇总：{Counts(s)}");
        md.AppendLine();

        void AppendTable(string title, string[][] rows)
        {
            if (rows.Length == 0) return;
            metricsLines.Add(CsvLine([title, "HEADER", string.Join(" | ", rows[0])]));
            foreach (var row in rows.Skip(1))
                metricsLines.Add(CsvLine([title, row[0], string.Join(" | ", row.Skip(1).Select(x => x.Replace("\n", " ")))]));

            md.AppendLine("## " + title);
            md.AppendLine();
            md.AppendLine("| " + string.Join(" | ", rows[0].Select(MdCell)) + " |");
            md.AppendLine("| " + string.Join(" | ", rows[0].Select(_ => "---")) + " |");
            foreach (var row in rows.Skip(1))
                md.AppendLine("| " + string.Join(" | ", row.Select(MdCell)) + " |");
            md.AppendLine();
        }

        AppendTable("效果与成本", Matrix(d, 0));
        for (int tab = 0; tab <= 3; tab++)
            foreach (var (title, rows) in Sections(s, tab))
                if (rows.Length > 1) AppendTable(title, rows);
        WriteAtomic(Path.Combine(folder, "metrics.csv"), string.Join("\r\n", metricsLines) + "\r\n");

        // 2. decay.csv
        var decayRows = s.Rows("decay");
        var groupIds = decayRows.Length > 0
            ? decayRows[0].Rows("scores").Select(x => x.Str("id")).ToArray()
            : s.Rows("groups").Select(x => x.Str("id")).ToArray();
        var decayLines = new List<string>
        {
            CsvLine(new[] { "distance", "planned", "judged" }.Concat(groupIds.Select(id => id + "_accuracy")))
        };
        foreach (var p in decayRows)
        {
            var scores = p.Rows("scores").ToDictionary(x => x.Str("id"), x => x["accuracy"]?.ToString() ?? "");
            decayLines.Add(CsvLine(new[] { p.Str("distance"), p.Str("planned"), p.Str("n") }
                .Concat(groupIds.Select(id => scores.GetValueOrDefault(id, "")))));
        }
        WriteAtomic(Path.Combine(folder, "decay.csv"), string.Join("\r\n", decayLines) + "\r\n");

        // 3. judgements.csv
        var jLines = new List<string>
        {
            CsvLine([
                "variant", "caseId", "repetition", "category", "turn", "recentDistance",
                "afterCompaction", "compactedEvidence", "decision", "correct", "stale", "refused",
                "attribution", "ttftMs", "turnMs", "inputTokens", "outputTokens",
                "searched", "candidateRecall", "reciprocalRank", "preRerankMrr", "injectionRecall", "injectedBytes",
                "question", "answer", "expected", "reason"
            ])
        };
        foreach (var q in cases)
        {
            var t = q["timing"];
            var tok = q["tokens"];
            var p = q["probe"];
            jLines.Add(CsvLine([
                q.Str("variant"), q.Str("caseId"), q.Str("repetition", "1"), q.Str("category"), q.Str("turn"),
                q.Str("recentDistance"), q["afterCompaction"]?.ToString() ?? "", q.Str("compactedEvidence"),
                q["judgement"].Str("decision", q.Str("decision")),
                q["correct"]?.ToString() ?? "", q["stale"]?.ToString() ?? "", q["refused"]?.ToString() ?? "",
                Attribution(q),
                t?["ttftMs"]?.ToString() ?? "", t?["turnMs"]?.ToString() ?? "",
                tok?["input"]?.ToString() ?? "", tok?["output"]?.ToString() ?? "",
                p?["searched"]?.ToString() ?? "", p?["candidateRecall"]?.ToString() ?? "",
                p?["reciprocalRank"]?.ToString() ?? "", p?["preRerankMrr"]?.ToString() ?? "",
                p?["injectionRecall"]?.ToString() ?? "", p?["injectedBytes"]?.ToString() ?? "",
                q.Str("question"), q.Str("answer"), q.Join("expected"), Reason(q)
            ]));
        }
        WriteAtomic(Path.Combine(folder, "judgements.csv"), string.Join("\r\n", jLines) + "\r\n");

        // 4. summary-tables.md
        WriteAtomic(Path.Combine(folder, "summary-tables.md"), md.ToString());
    });
}
