using Microsoft.UI.Xaml.Automation;

namespace Dsh;

internal sealed partial class Workbench
{
    static readonly (string Label, string Tip)[] EntryChoices =
    [
        ("新建对照实验", "创建新实验批次，首组完成后自动锁定公共参数，三组齐备自动生成对比报告"),
        ("继续已有实验", "沿用已锁定公共参数，继续完成同一实验的其余对照分组"),
        ("单次测试", "独立运行单组评测，不锁定实验参数")
    ];
    readonly ComboBox entry = ComboTips(EntryChoices), existing = Combo();
    readonly StackPanel stages = Col();
    FrameworkElement[] common = [];
    JsonObject? lockedDesign;
    JsonObject[] experiments = [];
    string draftId = "";
    bool rebuilding, advancing;
    string ExperimentName => entry.SelectedIndex switch { 0 => batch.Text.Trim(), 1 => lockedDesign.Str("experiment"), _ => "" };

    StackPanel ExperimentControls()
    {
        entry.SelectedIndex = 2;
        var name = Field("实验名称", batch);
        var pick = Field("选择实验", existing);
        void Change()
        {
            int mode = entry.SelectedIndex;
            name.Visible(mode == 0);
            pick.Visible(mode == 1);
            stages.Visible(mode == 1);
            if (mode == 0)
            {
                draftId = Guid.NewGuid().ToString();
                batch.Text = $"实验 {DateTime.Now:MM-dd HHmmss}";
            }
            if (mode == 1) UpdateExperiments();
            ApplyExperiment();
            if (!advancing) Home();
        }
        name.Visible(false);
        pick.Visible(false);
        stages.Visible(false);
        entry.SelectionChanged += (_, _) => Change();
        existing.SelectionChanged += (_, _) => { if (!rebuilding && entry.SelectedIndex == 1) { ApplyExperiment(); Home(); } };
        AutomationProperties.SetName(entry, "测试方式");
        return Col(entry, name, pick, stages);
    }

    sealed class DesignComparer : IEqualityComparer<JsonObject>
    {
        public bool Equals(JsonObject? a, JsonObject? b) => ReferenceEquals(a, b) ||
            a != null && b != null && Engine.SameExperiment(a, b);
        public int GetHashCode(JsonObject d) => HashCode.Combine(d.Str("experimentId"), d.Str("experiment"), d.Str("dataset"));
    }

    Dictionary<JsonObject, JsonObject[]> experimentIndex = new(new DesignComparer());
    JsonObject[] Members(JsonObject design) => experimentIndex.GetValueOrDefault(design) ?? [];

    static Dictionary<JsonObject, JsonObject[]> IndexExperiments(JsonObject[] records)
    {
        var comparer = new DesignComparer();
        return records.Where(h => h["design"] is JsonObject)
            .GroupBy(h => h["design"]!.AsObject(), comparer)
            .ToDictionary(g => g.Key, g => g.DistinctBy(h => h.Str("variant")).ToArray(), comparer);
    }

    void UpdateExperiments()
    {
        experiments = experimentIndex.Keys.ToArray();
        int selected = lockedDesign == null ? 0 : Array.FindIndex(experiments, d => Engine.SameExperiment(lockedDesign, d));
        rebuilding = true;
        existing.Options(experiments.Select(d => $"{d.Str("experiment")}  ·  {Members(d).Length}/3  ·  {d.Join("models")}"), selected);
        existing.IsEnabled = experiments.Length > 0;
        if (experiments.Length == 0)
        {
            existing.Options(["暂无可继续的实验"]);
            ToolTipService.SetToolTip(existing, null);
        }
        rebuilding = false;
        if (entry.SelectedIndex != 1) return;
        if (selected < 0 || lockedDesign == null) ApplyExperiment();
        else ShowStages();
    }

    void ShowStages()
    {
        stages.Children.Clear();
        if (lockedDesign == null) return;
        var members = Members(lockedDesign);
        ToolTipService.SetToolTip(existing, $"已锁定公共参数  ·  {lockedDesign.Join("models")}  ·  Harness {lockedDesign.Str("harnessVersion")}");
        for (int i = 0; i < groups.Length; i++)
        {
            var h = members.FirstOrDefault(x => x.Str("variant") == groups[i]);
            var state = Txt(h == null ? "待测试" : "已完成");
            if (h != null) ToolTipService.SetToolTip(state, h.DisplayTime());
            stages.Children.Add(Line(Txt(Group(groups[i]), 14), state));
        }
        if (members.Length == 3)
            stages.Children.Add(Btn(this, "查看对比报告", () => OpenComparison(members[0].Str("id"))));
    }

    void ApplyExperiment()
    {
        lockedDesign = entry.SelectedIndex == 1 ? experiments.ElementAtOrDefault(existing.SelectedIndex) : null;
        foreach (var field in common)
        {
            if (field is Control c) c.IsEnabled = lockedDesign == null;
            else if (field is Border b && b.Child is Panel p) SetPanelEnabled(p, lockedDesign == null);
        }
        if (entry.SelectedIndex >= 0 && entry.SelectedIndex < EntryChoices.Length)
            ToolTipService.SetToolTip(entry, EntryChoices[entry.SelectedIndex].Tip);
        if (lockedDesign is { } d)
        {
            SelectDataset(d.Str("dataset"));
            switching = true;
            try
            {
                var mode = d.Str("probeMode", "original");
                plan.SelectedIndex = Math.Max(0, Array.IndexOf(modes, mode.Replace("cross-", "")));
                cross.IsChecked = mode.StartsWith("cross-");
                historyMode.SelectedIndex = d.Str("historyMode") == "live" ? 1 : 0;
                limit.Text = d.Str("limit");
                repeat.Text = d.Str("repeat");
                judge.Text = d.Str("judgeModel");
                if (d.Str("compaction") == "fixed") pressure.SelectedIndex = 5;
                else
                {
                    int thr = d.Num("compactionThreshold");
                    pressure.SelectedIndex = thr switch { 32768 => 1, 65536 => 2, 131072 => 3, > 0 => 4, _ => 0 };
                    if (pressure.SelectedIndex == 4) customThreshold.Text = Math.Max(1, (int)Math.Round(thr / 1024.0)).ToString();
                }
                extra.SelectedIndex = d.Str("extraTurns") switch { "10" => 1, "10,30" => 2, _ => 0 };
                paperCount.Text = d.Str("pointCount");
                if (plan.SelectedIndex >= 2) { spacing.SelectedIndex = 2; custom.Text = d.Str("distances"); }
                var done = Members(d).Select(h => h.Str("variant")).ToHashSet();
                group.SelectedIndex = Math.Max(0, Array.FindIndex(groups, g => !done.Contains(g)));
            }
            finally { switching = false; }
        }
        ShowStages();
        UpdateForm();
        Locked();
    }

    async Task OpenComparison(string id)
    {
        if (active || preparing) return;
        preparing = true;
        Locked();
        try
        {
            var reply = await engine.Call("compare-web", new { id, automatic = true });
            if (reply.Str("id") != "") await ReadRun(reply.Str("id"));
            else throw new Exception("未找到可合并的三组记录");
        }
        finally { preparing = false; Locked(); }
    }

    async Task ContinueExperiment(JsonObject result)
    {
        if (result["design"] is not JsonObject d)
        {
            if (result.Str("status") == "completed")
                await AlertAsync(this, "本组没有满足合并条件，请检查已判题数、模型与无效题。", "对照实验");
            return;
        }
        if (lockedDesign != null && !Engine.SameExperiment(d, lockedDesign))
        {
            await AlertAsync(this, "本次模型、版本或判分条件与首组不一致，已单独保存。请核对 Harness 设置后重试。", "无法合并");
            return;
        }
        lockedDesign = d;
        advancing = true;
        try
        {
            if (entry.SelectedIndex != 1) entry.SelectedIndex = 1;
            else ApplyExperiment();
        }
        finally { advancing = false; }
        if (Members(d).Length == 3) await OpenComparison(result.Str("id"));
    }
}
