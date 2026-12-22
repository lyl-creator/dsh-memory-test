using SkiaSharp;
using static Dsh.Report;

namespace Dsh;

internal static class Pdf
{
    public static Task Write(string output, JsonNode s, JsonNode d, JsonNode sample) => Task.Run(() =>
    {
        string temporary = output + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var file = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write))
            using (var doc = SKDocument.CreatePdf(file))
            {
                using var face = SKTypeface.FromFamilyName("Microsoft YaHei") ?? SKFontManager.Default.MatchCharacter('汉');
                using var font = new SKFont(face, 10);
                using var ink = new SKPaint { IsAntialias = true };
                var accent = new SKColor(0, 90, 158); var muted = new SKColor(75, 92, 107); var dark = new SKColor(25, 42, 58);
                SKCanvas page = null!; int number = 0; float y = 0;
                void Text(string value, float x, float top, float size, SKColor color)
                {
                    ink.Color = color; font.Size = size;
                    page.DrawText(value, x, top, SKTextAlign.Left, font, ink);
                }
                void Next()
                {
                    if (number > 0) doc.EndPage();
                    page = doc.BeginPage(595, 842);
                    Text("DSH    /    记忆评测", 36, 32, 10, accent);
                    Text("DeepSeek Harness     ·     " + (++number).ToString("00"), 430, 32, 9, muted);
                    ink.Color = new SKColor(202, 213, 224); page.DrawRect(36, 43, 523, 1, ink);
                    y = 67;
                }
                void Space(float height) { if (y + height > 806) Next(); }
                IEnumerable<string> Lines(string value, float width, float size)
                {
                    font.Size = size;
                    foreach (var part in value.Replace("\r", "").Replace("\t", "    ").Split('\n'))
                    {
                        string line = "";
                        foreach (var rune in part.EnumerateRunes())
                        {
                            var next = line + rune;
                            if (line.Length > 0 && font.MeasureText(next) > width) { yield return line; line = ""; }
                            line += rune;
                        }
                        yield return line;
                    }
                }
                void Paragraph(string value, float size = 10, SKColor? color = null)
                {
                    foreach (string line in Lines(value, 521, size))
                    {
                        Space(size + 6); Text(line, 36, y, size, color ?? dark); y += size + 6;
                    }
                }
                void Heading(string text) { Space(74); y += 10; Paragraph(text, 13, accent); y += 3; }
                void DrawTable(string[][] rows)
                {
                    float width = 523f / rows[0].Length;
                    void Row(string[] cells, bool head)
                    {
                        var lines = cells.Select(c => Lines(c, width - 9, 9).ToArray()).ToArray();
                        float height = lines.Max(col => col.Length) * 13 + 8;
                        if (y + height > 806) { Next(); if (!head) Row(rows[0], true); }
                        ink.Color = head ? new SKColor(224, 237, 248) : new SKColor(246, 248, 250);
                        page.DrawRect(36, y - 10, 523, height - 1, ink);
                        for (int col = 0; col < lines.Length; col++)
                            for (int i = 0; i < lines[col].Length; i++) Text(lines[col][i], 40 + col * width, y + 3 + i * 13, 9, head ? accent : dark);
                        y += height;
                    }
                    for (int i = 0; i < rows.Length; i++) Row(rows[i], i == 0);
                    y += 6;
                }
                Next();
                Paragraph(d.Str("title"), 18);
                Paragraph(s.DisplayTime() + "    " + s.Join("models") + "    " + s.Str("experiment"), 10, muted);
                Paragraph(d.Str("replay") + "    Harness " + s.Str("harnessVersion"), 10, muted);
                if (d.Str("warning") != "") Paragraph(d.Str("warning"), 11, new SKColor(159, 69, 0));
                Heading("效果与成本"); Paragraph(Counts(s)); y += 6;
                DrawTable(Matrix(d, 0));
                Paragraph("差值按双方有数据的样本配对，答对率差值仅取双方已判的同题。未采集显示 —。", 9, muted);
                Paragraph(d.Str("coverage"), 9, muted);
                var distances = d.Rows("bands"); if (distances.Length == 0) distances = s.Rows("decay");
                if (distances.Length > 0)
                {
                    Heading("记忆距离与答对率");
                    DrawTable(distances.Select(p => new[] { p["lo"] == null ? p.Str("distance") : p.Str("lo") + "–" + p.Str("hi"), p.Str("n") + " / " + p.Str("planned") }
                        .Concat(p.Rows("scores").Select(q => Format(q["accuracy"], "ratio"))).ToArray()).Prepend(new[] { "距离（轮）", "已判 / 计划" }
                        .Concat(distances[0].Rows("scores").Select(q => Group(q.Str("id")))).ToArray()).ToArray());
                }
                for (int tab = 0; tab <= 3; tab++)
                {
                    foreach (var (name, rows) in Sections(s, tab))
                    {
                        if (rows.Length < 2) continue;
                        Heading(name); DrawTable(rows);
                    }
                }
                var answers = sample.Rows("items");
                if (answers.Length > 0)
                {
                    Next(); Heading($"逐题判定   ·   展示 {answers.Length} / {sample.Num("total")} 条回答");
                    foreach (var q in answers)
                    {
                        Space(104); y += 8;
                        Paragraph($"{Group(q.Str("variant"))}    {q.Str("caseId")}    第 {q.Str("turn")} 轮    {Verdict(q)}", 10, accent);
                        Paragraph(q.Str("question")); Paragraph("模型回答    " + q.Str("answer", "—"));
                        Paragraph("参考答案    " + q.Join("expected")); Paragraph(Evidence(q), 9, muted);
                        Paragraph("判定依据    " + Reason(q), 9, muted);
                    }
                }
                doc.EndPage(); doc.Close(); file.Flush();
            }
            if (new FileInfo(temporary).Length < 500) throw new IOException("未能生成完整报告。");
            File.Move(temporary, output, true);
        }
        finally { File.Delete(temporary); }
    });
}
