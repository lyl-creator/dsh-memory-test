using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Shapes;
using Windows.Foundation;
using Windows.UI;
using Path = System.IO.Path;
using static Dsh.Report;

namespace Dsh;

internal sealed partial class Workbench
{
    JsonNode? lastSummary;

    void ShowResults(JsonObject runData)
    {
        var s = lastSummary = runData["summary"];
        var d = runData["display"];
        string id = runData.Str("id");
        var back = Act("新建评测", Home);
        if (s == null || d == null)
        {
            var errors = CopyText(runData.Str("log", "没有完整的评测报告。"));
            workspace.Content = Layout(Line(Txt(State(runData.Str("status")), 21, true), back), Scroll(errors));
            return;
        }
        var save = Btn(this, "导出 PDF", () => ExportPdf(id, s, d), true);
        var exportData = Btn(this, "导出数据", () => ExportData(id, s, d));
        var compare = Btn(this, "合并对照", async () =>
        {
            if (active || preparing) return;
            preparing = true;
            Locked();
            try { var m = await engine.Call("compare-web", new { id }); await ReadRun(m.Str("id")); }
            finally { preparing = false; Locked(); }
        });
        var rescore = Btn(this, "重新评分", () => Run(true));
        bool single = s["webSources"] == null && s.Str("mode") == "web";
        rescore.Visible(single);
        compare.Visible(single && runData.Str("status") == "completed");

        var detail = Note(s.Join("models") + "   ·   " + s.DisplayTime() + "   ·   " + d.Str("replay") + "   " + s.Str("experiment"));
        var archiveState = runData["archive"];
        var archived = archiveState == null ? "" : archiveState.Flag("failed") ? "    归档未完成" : $"    已归档 {archiveState.Str("archived")}/{archiveState.Str("total")} 个会话";
        var heading = Txt(d.Str("title"), 21, true);
        ToolTipService.SetToolTip(heading, heading.Text);
        heading.TextTrimming = TextTrimming.CharacterEllipsis;
        var actions = Col(detail, Row(compare, rescore, save, exportData, Act("打开目录", () => Launch(runData.Str("output")))));
        var toggle = Act("详情与导出", () => actions.Visible(!actions.Visibility.Equals(Visibility.Visible)));
        var bar = new SelectorBar { Margin = new(0, 6, 0, 4) };
        var tabHost = new Grid();
        var tabViews = new List<(SelectorBarItem Item, UIElement View, Action? OnShow)>();
        var gsSummary = s.Rows("groups");
        int reviewCount = gsSummary.Sum(g => g.Num("reviewQuestions"));
        int judgedCount = gsSummary.Sum(g => g.Num("judgedQuestions", g.Num("valid") - g.Num("reviewQuestions")));
        int wrongCount = gsSummary.All(g => g["correctQuestions"] != null) ? Math.Max(0, judgedCount - gsSummary.Sum(g => g.Num("correctQuestions"))) : 0;

        Action<int>? jumpJudgements = null;
        var summaryRow = Row(Note(Counts(s) + archived));
        if (wrongCount > 0)
        {
            var wrongBtn = Act($"查看错题 ({wrongCount})", () => jumpJudgements?.Invoke(2));
            wrongBtn.Padding = new(8, 2, 8, 2); wrongBtn.MinHeight = 26; wrongBtn.FontSize = 12;
            summaryRow.Children.Add(wrongBtn);
        }
        if (reviewCount > 0)
        {
            var reviewBtn = Act($"查看待复核 ({reviewCount})", () => jumpJudgements?.Invoke(6));
            reviewBtn.Padding = new(8, 2, 8, 2); reviewBtn.MinHeight = 26; reviewBtn.FontSize = 12;
            summaryRow.Children.Add(reviewBtn);
        }
        var top = Col(Line(heading, toggle, back), actions, summaryRow);
        var warning = d.Str("warning") + (runData.Str("status") == "failed" ? "    评测未完整结束。" : "");
        if (warning != "") top.Children.Add(Txt(warning, 14, true));

        void AddTab(string title, UIElement content, Action? onShow = null)
        {
            var item = new SelectorBarItem { Text = title };
            AutomationProperties.SetName(item, title);
            bar.Items.Add(item);
            content.Visible(false);
            PlayEntrance(content);
            tabHost.Children.Add(content);
            tabViews.Add((item, content, onShow));
        }

        var focus = Combo("效果与成本", "记忆保持", "判分复核", "插件观测");
        var filter = Combo(new[] { "全部组别" }.Concat(d["labels"]!.AsArray().Select(x => x!.ToString())).ToArray());
        filter.Visible(filter.Items.Count > 2);
        var matrix = Col();
        void Redraw()
        {
            matrix.Children.Clear();
            matrix.Children.Add(Table(Matrix(d, focus.SelectedIndex, filter.SelectedIndex), true));
        }
        focus.SelectionChanged += (_, _) => Redraw();
        filter.SelectionChanged += (_, _) => Redraw();
        Redraw();

        var main = Col(Row(focus, filter), matrix,
            Note("差值基于同题配对样本计算；未采集项显示 —"),
            Note(d.Str("coverage")));
        if (s.Rows("decay").Length > 0) main.Children.Add(Curve(s, d));

        void SectionsFor(StackPanel box, int index)
        {
            foreach (var (title, rows) in Sections(s, index)) if (rows.Length > 1)
            {
                var h = Txt(title, 16, true);
                h.Margin = new(0, 14, 0, 4);
                box.Children.Add(h);
                box.Children.Add(Table(rows));
            }
        }
        SectionsFor(main, 0);
        main.Children.Add(Disclosure("运行信息与路径",
            CopyText("Harness  " + s.Str("harnessVersion", "未记录") +
                "\n裁判模型  " + s.Str("judgeModel", "跟随被测模型") +
                "\n试卷  " + s["paper"].Str("id", "—") + "\n" + runData.Str("output"))));
        AddTab("概览", Scroll(main));

        var pane = Judgements(id, s, out var loadJudgements, out var filterDecision);
        bool judgementsLoaded = false;
        AddTab("逐题判定", pane, () =>
        {
            if (judgementsLoaded) return;
            judgementsLoaded = true;
            _ = Safe(this, loadJudgements);
        });
        jumpJudgements = decisionIndex =>
        {
            judgementsLoaded = true;
            bar.SelectedItem = tabViews[1].Item;
            filterDecision(decisionIndex);
        };

        int view = 0;
        foreach (var title in new[] { "回答质量", "延迟与用量", "召回与索引" })
        {
            var box = Col();
            int index = ++view;
            if (index == 3) box.Children.Add(Note("未采集项不计为零；仅在插件上报观测数据时展示检索与索引对比"));
            bool populated = false;
            AddTab(title, Scroll(box), () =>
            {
                if (populated) return;
                populated = true;
                SectionsFor(box, index);
            });
        }

        if (runData.Str("log") is { Length: > 0 } logText)
        {
            var logHost = new ContentControl();
            bool logLoaded = false;
            AddTab("日志", Scroll(logHost), () =>
            {
                if (logLoaded) return;
                logLoaded = true;
                logHost.Content = CopyText(logText);
            });
        }

        bar.SelectionChanged += (_, _) =>
        {
            var sel = bar.SelectedItem;
            foreach (var (item, content, onShow) in tabViews)
            {
                bool activeTab = ReferenceEquals(item, sel);
                content.Visible(activeTab);
                if (activeTab) onShow?.Invoke();
            }
        };
        bar.SelectedItem = tabViews[0].Item;

        var report = Layout(Col(top, bar), tabHost);
        bool? compact = null;
        report.SizeChanged += (_, e) =>
        {
            bool small = e.NewSize.Height < 360;
            if (small == compact) return;
            compact = small;
            heading.FontSize = small ? 17 : 23;
            heading.TextWrapping = small ? TextWrapping.NoWrap : TextWrapping.Wrap;
            toggle.Visible(small);
            actions.Visible(!small);
        };
        workspace.Content = report;
        PlayEntrance(report);
    }

    sealed class MemoryPlot : Canvas
    {
        static readonly Color[] seriesColors =
        [
            Colors.SteelBlue, Colors.DarkOrange, Colors.MediumSeaGreen, Colors.MediumPurple, Colors.IndianRed
        ];
        static int SeriesIndex(string id, int fallback) => id switch { "native" => 0, "float" => 1, "full" => 2, _ => fallback % seriesColors.Length };
        internal static SolidColorBrush SeriesBrush(string id, int fallback) => new(seriesColors[SeriesIndex(id, fallback)]);
        static readonly SolidColorBrush RuleBrush = new(Color.FromArgb(90, 128, 128, 128));
        readonly record struct PlotPoint(double X, double Y, int Style, int Previous, string Description);
        readonly List<PlotPoint> points = [];
        readonly List<(double X, string Label)> labels = [];

        public MemoryPlot()
        {
            Height = 235;
            Margin = new(0, 10, 0, 6);
            SizeChanged += (_, _) => Redraw();
        }

        public void SetSeries(JsonObject[] data)
        {
            points.Clear();
            labels.Clear();
            if (data.Length == 0) { Children.Clear(); return; }
            var previous = new Dictionary<string, int>();
            double min = data[0]["distance"]!.GetValue<double>(), max = data[^1]["distance"]!.GetValue<double>();
            foreach (var point in data)
            {
                double x = max == min ? .5 : (point["distance"]!.GetValue<double>() - min) / (max - min);
                string label = point["lo"] != null ? point.Str("lo") + "–" + point.Str("hi") : point.Str("distance");
                labels.Add((x, label));
                int j = 0;
                foreach (var score in point.Rows("scores"))
                {
                    string key = score.Str("id");
                    int style = SeriesIndex(key, j++);
                    if (score["accuracy"] == null) { previous.Remove(key); continue; }
                    double y = 12 + 180 * (1 - score["accuracy"]!.GetValue<double>());
                    int last = previous.GetValueOrDefault(key, -1);
                    previous[key] = points.Count;
                    points.Add(new(x, y, style, last, $"{Group(key)}   {label} 轮   {score.Str("correct")}/{point.Str("n")}"));
                }
            }
            Redraw();
        }

        void Redraw()
        {
            Children.Clear();
            double w = ActualWidth - 110;
            if (w < 30 || labels.Count == 0) return;

            for (int i = 0; i < 5; i++)
            {
                double y = 12 + i * 45;
                var cap = Note((100 - i * 25) + "%");
                cap.Margin = new(0);
                Canvas.SetLeft(cap, 2);
                Canvas.SetTop(cap, y - 9);
                Children.Add(cap);

                var rule = new Line { X1 = 54, Y1 = y, X2 = 54 + w, Y2 = y, Stroke = RuleBrush, StrokeThickness = 1 };
                Children.Add(rule);
            }

            double lastX = double.NegativeInfinity;
            for (int i = 0; i < labels.Count; i++)
            {
                var (x, label) = labels[i];
                if (x * w - lastX < 88 || (i > 0 && i < labels.Count - 1 && (1 - x) * w < 88)) continue;
                var cap = Note(label);
                cap.Margin = new(0);
                cap.Width = 76;
                cap.TextAlignment = TextAlignment.Center;
                Canvas.SetLeft(cap, 54 + x * w - 38);
                Canvas.SetTop(cap, 204);
                Children.Add(cap);
                lastX = x * w;
            }

            double r = Math.Clamp(w / Math.Max(1, labels.Count) * .32, 1.8, 4.5);
            for (int i = 0; i < points.Count; i++)
            {
                var p = points[i];
                var brush = new SolidColorBrush(seriesColors[p.Style]);
                if (p.Previous >= 0)
                {
                    var prev = points[p.Previous];
                    var seg = new Line
                    {
                        X1 = 54 + prev.X * w, Y1 = prev.Y,
                        X2 = 54 + p.X * w, Y2 = p.Y,
                        Stroke = brush,
                        StrokeThickness = 2.4
                    };
                    if (p.Style == 1) seg.StrokeDashArray = [4, 2];
                    else if (p.Style == 2) seg.StrokeDashArray = [1.5, 2];
                    Children.Add(seg);
                }
                var dot = new Ellipse { Width = r * 2, Height = r * 2, Fill = brush };
                ToolTipService.SetToolTip(dot, p.Description);
                Canvas.SetLeft(dot, 54 + p.X * w - r);
                Canvas.SetTop(dot, p.Y - r);
                Children.Add(dot);
            }
        }
    }

    static UIElement Curve(JsonNode s, JsonNode d)
    {
        var bands = d.Rows("bands");
        var raw = s.Rows("decay");
        var axis = Combo("按距离分段（轮）", "实际距离（轮）");
        axis.Visible(bands.Length > 0);
        var canvas = new MemoryPlot();
        var legend = Row();
        int k = 0;
        foreach (var score in raw[0].Rows("scores"))
        {
            var dot = Txt("  ● ", 16);
            dot.Foreground = MemoryPlot.SeriesBrush(score.Str("id"), k++);
            legend.Children.Add(dot);
            legend.Children.Add(Txt(Group(score.Str("id")) + "   ", 13));
        }
        var table = Col();
        bool expanded = false;
        JsonObject[] Series() => axis.SelectedIndex == 0 && bands.Length > 0 ? bands : raw;
        string Distance(JsonNode point) => point["lo"] != null ? point.Str("lo") + "–" + point.Str("hi") : point.Str("distance");
        void DataTable()
        {
            table.Children.Clear();
            if (!expanded) return;
            var rows = Series().Select(p => new[] { Distance(p), p.Str("n") + " / " + p.Str("planned") }
                .Concat(p.Rows("scores").Select(q => Format(q["accuracy"], "ratio"))).ToArray());
            table.Children.Add(Table(rows.Prepend(new[] { "距离（轮）", "已判 / 计划" }
                .Concat(raw[0].Rows("scores").Select(q => Group(q.Str("id")))).ToArray())));
        }
        var expand = Disclosure("各距离明细数据", table, changed: open => { expanded = open; DataTable(); });
        canvas.SetSeries(Series());
        axis.SelectionChanged += (_, _) => { canvas.SetSeries(Series()); DataTable(); };
        var heading = Txt(raw.Length > 1 ? "记忆准确率衰减" : "单距离结果（无衰减曲线）", 16, true);
        heading.Margin = new(0, 14, 0, 4);
        return Col(Line(heading, axis), legend, canvas, expand);
    }

    sealed record JudgementRow(string Variant, string Verdict, string Info, string Question, string Details, string Evidence, string Probe, string Timing);

    sealed class JudgementRowView : UserControl
    {
        readonly TextBlock variant, verdict, info, question, details, evidence, probe, timing;
        public JudgementRowView()
        {
            IsTabStop = false;
            var card = new Border
            {
                Style = AppStyle("CardBorderStyle"),
                Padding = new(16)
            };
            variant = Txt("", 15, true);
            verdict = Txt("", 15, true);
            info = Note();
            question = Txt("", 15, true);
            details = CopyText("");
            evidence = Note();
            probe = Note();
            timing = Note();
            card.Child = Col(Line(variant, verdict), info, question, details, evidence, probe, timing);
            Content = card;
        }
        public void Bind(JudgementRow row)
        {
            variant.Text = row.Variant;
            verdict.Text = row.Verdict;
            info.Text = row.Info;
            question.Text = row.Question;
            details.Text = row.Details;
            evidence.Text = row.Evidence;
            probe.Visible(row.Probe != "");
            probe.Text = row.Probe;
            timing.Text = row.Timing;
        }
    }

    UIElement Judgements(string id, JsonNode s, out Func<Task> first, out Action<int> filterDecision)
    {
        var decisions = new[] { "", "correct", "wrong", "incorrect", "stale", "refused", "review", "unavailable" };
        var decision = Combo("全部判定", "正确", "全部错题", "一般错误", "过期值误用", "拒答", "待复核", "无有效回答");
        var gs = s.Rows("groups");
        var variant = Combo(new[] { "全部组别" }.Concat(gs.Select(g => Group(g.Str("id")))).ToArray());

        var repeater = new ItemsRepeater
        {
            Layout = new StackLayout { Spacing = 2 },
            ItemTemplate = new PooledElementFactory<JudgementRow, JudgementRowView>(
                () => new JudgementRowView(),
                (view, data) => view.Bind(data))
        };
        var scroller = Scroll(repeater);
        var emptyNote = Note("无匹配条目");
        emptyNote.HorizontalAlignment = HorizontalAlignment.Center;
        emptyNote.VerticalAlignment = VerticalAlignment.Center;
        emptyNote.Visible(false);
        var body = new Grid();
        body.Children.Add(scroller);
        body.Children.Add(emptyNote);

        var label = Note();
        int page = 0, seq = 0;
        Button prev = null!, next = null!;
        prev = Btn(this, "上一页", () => Load(page - 1));
        next = Btn(this, "下一页", () => Load(page + 1));

        async Task Load(int index)
        {
            var v = ++seq;
            string g = variant.SelectedIndex == 0 ? "" : gs[variant.SelectedIndex - 1].Str("id");
            var r = await engine.Call($"runs/{id}/judgements?page={index}&decision={decisions[decision.SelectedIndex]}&variant={Uri.EscapeDataString(g)}");
            if (v != seq) return;
            page = index;
            var total = r.Num("total");
            var size = Math.Max(1, r.Num("size", 50));
            label.Text = $"第 {page + 1} / {Math.Max(1, (total + size - 1) / size)} 页    {total} 条回答";
            prev.IsEnabled = page > 0;
            next.IsEnabled = (page + 1) * size < total;
            repeater.ItemsSource = r.Rows("items").Select(q =>
            {
                var timing = q["timing"];
                return new JudgementRow(
                    Group(q.Str("variant")),
                    Verdict(q),
                    $"{q.Str("category")}  ·  第 {q.Str("turn")} 轮  ·  {q.Str("caseId")}   重复 {q.Str("repetition", "1")}",
                    q.Str("question"),
                    "模型回答   " + q.Str("answer", "—") + "\n参考答案   " + q.Join("expected") + "\n判定依据   " + Reason(q),
                    Evidence(q),
                    ProbeSummary(q),
                    "首字  " + Format(timing?["ttftMs"], "ms") + "    整轮  " + Format(timing?["turnMs"], "ms"));
            }).ToArray();
            scroller.ResetScroll();
            scroller.Visible(total > 0);
            emptyNote.Visible(total == 0);
        }

        first = () => Load(0);
        filterDecision = idx =>
        {
            if (decision.SelectedIndex == idx) _ = Safe(this, () => Load(0));
            else decision.SelectedIndex = idx;
        };
        decision.SelectionChanged += async (_, _) => await Safe(this, () => Load(0));
        variant.SelectionChanged += async (_, _) => await Safe(this, () => Load(0));
        return Layout(Row(decision, variant), body, Line(label, prev, next));
    }

    async Task ExportPdf(string id, JsonNode s, JsonNode d)
    {
        var path = await PickSaveFileAsync(this, "DSH-report-" + DateTime.Now.ToString("yyyyMMdd-HHmm"), "PDF 报告", ".pdf");
        if (path == null) return;
        var sample = await engine.Call("runs/" + id + "/pdf", new { });
        await Pdf.Write(path, s, d, sample);
        await AlertAsync(this, "已保存至 " + path, "导出完成");
    }

    async Task ExportData(string id, JsonNode s, JsonNode d)
    {
        var folder = await PickFolderAsync(this);
        if (folder == null) return;
        var dest = Path.Combine(folder, "DSH-data-" + DateTime.Now.ToString("yyyyMMdd-HHmm"));
        var allCases = new List<JsonObject>();
        int page = 0;
        while (true)
        {
            var chunk = await engine.Call($"runs/{id}/judgements?page={page}&size=10000");
            var items = chunk.Rows("items");
            allCases.AddRange(items);
            if (items.Length == 0 || allCases.Count >= chunk.Num("total")) break;
            page++;
        }
        await Export.Write(dest, s, d, allCases.ToArray());
        await AlertAsync(this, "已导出 CSV 与 Markdown 表格至\n" + dest, "导出完成");
    }
}
