namespace Dsh;

internal sealed partial class Workbench
{
    static readonly (string Label, string Tip)[] HistoryChoices =
    [
        ("离线历史注入", "历史助手回复沿用数据集原文，仅在考题轮由模型现场作答，适合控制变量做多组对比"),
        ("在线多轮生成", "每轮均由模型实时生成回复，贴近真实长对话，耗时与 Token 消耗较高")
    ];
    static readonly (string Label, string Tip)[] PlanChoices =
    [
        ("数据集原题", "按数据集自带考题评分"),
        ("原文抽题（固定试卷）", "根据对话原文自动抽取固定考题，同配置多组共用同一份试卷以保证公平对比"),
        ("定距多点（实体-属性）", "首轮登记多组实体与属性配对，在设定轮次距离处考查记忆保持"),
        ("定距多点（精确键值）", "首轮登记精确编号键值，在设定轮次距离处核对完整匹配（无需裁判模型）"),
        ("原题延时复测", "各距离档独立回放，在首题前追加指定干扰轮以测试遗忘曲线")
    ];
    static readonly (string Label, string Tip)[] PressureChoices =
    [
        ("Harness 原生策略", "压缩时机完全由 DeepSeek Harness 自身上下文策略决定"),
        ("32K Token 阈值", "每轮前估算达到 32K（32,768 Token）时额外触发一次压缩"),
        ("64K Token 阈值", "每轮前估算达到 64K（65,536 Token）时额外触发一次压缩"),
        ("128K Token 阈值", "每轮前估算达到 128K（131,072 Token）时额外触发一次压缩"),
        ("自定义 Token 阈值", "自行指定 K Token 阈值，达到该阈值时额外触发一次压缩"),
        ("评分点前强制压缩", "在标注评分点前主动请求一次上下文压缩")
    ];
    static readonly (string Label, string Tip)[] GroupChoices =
    [
        ("插件关闭", "基线组：不启用记忆插件，记录模型原生记忆表现"),
        ("插件开启（浮点）", "对照组：使用传统浮点向量检索插件（需在 Harness 中手动切换）"),
        ("插件开启（DSH）", "实验组：使用分布式语义哈希（DSH）记忆插件（需在 Harness 中手动切换）")
    ];

    readonly ComboBox family = Combo(), scale = Combo(),
        historyMode = ComboTips(HistoryChoices),
        plan = ComboTips(PlanChoices),
        spacing = Combo(),
        pressure = ComboTips(PressureChoices),
        group = ComboTips(GroupChoices),
        extra = Combo("不追加", "追加 10 轮", "追加 10 轮、30 轮");
    readonly ComboBoxItem fullSpacingItem = new() { Content = "均匀覆盖历史" };
    readonly TextBox limit = Input("1"), repeat = Input("1"), dataPath = Input(), judge = Input(),
        batch = Input(), paperCount = Input(), count = Input("4"), interval = Input("10"), custom = Input("10,50,100,500"),
        customThreshold = Input("64");
    readonly CheckBox cross = new() { Content = "同题跨距离（独立会话）", Margin = new(0, 5, 0, 0) },
        archive = new() { Content = "完成后自动归档会话", Margin = new(0, 10, 0, 0) };
    readonly TextBlock note = Note(), estimate = Note(), pressureNote = Note(), judgeNote = Note();
    readonly Dictionary<string, string> builtins = new()
    {
        ["builtin"] = "内置中文短用例",
        ["lifecycle"] = "记忆诊断 · 16 轮",
        ["long-replay"] = "内置长对话 · 40 轮",
        ["cases"] = "自备 JSONL"
    };
    readonly string[] modes = ["original", "paper", "semantic", "scheduled", "delayed"];
    readonly string[] groups = ["native", "float", "full"];
    StackPanel scales = null!, historyField = null!, fileField = null!, papers = null!, points = null!,
        countField = null!, intervalField = null!, customField = null!, customThresholdField = null!, extraField = null!, judgeField = null!;

    internal static bool TryParseThresholdK(string raw, out int k)
    {
        var s = raw.Trim();
        if (s.EndsWith("k", StringComparison.OrdinalIgnoreCase)) s = s[..^1].Trim();
        return int.TryParse(s, out k) && k >= 1 && k <= 4096;
    }

    internal static int CustomThresholdTokens(string raw) =>
        TryParseThresholdK(raw, out int k) ? k * 1024 : throw new Exception("自定义压缩阈值须为 1–4096 之间的整数（单位 K）。");
    string[] families = [];
    JsonObject[] options = [];
    JsonObject? Item => options.ElementAtOrDefault(scale.SelectedIndex);
    string Dataset => Item?.Str("id") ?? builtins.Keys.ElementAtOrDefault(family.SelectedIndex) ?? "builtin";
    bool switching;
    string lastSet = "";
    string? paperKey, paperId;
    string Mode => (plan.SelectedIndex is 2 or 3 && cross.IsChecked == true ? "cross-" : "") + modes[plan.SelectedIndex];

    void BuildForm()
    {
        spacing.Items.Add(new ComboBoxItem { Content = "固定间隔" });
        spacing.Items.Add(fullSpacingItem);
        spacing.Items.Add(new ComboBoxItem { Content = "自定义轮数" });
        spacing.SelectedIndex = 0;

        config.Margin = new(0, 0, 2, 8);
        scales = Field("规模", scale);
        historyField = Field("上下文构建", historyMode);
        fileField = Field("对话文件", Line(dataPath, Btn(this, "浏览", async () =>
        {
            var picked = await PickOpenFileAsync(this, ".jsonl");
            if (picked != null) dataPath.Text = picked;
        })));
        paperCount.PlaceholderText = "留空自动分配";
        var preview = Btn(this, "预览试卷", Preview);
        ToolTipService.SetToolTip(preview, "根据原文出题，同配置共用试卷。");
        papers = Col(Field("每段题数", Line(paperCount, preview)));
        countField = Field("距离档数", count);
        intervalField = Field("间隔（轮）", interval);
        custom.PlaceholderText = "逗号分隔，如 10,50,100";
        customField = Field("各档轮数", custom);
        points = Col(cross, Field("距离分布", spacing), Split(countField, intervalField), customField);
        extraField = Field("追加干扰轮", extra);
        judge.PlaceholderText = "留空沿用被测模型";
        judgeField = Field("裁判模型", judge);

        static Border Section(string title, params UIElement[] fields)
        {
            var body = Col(Txt(title, 18, true));
            foreach (var field in fields) body.Children.Add(field);
            var card = Card(body);
            card.Padding = new(14, 10, 14, 14);
            return card;
        }

        var advanced = Disclosure("运行选项", Col(Split(Field("对话段数", limit), Field("重复次数", repeat)), extraField, archive), headerSize: 16, headerBold: true);
        var scoring = Disclosure("判分设置", Col(judgeField, judgeNote), headerSize: 16, headerBold: true);
        var source = Section("对话来源", Field("数据集", family), scales, fileField, historyField);
        customThreshold.PlaceholderText = "整数，如 48";
        var kUnit = Note("K Tokens");
        kUnit.Margin = new(4, 0, 0, 0);
        customThresholdField = Field("自定义阈值", Line(customThreshold, kUnit));
        var test = Section("记忆测试", Field("方案", plan), note, papers, points, estimate,
            Field("历史压缩", pressure), customThresholdField, pressureNote);
        common = [family, scale, historyMode, test, limit, repeat, extra, judge];
        var groupNote = Note("仅作实验分组标记，需在 Harness 中手动切换插件");
        groupNote.FontSize = 12;
        groupNote.Margin = new(0, 2, 0, 0);
        config.Children.Add(Col(
            Section("测试方式", ExperimentControls(), Field("组别", group), groupNote),
            source, test, advanced, scoring));

        family.SelectionChanged += (_, _) => { if (!switching) SelectScale(); };
        foreach (var c in new[] { scale, plan, historyMode, spacing, pressure, group, extra })
            c.SelectionChanged += (_, _) => UpdateForm();
        foreach (var e in new[] { count, interval, custom, paperCount, limit, repeat, judge, batch, dataPath, customThreshold })
            e.TextChanged += (_, _) => UpdateForm();
        cross.Click += (_, _) => UpdateForm();
    }

    string Family(JsonObject item) => item.Str("family", item.Str("label"));
    string command = "";

    async Task<bool> RefreshDatasets()
    {
        var reply = await engine.Call("datasets");
        var id = Dataset;
        var items = reply.Rows("items");
        command = reply.Str("replayCommand");
        if (families.Length > 0 && catalog.Length == items.Length &&
            catalog.Zip(items).All(pair => JsonNode.DeepEquals(pair.First, pair.Second))) return false;
        catalog = items;
        downloads = catalog.Any(x => x.Str("status") == "downloading");
        SyncTimerInterval();
        families = builtins.Values.Concat(catalog.Select(Family).Distinct()).ToArray();
        switching = true;
        family.Options(families);
        switching = false;
        SelectDataset(id);
        return true;
    }

    void SelectDataset(string id)
    {
        if (families.Length == 0) return;
        var item = catalog.FirstOrDefault(x => x.Str("id") == id);
        var name = item == null ? builtins.GetValueOrDefault(id, "") : Family(item);
        switching = true;
        family.SelectedIndex = Math.Max(0, Array.IndexOf(families, name));
        switching = false;
        SelectScale(id);
    }

    void SelectScale(string? id = null)
    {
        switching = true;
        options = catalog.Where(x => Family(x) == family.SelectedText()).ToArray();
        int index = Array.FindIndex(options, x => x.Str("id") == id);
        if (index < 0) index = Array.FindIndex(options, x => x.Flag("ready"));
        scale.Options(options.Select(x => x.Str("scale", x.Str("label")) + (x.Flag("ready") ? "" : " · 未下载")), index);
        switching = false;
        UpdateForm();
    }

    int formVersion;
    void UpdateForm()
    {
        if (loading || switching) return;
        switching = true;
        var item = Item;
        bool canSwitch = item.Flag("switchReplay");
        if (lastSet != Dataset)
        {
            bool previous = catalog.FirstOrDefault(x => x.Str("id") == lastSet).Flag("switchReplay");
            if (canSwitch && !previous) plan.SelectedIndex = 1;
            else if (!canSwitch && previous && plan.SelectedIndex == 1) plan.SelectedIndex = 0;
            lastSet = Dataset;
        }
        bool fixedAllowed = item == null || Dataset == "timlmembench";
        if (!fixedAllowed && pressure.SelectedIndex == 5) pressure.SelectedIndex = 0;
        if (pressure.Items.Count != (fixedAllowed ? 6 : 5))
        {
            int index = pressure.SelectedIndex;
            pressure.OptionsWithTips(PressureChoices.Take(fixedAllowed ? 6 : 5), index);
        }
        int max = Dataset is "lifecycle" or "long-replay" ? 1 : item.Num("cases", 500);
        limit.IsReadOnly = max == 1;
        if (max == 1 || int.TryParse(limit.Text, out int n) && n > max) limit.Text = max.ToString();
        ToolTipService.SetToolTip(limit, $"从数据集中抽取测试的对话段数（当前档位最多 {max} 段）");

        bool timed = plan.SelectedIndex is 2 or 3, paper = plan.SelectedIndex == 1;
        bool fullAllowed = timed && item?["lengths"] != null;
        if (!fullAllowed && spacing.SelectedIndex == 1) spacing.SelectedIndex = 0;
        fullSpacingItem.IsEnabled = fullAllowed;

        scales.Visible(options.Length > 1);
        historyField.Visible(canSwitch);
        fileField.Visible(Dataset == "cases");
        note.Visible(false);
        papers.Visible(paper);
        points.Visible(plan.SelectedIndex >= 2);
        cross.Visible(timed);
        countField.Visible(spacing.SelectedIndex != 2);
        intervalField.Visible(spacing.SelectedIndex == 0);
        customField.Visible(spacing.SelectedIndex == 2);
        extraField.Visible(plan.SelectedIndex == 0 && Dataset is "builtin" or "lifecycle" or "long-replay");
        judgeField.Visible(plan.SelectedIndex != 3);
        judgeNote.Visible(plan.SelectedIndex == 3);
        judgeNote.Text = "核对完整编号，无需裁判";
        if (plan.SelectedIndex >= 0 && plan.SelectedIndex < PlanChoices.Length)
            ToolTipService.SetToolTip(plan, PlanChoices[plan.SelectedIndex].Tip);
        if (historyMode.SelectedIndex >= 0 && historyMode.SelectedIndex < HistoryChoices.Length)
            ToolTipService.SetToolTip(historyMode, HistoryChoices[historyMode.SelectedIndex].Tip);
        if (group.SelectedIndex >= 0 && group.SelectedIndex < GroupChoices.Length)
            ToolTipService.SetToolTip(group, GroupChoices[group.SelectedIndex].Tip);
        if (pressure.SelectedIndex >= 0 && pressure.SelectedIndex < PressureChoices.Length)
            ToolTipService.SetToolTip(pressure, PressureChoices[pressure.SelectedIndex].Tip);
        customThresholdField.Visible(pressure.SelectedIndex == 4);
        pressureNote.Text = pressure.SelectedIndex == 4
            ? (TryParseThresholdK(customThreshold.Text, out int k) ? $"达到 {k}K（{k * 1024:N0} Token）时额外触发压缩" : "请输入 1–4096 之间的整数（单位 K）")
            : "";
        pressureNote.Visible(pressure.SelectedIndex == 4);
        readyTitle.Text = item?.Str("label", family.SelectedText()) ?? family.SelectedText();

        var lengths = (item?["lengths"] as JsonArray)?.Take(int.TryParse(limit.Text, out int l) ? l : 1).Select(x => x!.GetValue<int>()).ToArray() ?? [];
        dataInfo.Text = (item == null
            ? Dataset == "cases" ? (File.Exists(dataPath.Text) ? "已选择本机文件" : "未选择 JSONL 文件") : "内置用例就绪"
            : item.Flag("ready") ? "已下载" : "当前档位未下载") +
            (lengths.Length > 0 ? $"  ·  {lengths.Sum():N0} 轮历史" : "");
        groupInfo.Text = (ExperimentName is { Length: > 0 } name ? name : "单次测试") + "  ·  " + group.SelectedText();
        summaryLine.Text = $"{limit.Text} 段对话 · 每段运行 {repeat.Text} 次";
        string replay = canSwitch ? historyMode.SelectedText() : item.Flag("exactReplay") ? "离线历史注入" : "在线多轮生成";
        string pressureLabel = pressure.SelectedIndex == 4 && TryParseThresholdK(customThreshold.Text, out int planK)
            ? $"自定义 {planK}K Token 阈值"
            : pressure.SelectedText();
        planInfo.Text = $"方案　{plan.SelectedText()}\n构建　{replay}\n压缩　{pressureLabel}\n判分　" +
            (plan.SelectedIndex == 3 ? "完整编号比对" : judge.Text.Trim() == "" ? "按规则与语义判分" : "裁判模型   " + judge.Text.Trim());

        switching = false;
        int version = ++formVersion;
        estimate.Visible(plan.SelectedIndex != 0);
        estimate.Text = "";
        if (plan.SelectedIndex != 0) _ = Estimate(version, lengths);
    }

    static int Number(TextBox input, string name) =>
        int.TryParse(input.Text.Trim(), out int value) && value > 0 ? value : throw new Exception(name + "须为正整数。");

    async Task<JsonObject> PlanData(int[] lengths)
    {
        bool paper = plan.SelectedIndex == 1;
        int? pointsCount = paper ? string.IsNullOrWhiteSpace(paperCount.Text) ? null : Number(paperCount, "题数") :
            spacing.SelectedIndex == 2 ? null : Number(count, "距离档数");
        return await engine.Call("plan", new
        {
            mode = Mode,
            count = pointsCount,
            lengths,
            full = !paper && spacing.SelectedIndex == 1,
            interval = !paper && spacing.SelectedIndex == 0 ? Number(interval, "间隔") : (int?)null,
            custom = !paper && spacing.SelectedIndex == 2 ? custom.Text : null
        });
    }

    async Task Estimate(int version, int[] lengths)
    {
        try
        {
            await Task.Delay(120);
            if (version != formVersion) return;
            var p = await PlanData(lengths);
            if (version != formVersion) return;
            if (plan.SelectedIndex == 1)
                estimate.Text = paperCount.Text.Trim() != "" ? "每段最多 " + paperCount.Text + " 题" :
                    lengths.Length > 0 ? "预计每段 " + p.Join("targets", "、") + " 题" : "按历史长度自动分配题数";
            else
            {
                int trials = Number(limit, "对话段数") * Number(repeat, "重复次数") * p["distances"]!.AsArray().Count;
                estimate.Text = "距离  " + p.Join("distances", "、") + " 轮。" +
                    (Mode.StartsWith("cross-") ? $"共 {trials * 3} 个独立会话。" : $"共 {trials} 个评分点。");
            }
            if (plan.SelectedIndex != 1) planInfo.Text += "\n" + estimate.Text;
        }
        catch (Exception ex) { if (version == formVersion) estimate.Text = ex.Message; }
    }

    async Task<JsonObject> Config()
    {
        int n = Number(limit, "对话段数");
        if (Item != null && !Item.Flag("ready")) throw new Exception("请先在数据集库下载当前档位。");
        var c = new JsonObject
        {
            ["mode"] = "web",
            ["dataset"] = Dataset,
            ["limit"] = n,
            ["repeat"] = Number(repeat, "重复次数"),
            ["webGroup"] = groups[group.SelectedIndex],
            ["experiment"] = ExperimentName,
            ["compaction"] = pressure.SelectedIndex == 5 ? "fixed" : "natural",
            ["judgeModel"] = plan.SelectedIndex == 3 ? "" : judge.Text.Trim(),
            ["probeMode"] = Mode
        };
        if (Item.Flag("switchReplay")) c["historyMode"] = historyMode.SelectedIndex == 0 ? "recorded" : "live";
        if (Dataset == "cases") c["dataPath"] = dataPath.Text.Trim();
        if (pressure.SelectedIndex is > 0 and < 4) c["compactionThreshold"] = 32768 << (pressure.SelectedIndex - 1);
        else if (pressure.SelectedIndex == 4) c["compactionThreshold"] = CustomThresholdTokens(customThreshold.Text);
        if (extraField.Visibility == Visibility.Visible && extra.SelectedIndex > 0) c["extraTurns"] = extra.SelectedIndex == 1 ? "10" : "10,30";
        if (plan.SelectedIndex == 1)
        {
            if (!string.IsNullOrWhiteSpace(paperCount.Text)) c["pointCount"] = Number(paperCount, "题数");
            if (paperKey == Key(c)) c["paperId"] = paperId;
        }
        else if (plan.SelectedIndex >= 2)
        {
            var lengths = (Item?["lengths"] as JsonArray)?.Take(n).Select(x => x!.GetValue<int>()).ToArray() ?? [];
            int v = formVersion;
            var p = await PlanData(lengths);
            if (v != formVersion) throw new Exception("配置发生变化，请重新开始。");
            c["distances"] = p.Join("distances", ",");
        }
        if (lockedDesign is { } design)
        {
            foreach (var k in new[] { "dataset", "historyMode", "limit", "repeat", "compaction", "compactionThreshold", "extraTurns", "probeMode", "distances", "pointCount", "judgeModel" })
                if (!JsonNode.DeepEquals(c[k], design[k])) throw new Exception("公共参数发生变化，请重新选择实验。" + k);
            c["lockedDigest"] = design.Str("datasetSha256");
            if (design.Str("paperId") != "") c["paperId"] = design.Str("paperId");
            if (design.Str("experimentId") != "") c["experimentId"] = design.Str("experimentId");
        }
        else if (entry.SelectedIndex == 0) c["experimentId"] = draftId;
        return c;
    }

    static string Key(JsonObject config) =>
        JsonSerializer.Serialize(new[] { "dataset", "limit", "historyMode", "pointCount", "dataPath" }.Select(k => config.Str(k)));
}
