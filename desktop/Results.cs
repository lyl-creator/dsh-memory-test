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

        var main = Col();
        main.Children.Add(BuildHeroStrip(s));
        main.Children.Add(BuildCapabilitySpotlight(s));
        if (s.Rows("groups").Length >= 2)
            main.Children.Add(BuildComparisonBars(s));
        if (s.Rows("decay").Length > 0)
            main.Children.Add(Curve(s, d));

        var matrixTitle = Txt("多维度指标对照", 16, true);
        matrixTitle.Margin = new(0, 0, 0, 4);
        var matrixCard = Card(Col(
            Line(matrixTitle, Row(focus, filter)),
            matrix,
            Note("差值基于同题配对样本计算；未采集项显示 —")), 14);
        matrixCard.Margin = new(0, 8, 0, 6);
        main.Children.Add(matrixCard);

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

    static SolidColorBrush? goodBrush, badBrush, badgeBgBrush, barTrackBrush;
    static SolidColorBrush GoodBrush => goodBrush ??= new(Color.FromArgb(255, 16, 163, 74));
    static SolidColorBrush BadBrush => badBrush ??= new(Color.FromArgb(255, 220, 62, 66));
    static SolidColorBrush BadgeBgBrush => badgeBgBrush ??= new(Color.FromArgb(24, 130, 146, 158));
    static SolidColorBrush BarTrackBrush => barTrackBrush ??= new(Color.FromArgb(34, 130, 146, 158));

    static double? DoubleOpt(JsonNode? node, string path)
    {
        var cur = node;
        foreach (var part in path.Split('.')) cur = cur?[part];
        if (cur == null) return null;
        return double.TryParse(cur.ToString(), System.Globalization.NumberStyles.Float,
            System.Globalization.CultureInfo.InvariantCulture, out var val) ? val : null;
    }

    static string ShortGroup(string id) => id switch
    {
        "native" => "关闭",
        "float" => "浮点",
        "full" => "DSH",
        _ => id
    };

    static JsonObject PickSpotlight(JsonObject[] groups) =>
        groups.FirstOrDefault(g => g.Str("id") == "full")
        ?? groups.FirstOrDefault(g => g.Str("id") == "float")
        ?? groups[0];

    static Border DeltaPill(string text, bool good)
    {
        var fg = good ? GoodBrush : BadBrush;
        var bg = good ? Color.FromArgb(28, 16, 163, 74) : Color.FromArgb(28, 220, 62, 66);
        var tb = new TextBlock
        {
            Text = text,
            FontSize = 11,
            FontWeight = new Windows.UI.Text.FontWeight { Weight = 600 },
            Foreground = fg,
            TextWrapping = TextWrapping.NoWrap
        };
        return new Border
        {
            Child = tb,
            Background = new SolidColorBrush(bg),
            CornerRadius = new(4),
            Padding = new(6, 2, 6, 2),
            Margin = new(0, 4, 0, 0),
            HorizontalAlignment = HorizontalAlignment.Left
        };
    }

    static Border ThinBar(double? ratio, SolidColorBrush fill)
    {
        var track = new Grid { Height = 5, Margin = new(0, 6, 0, 4), CornerRadius = new(3), Background = BarTrackBrush };
        if (ratio is double r)
        {
            double clamped = Math.Clamp(r, 0, 1);
            var bar = new Border
            {
                Background = fill,
                CornerRadius = new(3),
                HorizontalAlignment = HorizontalAlignment.Left,
                Height = 5
            };
            track.Children.Add(bar);
            track.SizeChanged += (_, e) => bar.Width = Math.Max(clamped > 0 ? 4 : 0, e.NewSize.Width * clamped);
        }
        return new Border { Child = track };
    }

    static FrameworkElement BuildHeroStrip(JsonNode s)
    {
        var groups = s.Rows("groups");
        if (groups.Length == 0) return new Grid();
        var spot = PickSpotlight(groups);
        string spotId = spot.Str("id");
        bool multi = groups.Length > 1;
        var pairVsNative = multi && spotId != "native"
            ? s.Rows("pairs").FirstOrDefault(p => p.Str("candidate") == spotId && p.Str("baseline") == "native")
            : null;
        var spotBrush = MemoryPlot.SeriesBrush(spotId, 0);

        Border KpiCard(string glyph, string label, string value, string sub, double? barRatio = null, Border? pill = null)
        {
            var icon = new FontIcon { Glyph = glyph, FontFamily = IconFont, FontSize = 14, Opacity = 0.78, VerticalAlignment = VerticalAlignment.Center, Margin = new(0, 0, 6, 0) };
            var lbl = Txt(label, 12, false, true);
            lbl.Margin = new(0);
            lbl.TextWrapping = TextWrapping.NoWrap;
            lbl.TextTrimming = TextTrimming.CharacterEllipsis;
            var leftHead = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            leftHead.Children.Add(icon);
            leftHead.Children.Add(lbl);
            FrameworkElement head = leftHead;
            if (multi)
            {
                var tag = new Border
                {
                    Child = new TextBlock { Text = ShortGroup(spotId), FontSize = 11, Opacity = 0.85 },
                    Background = BadgeBgBrush,
                    CornerRadius = new(4),
                    Padding = new(5, 1, 5, 1),
                    VerticalAlignment = VerticalAlignment.Center
                };
                head = Line(leftHead, tag);
            }
            var val = new TextBlock
            {
                Text = value,
                FontSize = 24,
                FontWeight = new Windows.UI.Text.FontWeight { Weight = 600 },
                Margin = new(0, 6, 0, 0),
                TextWrapping = TextWrapping.NoWrap,
                TextTrimming = TextTrimming.CharacterEllipsis
            };
            ToolTipService.SetToolTip(val, value);
            var stack = Col(head, val);
            if (barRatio.HasValue) stack.Children.Add(ThinBar(barRatio, spotBrush));
            var subText = Note(sub);
            subText.FontSize = 12;
            subText.Margin = new(0, barRatio.HasValue ? 2 : 6, 0, 0);
            stack.Children.Add(subText);
            if (pill != null) stack.Children.Add(pill);
            var card = Card(stack, 14);
            card.Margin = new(0);
            return card;
        }

        var memAcc = DoubleOpt(spot, "memoryAccuracy") ?? DoubleOpt(spot, "judgedAccuracy");
        var memDelta = DoubleOpt(pairVsNative, "memoryDelta") ?? DoubleOpt(pairVsNative, "accuracyDelta");
        var memPill = memDelta is double md && Math.Abs(md) > 1e-6
            ? DeltaPill($"较关闭 {(md > 0 ? "+" : "")}{md * 100:0.#} pp", md > 0) : null;
        var card1 = KpiCard("\uE73E", "记忆准确率", Format(memAcc, "ratio"),
            $"{spot.Str("correctQuestions", "—")} / {spot.Str("judgedQuestions", "—")} 已判答对",
            barRatio: memAcc, pill: memPill);

        var covAcc = DoubleOpt(spot, "coveredAccuracy") ?? DoubleOpt(spot, "compressedAccuracy");
        var covN = spot.Num("coveredQuestions");
        var compN = spot.Num("compressedQuestions");
        var compEvents = spot["replay"].Num("compactionCount");
        var covDelta = DoubleOpt(pairVsNative, "coveredDelta");
        var covPill = covDelta is double cd && Math.Abs(cd) > 1e-6
            ? DeltaPill($"较关闭 {(cd > 0 ? "+" : "")}{cd * 100:0.#} pp", cd > 0) : null;
        string covSub = covN > 0 ? $"全证据压缩 {covN} 题"
            : compN > 0 ? $"压缩后作答 {compN} 题"
            : $"未触发全压缩 · 已压缩 {compEvents} 次";
        var card2 = KpiCard("\uE7B8", "压缩后记忆保持", Format(covAcc, "ratio"), covSub, barRatio: covAcc, pill: covPill);

        var ttftP50 = DoubleOpt(spot, "ttft.p50");
        var turnP50 = DoubleOpt(spot, "turn.p50");
        var ttftDelta = DoubleOpt(pairVsNative, "ttft.p50DeltaMs");
        var ttftPill = ttftDelta is double td && Math.Abs(td) > 0.5
            ? DeltaPill($"较关闭 {(td > 0 ? "+" : "")}{td:#,0.#} ms", td < 0) : null;
        var card3 = KpiCard("\uE916", "首字推理延迟 p50", Format(ttftP50, "ms"),
            $"整轮 p50 {Format(turnP50, "ms")}", pill: ttftPill);

        var avgTok = DoubleOpt(spot, "averageTokens");
        var cacheHit = DoubleOpt(spot, "cacheHitRate");
        var tokSave = DoubleOpt(pairVsNative, "tokenSavings");
        var tokPill = tokSave is double ts && Math.Abs(ts) > 1e-4
            ? DeltaPill($"Token {(ts > 0 ? "节省 " : "增加 ")}{Math.Abs(ts) * 100:0.#}%", ts > 0) : null;
        var card4 = KpiCard("\uE9D9", "会话平均 Token", Format(avgTok),
            $"缓存命中 {Format(cacheHit, "ratio")}", pill: tokPill);

        var grid = new Grid { ColumnSpacing = 10, RowSpacing = 10, Margin = new(0, 6, 0, 6) };
        var cards = new[] { card1, card2, card3, card4 };
        bool? wideState = null;
        void Arrange(bool wide)
        {
            if (wideState == wide) return;
            wideState = wide;
            grid.ColumnDefinitions.Clear();
            grid.RowDefinitions.Clear();
            int cols = wide ? 4 : 2;
            int rows = wide ? 1 : 2;
            for (int c = 0; c < cols; c++) grid.ColumnDefinitions.Add(new() { Width = new GridLength(1, GridUnitType.Star) });
            for (int r = 0; r < rows; r++) grid.RowDefinitions.Add(new() { Height = GridLength.Auto });
            for (int i = 0; i < cards.Length; i++)
            {
                Grid.SetColumn(cards[i], i % cols);
                Grid.SetRow(cards[i], i / cols);
            }
        }
        foreach (var c in cards) grid.Children.Add(c);
        Arrange(true);
        grid.SizeChanged += (_, e) => { if (e.NewSize.Width > 0) Arrange(e.NewSize.Width >= 700); };
        return grid;
    }

    static FrameworkElement BuildCapabilitySpotlight(JsonNode s)
    {
        var groups = s.Rows("groups");
        if (groups.Length == 0) return new Grid();
        bool hasPlugin = groups.Any(g => g.Str("id") is "float" or "full");
        if (!hasPlugin)
        {
            var icon = new FontIcon { Glyph = "\uE946", FontFamily = IconFont, FontSize = 18, VerticalAlignment = VerticalAlignment.Center, Margin = new(2, 0, 12, 0), Opacity = 0.8 };
            var title = Txt("当前为对照基线（插件关闭）", 14, true);
            title.Margin = new(0);
            var desc = Note("已记录无插件时的记忆保持与推理开销。完成「插件开启（浮点）」或「插件开启（DSH）」同试卷测试后，将自动展开四维插件能力对比（哈希编码压缩、召回重排、记忆生命周期与增量压缩）。");
            desc.FontSize = 12;
            desc.Margin = new(0, 3, 0, 0);
            var row = new Grid();
            row.ColumnDefinitions.Add(new() { Width = GridLength.Auto });
            row.ColumnDefinitions.Add(new() { Width = new GridLength(1, GridUnitType.Star) });
            Grid.SetColumn(icon, 0);
            var textCol = Col(title, desc);
            Grid.SetColumn(textCol, 1);
            row.Children.Add(icon);
            row.Children.Add(textCol);
            var banner = Card(row, 14);
            banner.Margin = new(0, 6, 0, 6);
            return banner;
        }

        var spot = PickSpotlight(groups);
        var lc = spot["replay"]?["lifecycle"];
        var inc = spot["replay"]?["incrementalCompression"];
        var sizes = s["matchedIndex"].Rows("sizes");
        var lastSize = sizes.Length > 0 ? sizes[^1] : null;
        var attr = spot["failureAttribution"];

        Border PillarCard(string glyph, string title, params (string Key, string Val)[] stats)
        {
            var head = new StackPanel { Orientation = Orientation.Horizontal, Margin = new(0, 0, 0, 6) };
            head.Children.Add(new FontIcon { Glyph = glyph, FontFamily = IconFont, FontSize = 14, Opacity = 0.8, Margin = new(0, 0, 6, 0), VerticalAlignment = VerticalAlignment.Center });
            var t = Txt(title, 13, true);
            t.Margin = new(0);
            head.Children.Add(t);
            var body = Col(head);
            foreach (var (k, v) in stats)
            {
                var kl = Note(k); kl.FontSize = 12; kl.Margin = new(0, 2, 0, 2);
                var vl = Txt(v, 13, true); vl.Margin = new(0, 2, 0, 2); vl.TextAlignment = TextAlignment.Right;
                body.Children.Add(Line(kl, vl));
            }
            var card = Card(body, 12);
            card.Margin = new(0);
            return card;
        }

        var codeSave = DoubleOpt(lastSize, "codeSavings");
        var p1 = PillarCard("\uE8EC", "① 结构化抽取与哈希编码",
            ("实体 / 意图 / 槽位", $"{Format(lc?["entities"])} / {Format(lc?["intents"])} / {Format(lc?["slots"])}"),
            ("等规模编码节省率", Format(codeSave, "ratio")),
            ("DSH / 浮点编码字节", lastSize != null ? $"{Format(lastSize["dshCodeBytes"])} / {Format(lastSize["floatCodeBytes"])} B" : "—"));

        var hashMs = DoubleOpt(spot, "replay.hashLookup.p50");
        var rerankMs = DoubleOpt(spot, "replay.rerank.p50");
        var lookupMs = DoubleOpt(spot, "replay.lookup.p50");
        string speedText = hashMs != null || rerankMs != null
            ? $"{Format(hashMs, "ms")} / {Format(rerankMs, "ms")}"
            : Format(lookupMs, "ms");
        var p2 = PillarCard("\uE721", "② 哈希粗排与重排序召回",
            ("候选 Recall@K · MRR@K", $"{Format(spot["candidateRecall"], "ratio")} · {Format(spot["reciprocalRank"])}"),
            ("重排 MRR 增益", Format(spot["rerankMrrGain"], diff: true)),
            (hashMs != null || rerankMs != null ? "粗排 / 重排耗时 p50" : "检索耗时 p50", speedText));

        string attrSummary = attr != null && attr.Num("observed") > 0
            ? $"漏检 {attr.Num("gateMiss")} · 未命中 {attr.Num("retrievalMiss")} · 未注入 {attr.Num("injectionMiss")} · 答错 {attr.Num("answerError")}"
            : "—";
        var p3 = PillarCard("\uE74E", "③ 记忆写入更新与淘汰",
            ("新增 / 更新 / 淘汰", $"{Format(lc?["inserted"])} / {Format(lc?["updated"])} / {Format(lc?["evicted"])}"),
            ("过期值误用率", Format(spot["staleRate"], "ratio")),
            ("错题归因", attrSummary));

        var p4 = PillarCard("\uE7B8", "④ 增量式记忆压缩",
            ("增量压缩次数", inc.Num("events") > 0 ? inc.Str("events") : "—"),
            ("平均压缩率", Format(inc?["avgReductionRate"], "ratio")),
            ("合并条数 / 耗时 p50", inc.Num("events") > 0 ? $"{Format(inc?["mergedFacts"])} / {Format(inc?["elapsed"]?["p50"], "ms")}" : $"Harness 压缩 {spot["replay"].Num("compactionCount")} 次"));

        var grid = new Grid { ColumnSpacing = 10, RowSpacing = 10 };
        grid.ColumnDefinitions.Add(new() { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new() { Width = new GridLength(1, GridUnitType.Star) });
        grid.RowDefinitions.Add(new() { Height = GridLength.Auto });
        grid.RowDefinitions.Add(new() { Height = GridLength.Auto });
        var list = new[] { p1, p2, p3, p4 };
        for (int i = 0; i < 4; i++)
        {
            Grid.SetColumn(list[i], i % 2);
            Grid.SetRow(list[i], i / 2);
            grid.Children.Add(list[i]);
        }
        var header = Line(Txt("DSH 插件核心能力评估", 16, true), Note($"以「{Group(spot.Str("id"))}」为主视图；未采集项显示 —"));
        header.Margin = new(0, 10, 0, 4);
        return Col(header, grid);
    }

    static FrameworkElement BuildComparisonBars(JsonNode s)
    {
        var groups = s.Rows("groups");
        var legend = Row();
        for (int i = 0; i < groups.Length; i++)
        {
            var dot = Txt("● ", 13);
            dot.Margin = new(0, 0, 2, 0);
            dot.Foreground = MemoryPlot.SeriesBrush(groups[i].Str("id"), i);
            var lbl = Txt(Group(groups[i].Str("id")) + "   ", 12);
            lbl.Margin = new(0);
            legend.Children.Add(dot);
            legend.Children.Add(lbl);
        }
        var body = Col(Line(Txt("各组核心指标直方对比", 16, true), legend));

        void AddMetric(string label, string key, string unit, bool isRatio)
        {
            var vals = groups.Select(g => DoubleOpt(g, key)).ToArray();
            if (vals.All(v => v == null)) return;
            double max = isRatio ? 1.0 : Math.Max(1e-9, vals.OfType<double>().DefaultIfEmpty(0).Max());
            var section = Col();
            section.Margin = new(0, 8, 0, 2);
            var ml = Txt(label, 13, true);
            ml.Margin = new(0, 0, 0, 4);
            section.Children.Add(ml);
            for (int i = 0; i < groups.Length; i++)
            {
                var g = groups[i];
                var gLabel = Note(Group(g.Str("id")));
                gLabel.FontSize = 12;
                gLabel.Width = 104;
                gLabel.Margin = new(0);
                var valText = Txt(Format(vals[i], unit), 12, true);
                valText.Width = 96;
                valText.TextAlignment = TextAlignment.Right;
                valText.Margin = new(0);

                var track = new Grid { Height = 8, CornerRadius = new(4), Background = BarTrackBrush, VerticalAlignment = VerticalAlignment.Center };
                if (vals[i] is double v)
                {
                    double frac = Math.Clamp(v / max, 0, 1);
                    var bar = new Border
                    {
                        Background = MemoryPlot.SeriesBrush(g.Str("id"), i),
                        CornerRadius = new(4),
                        HorizontalAlignment = HorizontalAlignment.Left,
                        Height = 8
                    };
                    track.Children.Add(bar);
                    track.SizeChanged += (_, e) => bar.Width = Math.Max(frac > 0 ? 4 : 0, e.NewSize.Width * frac);
                }

                var row = new Grid { ColumnSpacing = 8, Margin = new(0, 2, 0, 2) };
                row.ColumnDefinitions.Add(new() { Width = GridLength.Auto });
                row.ColumnDefinitions.Add(new() { Width = new GridLength(1, GridUnitType.Star) });
                row.ColumnDefinitions.Add(new() { Width = GridLength.Auto });
                Grid.SetColumn(gLabel, 0);
                Grid.SetColumn(track, 1);
                Grid.SetColumn(valText, 2);
                row.Children.Add(gLabel);
                row.Children.Add(track);
                row.Children.Add(valText);
                section.Children.Add(row);
            }
            body.Children.Add(section);
        }

        AddMetric("记忆题答对率", "memoryAccuracy", "ratio", isRatio: true);
        AddMetric("证据全压缩后答对率", "coveredAccuracy", "ratio", isRatio: true);
        AddMetric("首字延迟 p50（越低越快）", "ttft.p50", "ms", isRatio: false);
        AddMetric("整段会话平均 Token（越低越省）", "averageTokens", "tokens", isRatio: false);

        var card = Card(body, 14);
        card.Margin = new(0, 10, 0, 6);
        return card;
    }

    sealed class MemoryPlot : Canvas
    {
        static readonly Color[] seriesColors =
        [
            Colors.SteelBlue, Colors.DarkOrange, Colors.MediumSeaGreen, Colors.MediumPurple, Colors.IndianRed
        ];
        static int SeriesIndex(string id, int fallback) => id switch { "native" => 0, "float" => 1, "full" => 2, _ => fallback % seriesColors.Length };
        internal static SolidColorBrush SeriesBrush(string id, int fallback) => new(seriesColors[SeriesIndex(id, fallback)]);
        static SolidColorBrush? ruleBrush;
        static SolidColorBrush RuleBrush => ruleBrush ??= new(Color.FromArgb(90, 128, 128, 128));
        readonly record struct PlotPoint(double X, double Y, int Style, int Previous, string Description);
        readonly List<PlotPoint> points = [];
        readonly List<(double X, string Label)> labels = [];

        public MemoryPlot()
        {
            Height = 244;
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
            double w = ActualWidth - 102;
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
                Canvas.SetTop(cap, 206);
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
        heading.Margin = new(0);
        var coverage = Note(d.Str("coverage"));
        coverage.FontSize = 12;
        coverage.Margin = new(0, 2, 0, 4);
        var card = Card(Col(Line(heading, axis), coverage, legend, canvas, expand), 14);
        card.Margin = new(0, 10, 0, 6);
        return card;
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
        var filterBar = new Border
        {
            Child = Row(decision, variant),
            Padding = new(0, 2, 0, 10),
            Margin = new(0, 0, 0, 8),
            Style = AppStyle("DividerBottomBorderStyle")
        };
        var pagerBar = new Border
        {
            Child = Line(label, prev, next),
            Padding = new(0, 8, 0, 0),
            Margin = new(0, 6, 0, 0),
            Style = AppStyle("DividerTopBorderStyle")
        };
        return Layout(filterBar, body, pagerBar);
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
