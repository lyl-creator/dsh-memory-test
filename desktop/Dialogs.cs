using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Input;
using Windows.System;

namespace Dsh;

internal sealed partial class Workbench
{
    Action? refreshLibrary;

    async Task Library()
    {
        await RefreshDatasets();
        string? selected = null;
        try
        {
            await ShowDialogWindowAsync(this, "数据集库", 820, 665, w =>
            {
                var list = Col();
                var scroll = Scroll(list);
                var search = Input();
                search.Padding = new(34, 5, 34, 5);
                search.PlaceholderText = "搜索数据集或档位";
                AutomationProperties.SetName(search, "搜索数据集或档位");
                var icon = Symbol("\uE721");
                icon.Margin = new(10, 0, 0, 0);
                icon.IsHitTestVisible = false;
                var clear = Act("清除", () => { search.Text = ""; search.Focus(FocusState.Programmatic); });
                clear.Content = Symbol("\uE711", 12);
                AutomationProperties.SetName(clear, "清除搜索");
                clear.HorizontalAlignment = HorizontalAlignment.Right;
                clear.Padding = new(6, 0, 6, 0);
                clear.MinHeight = 24;
                var box = new Grid { Margin = new(0, 12, 0, 12) };
                foreach (var e in new UIElement[] { search, icon, clear }) box.Children.Add(e);
                var count = Note();
                var opened = new HashSet<string>();
                var closedMatches = new HashSet<string>();

                static string Normalize(string value) => Regex.Replace(value, @"[\s,，·]", "").ToLowerInvariant();
                static string Details(JsonObject item)
                {
                    if (item.Str("status") == "downloading") return "正在下载…";
                    if (!item.Flag("ready")) return item.Str("error", "未下载");
                    var lengths = item["lengths"]?.AsArray().Select(x => x!.GetValue<int>()).ToArray() ?? [];
                    if (lengths.Length == 0) return "已下载";
                    string span = lengths.Min() == lengths.Max() ? $"{lengths[0]:N0}" : $"{lengths.Min():N0}–{lengths.Max():N0}";
                    return $"已下载    {lengths.Length} 段对话    {span} 轮";
                }

                void Render()
                {
                    list.Children.Clear();
                    var query = Normalize(search.Text);
                    clear.Visible(search.Text.Length > 0);
                    var matches = catalog.Where(i => Normalize(i.Str("label") + " " + i.Join("lengths", "|")).Contains(query)).ToArray();
                    var groups = matches.GroupBy(Family).ToArray();
                    count.Text = $"{groups.Length} 个数据集    {matches.Length} 个档位";
                    if (groups.Length == 0) list.Children.Add(Note("未找到匹配档位"));
                    foreach (var family in groups)
                    {
                        string name = family.Key;
                        bool expanded = query == "" ? opened.Contains(name) : !closedMatches.Contains(name);
                        var rows = Col();
                        string status = family.Any(i => i.Str("status") == "downloading") ? "下载中" :
                            family.Any(i => i.Str("error") != "") ? "下载异常" :
                            $"已下载 {family.Count(i => i.Flag("ready"))} / {family.Count()}";
                        var section = Disclosure(name, rows, status, expanded, open =>
                        {
                            if (query == "") { if (open) opened.Add(name); else opened.Remove(name); }
                            else { if (open) closedMatches.Remove(name); else closedMatches.Add(name); }
                        }, padding: new Thickness(0));
                        var source = Act("查看来源", () => Launch(family.First().Str("source")));
                        ToolTipService.SetToolTip(source, family.First().Str("source"));
                        var description = Note(family.First().Str("description").Split('。')[0]);
                        ToolTipService.SetToolTip(description, family.First().Str("description"));
                        rows.Children.Add(new Border { Child = Line(description, source), Padding = new(16, 7, 10, 7) });
                        foreach (var item in family)
                        {
                            var id = item.Str("id");
                            bool ready = item.Flag("ready"), busy = item.Str("status") == "downloading";
                            string scale = item.Str("scale", "中文多轮对话");
                            var choose = Act("选用", () => { selected = id; w.Close(); }, id == Dataset);
                            choose.IsEnabled = lockedDesign == null && ready && !active && !preparing;
                            choose.Visible(ready);
                            var manage = Btn(w, ready ? "删除" : busy ? "下载中…" : "下载", async () =>
                            {
                                if (ready && !await ConfirmAsync(w, $"删除「{name} {scale}」本地缓存？不影响已有评测记录。")) return;
                                await engine.Call("datasets/" + id, new { }, ready ? "DELETE" : "POST");
                                await RefreshDatasets();
                                Render();
                                if (ready) refreshStorage?.Invoke();
                            }, !ready && !busy && id == Dataset);
                            manage.IsEnabled = !(ready && lockedDesign != null && id == Dataset) && !busy && !active && !preparing;
                            if (ready)
                            {
                                manage.Content = Symbol("\uE74D");
                                ToolTipService.SetToolTip(manage, "删除本地数据");
                                AutomationProperties.SetName(manage, "删除 " + scale);
                            }
                            var details = Note(Details(item));
                            if (ready) ToolTipService.SetToolTip(details, item.Join("lengths", " / ") + " 轮");
                            var line = Line(Col(Txt(scale, 14, true), details), manage, choose);
                            var row = new Border { Child = line, Padding = new(20, 6, 10, 6), Style = AppStyle("DividerTopBorderStyle") };
                            if (id == Dataset)
                            {
                                var mark = new Border
                                {
                                    Width = 3, Height = 24,
                                    HorizontalAlignment = HorizontalAlignment.Left,
                                    VerticalAlignment = VerticalAlignment.Center,
                                    Background = AccentMarkerBrush,
                                    CornerRadius = new(2),
                                    Margin = new(6, 0, 0, 0)
                                };
                                var currentGrid = new Grid();
                                currentGrid.Children.Add(row);
                                currentGrid.Children.Add(mark);
                                rows.Children.Add(currentGrid);
                            }
                            else rows.Children.Add(row);
                        }
                        section.Margin = new(0, 0, 0, 6);
                        list.Children.Add(section);
                    }
                }

                search.TextChanged += (_, _) => { closedMatches.Clear(); Render(); scroll.ResetScroll(); };
                refreshLibrary = Render;
                Render();
                var root = Layout(Col(Line(Txt("数据集库", 23, true), count), box), scroll);
                root.Loaded += (_, _) => search.Focus(FocusState.Programmatic);
                return root;
            });
        }
        finally { refreshLibrary = null; }
        if (selected != null) { SelectDataset(selected); Home(); }
    }

    async Task EnvironmentDialog()
    {
        await Service(ServiceState is "stopped" or "failed" ? "refresh" : "");
        try
        {
            await ShowDialogWindowAsync(this, "环境与连接", 780, 680, w =>
            {
                var install = Combo();
                var info = Note();
                var where = CopyText("");
                var checkInfo = Txt();
                var launchCmd = CopyText(command);
                var copyCmd = Act("复制命令", () => { });
                copyCmd.Click += async (_, _) =>
                {
                    try
                    {
                        CopyToClipboard(launchCmd.Text);
                        copyCmd.Content = "已复制";
                        await Task.Delay(1500);
                        copyCmd.Content = "复制命令";
                    }
                    catch { }
                };
                var refresh = Btn(w, "重新检测", () => Service("refresh"));
                var check = Btn(w, "检查插件", () => Service("check"));
                var launch = Btn(w, "启动 DSH", () => Service("start"), true);
                var browse = Btn(w, "打开 DSH", () => Service("open"));
                var halt = Btn(w, "停止", () => Service("stop"));
                var manual = new PasswordBox { Password = link.Password, MinHeight = 32, PlaceholderText = "留空则自动连接（仅本次生效）" };
                var runtime = Note("正在检测运行环境…");
                string signature = "";
                bool populating = false;

                void PathHint()
                {
                    var ins = harness["installations"];
                    var chosen = install.SelectedIndex == 0
                        ? ins.Rows("items").FirstOrDefault(x => x.Str("id") == ins.Str("selectedId"))
                        : ins.Rows("items").ElementAtOrDefault(install.SelectedIndex - 1);
                    where.Text = chosen.Str("path", ins.Str("missing", "未发现可用安装。"));
                    var patchPath = Path.Combine(Engine.Root, "evaluation", "replay-web.patch.json");
                    launchCmd.Text = Engine.FormatInstallCommand(chosen, patchPath);
                }
                install.SelectionChanged += async (_, _) =>
                {
                    if (populating) return;
                    PathHint();
                    bool idle = ServiceState is "failed" or "stopped";
                    if (!idle || active || preparing) return;
                    var items = harness["installations"].Rows("items");
                    var id = install.SelectedIndex <= 0 ? "auto" : items.ElementAtOrDefault(install.SelectedIndex - 1)?.Str("id") ?? "auto";
                    await Safe(w, () => Service("select", new { id }));
                };

                void Sync()
                {
                    var ins = harness["installations"];
                    var items = ins.Rows("items");
                    string key = ins?.ToJsonString() ?? "";
                    if (signature != key)
                    {
                        signature = key;
                        populating = true;
                        try
                        {
                            install.Options(new[] { "自动选择" }.Concat(items.Select(i => i.Str("source") + "  " + i.Str("version") + (i.Str("kind") == "npx" ? "" : "  " + i.Str("path")))),
                                Array.FindIndex(items, i => i.Str("id") == ins.Str("choice")) + 1);
                        }
                        finally { populating = false; }
                    }
                    PathHint();
                    bool idle = ServiceState is "failed" or "stopped";
                    install.IsEnabled = refresh.IsEnabled = idle && !active && !preparing;
                    check.IsEnabled = launch.IsEnabled = install.IsEnabled && ins?["selectedId"] != null;
                    browse.IsEnabled = open.IsEnabled;
                    halt.IsEnabled = stop.IsEnabled;
                    info.Text = service.Text + "  " + harness.Str("error");
                    checkInfo.Text = harness["plugins"].Flag("warning") ? "存在插件兼容性警告，请在 Harness 中查看" :
                        harness["plugins"].Flag("checked") ? "插件检查通过，请在 Harness 核对开关状态" : "";
                }

                var apply = Act("保存", () => { link.Password = manual.Password.Trim(); w.Close(); }, true);
                apply.IsEnabled = !active && !preparing;
                var panel = Col(
                    Txt("本机 DeepSeek Harness", 21, true), runtime, Field("运行版本", install), where,
                    Row(refresh, check), checkInfo, Card(Col(info, Row(launch, browse, halt))),
                    Txt("手动连接", 16, true),
                    manual, Line(Note("手动启动命令"), copyCmd), launchCmd);
                var root = Layout(null, Scroll(panel), Line(Note("模型与插件状态由 Harness 统一管理"), apply));
                root.Loaded += async (_, _) =>
                {
                    try
                    {
                        var env = await engine.Call("environment");
                        runtime.Text = "评测引擎  " + env.Str("version") + "    " + env.Str("python");
                    }
                    catch (Exception e) { runtime.Text = "运行环境检查失败。" + e.Message; }
                };
                refreshConnection = Sync;
                SyncTimerInterval();
                Sync();
                return root;
            });
        }
        finally { refreshConnection = null; SyncTimerInterval(); }
        await Service();
    }

    int recordsRevision;
    async Task RefreshRecords()
    {
        int revision = ++recordsRevision;
        var rows = (await engine.Call("runs")).Rows("items");
        var index = await Task.Run(() => IndexExperiments(rows));
        if (revision != recordsRevision) return;
        histories = rows;
        experimentIndex = index;
        UpdateExperiments();
        recent.Children.Clear();
        if (histories.Length == 0) recent.Children.Add(Note("暂无评测记录"));
        foreach (var h in histories.Take(5))
        {
            recent.Children.Add(Card(Line(
                Col(Txt(h.Str("title") + "   ·   " + h.Join("labels"), 14, true),
                    Note(h.DisplayTime() + "     " + State(h.Str("status")) + "   " + h.Str("judged", "—") + " / " + h.Str("runs", "—") + " 已判   " + h.Str("experiment"))),
                Btn(this, "查看", () => ReadRun(h.Str("id")))), 10));
        }
    }

    abstract record HistoryEntry;
    sealed record HistoryDay(string Label) : HistoryEntry;
    sealed record HistoryRow(string Id, string Title, string Meta, string Labels, string TimeText, string FullTime,
        string StatusText, int Runs, int Judged, bool IsCurrent, Action<HistoryRow> Open, Func<HistoryRow, Task> Remove) : HistoryEntry;

    sealed class HistoryDayView : UserControl
    {
        readonly TextBlock label = new()
        {
            FontSize = 15,
            Margin = new(0, 14, 0, 6),
            TextWrapping = TextWrapping.Wrap,
            VerticalAlignment = VerticalAlignment.Center
        };
        public HistoryDayView()
        {
            IsTabStop = false;
            Content = label;
        }
        public void Bind(HistoryDay day) => label.Text = day.Label;
    }

    sealed class HistoryRowView : UserControl
    {
        readonly TextBlock time, title, meta, status, judged;
        readonly Button view, remove;
        readonly Window owner;
        HistoryRow? currentRow;
        bool viewBusy, removeBusy;
        public HistoryRow? CurrentRow => currentRow;

        public HistoryRowView(Window owner)
        {
            this.owner = owner;
            IsTabStop = true;
            var card = new Border
            {
                Style = AppStyle("CardBorderStyle"),
                Margin = new(0, 2, 0, 2),
                Padding = new(12, 8, 8, 8)
            };

            time = Note();
            time.Width = 58;
            title = Txt("", 15, true);
            meta = Note();
            var info = Col(title, meta);
            status = Txt("", 14, true);
            judged = Note();
            var result = Col(status, judged);
            result.Width = 110;
            result.VerticalAlignment = VerticalAlignment.Center;

            view = new Button { Content = "查看", Padding = new(12, 5, 12, 5), MinHeight = 32, Margin = new(2), VerticalAlignment = VerticalAlignment.Center };
            view.Click += (_, _) =>
            {
                if (viewBusy || currentRow is not { } target) return;
                viewBusy = true;
                try { target.Open(target); }
                finally { viewBusy = false; }
            };
            remove = new Button { Content = Symbol("\uE74D"), Padding = new(10, 5, 10, 5), MinHeight = 32, Margin = new(2), VerticalAlignment = VerticalAlignment.Center };
            ToolTipService.SetToolTip(remove, "删除记录");
            remove.Click += async (_, _) =>
            {
                if (removeBusy || currentRow is not { } target) return;
                removeBusy = true;
                try { await Safe(owner, () => target.Remove(target)); }
                finally { removeBusy = false; }
            };

            var g = new Grid { ColumnSpacing = 6 };
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            Grid.SetColumn(time, 0); Grid.SetColumn(info, 1); Grid.SetColumn(result, 2); Grid.SetColumn(view, 3); Grid.SetColumn(remove, 4);
            g.Children.Add(time); g.Children.Add(info); g.Children.Add(result); g.Children.Add(view); g.Children.Add(remove);
            card.Child = g;
            Content = card;
            KeyDown += async (_, e) =>
            {
                if (currentRow == null) return;
                if (e.Key == VirtualKey.Enter) { e.Handled = true; currentRow.Open(currentRow); }
                else if (e.Key == VirtualKey.Delete) { e.Handled = true; await Safe(owner, () => currentRow.Remove(currentRow)); }
            };
        }

        public void FocusView() => view.Focus(FocusState.Programmatic);

        public void Bind(HistoryRow row)
        {
            currentRow = row;
            time.Text = row.TimeText;
            ToolTipService.SetToolTip(time, row.FullTime);
            title.Text = row.Title;
            meta.Text = row.Meta;
            status.Text = row.StatusText;
            judged.Visible(row.Runs > 0);
            judged.Text = row.Runs > 0 ? $"已判 {row.Judged} / {row.Runs}" : "";
            view.Style = row.IsCurrent ? AppStyle("AccentButtonStyle") : null;
            AutomationProperties.SetName(remove, "删除 " + row.Title);
            AutomationProperties.SetName(view, "查看 " + row.Title);
            AutomationProperties.SetName(this, $"{row.Title} {row.StatusText}");
        }
    }

    sealed class HistoryElementFactory(Window owner) : IElementFactory
    {
        readonly Stack<HistoryDayView> dayPool = new();
        readonly Stack<HistoryRowView> rowPool = new();

        public UIElement GetElement(ElementFactoryGetArgs args)
        {
            if (args.Data is HistoryDay day)
            {
                var view = dayPool.Count > 0 ? dayPool.Pop() : new HistoryDayView();
                view.Bind(day);
                return view;
            }
            var rowView = rowPool.Count > 0 ? rowPool.Pop() : new HistoryRowView(owner);
            if (args.Data is HistoryRow row) rowView.Bind(row);
            return rowView;
        }

        public void RecycleElement(ElementFactoryRecycleArgs args)
        {
            if (args.Element is HistoryDayView dayView) dayPool.Push(dayView);
            else if (args.Element is HistoryRowView rowView) rowPool.Push(rowView);
        }
    }

    async Task History()
    {
        if (active || preparing) return;
        await RefreshRecords();
        string? selected = null;
        bool create = false;

        await ShowDialogWindowAsync(this, "评测记录", 920, 630, w =>
        {
            var repeater = new ItemsRepeater
            {
                Layout = new StackLayout { Spacing = 2 },
                ItemTemplate = new HistoryElementFactory(w)
            };
            var scroller = Scroll(repeater);
            var filter = Combo("全部状态", "已完成", "待复核", "未完成", "已终止");
            filter.MinWidth = 132;
            filter.Margin = new(12, 0, 0, 0);
            AutomationProperties.SetName(filter, "状态");
            var search = Input();
            search.Padding = new(34, 5, 8, 5);
            search.PlaceholderText = "搜索记录、批次、模型或版本";
            AutomationProperties.SetName(search, "搜索评测记录");
            var lens = Symbol("\uE721");
            lens.Margin = new(10, 0, 0, 0);
            lens.IsHitTestVisible = false;
            var box = new Grid();
            box.Children.Add(search); box.Children.Add(lens);
            var count = Note();
            var controls = Line(box, filter);
            controls.Margin = new(0, 14, 0, 10);
            var header = Col(Line(Txt("评测记录", 23, true), count), controls);
            var empty = Col();
            empty.VerticalAlignment = VerticalAlignment.Center;
            empty.HorizontalAlignment = HorizontalAlignment.Center;
            var body = new Grid();
            body.Children.Add(scroller);
            body.Children.Add(empty);

            bool allEmpty = false;
            List<HistoryEntry> currentEntries = [];
            Action<HistoryRow> openRow = row => { selected = row.Id; w.Close(); };
            Func<HistoryRow, Task>? removeRow = null;

            void Render(bool preserveScroll = false)
            {
                double? savedOffset = preserveScroll ? scroller.VerticalOffset : null;
                empty.Children.Clear();
                allEmpty = histories.Length == 0;
                controls.Visible(!allEmpty);
                var terms = search.Text.Split(' ', StringSplitOptions.RemoveEmptyEntries);
                var entries = new List<HistoryEntry>();
                int matches = 0;
                string day = "";
                foreach (var h in histories)
                {
                    var state = h.Str("status");
                    if (filter.SelectedIndex switch { 1 => state != "completed", 2 => h.Num("review") == 0, 3 => state != "failed", 4 => state != "cancelled", _ => false }) continue;
                    var title = h.Str("title");
                    var labels = h.Join("labels");
                    var meta = string.Join("    ", new[]
                    {
                        labels, h.Str("experiment"), h.Join("models"),
                        h.Str("harnessVersion") == "" ? "" : "Harness " + h.Str("harnessVersion")
                    }.Where(v => v != ""));
                    var fullTime = h.DisplayTime();
                    if (terms.Any(x => !(title + " " + meta + " " + fullTime).Contains(x, StringComparison.OrdinalIgnoreCase))) continue;
                    matches++;
                    var date = DateTime.TryParse(h.Str("startedAt"), out var dt) ? dt.ToLocalTime() : DateTime.MinValue;
                    var key = date == DateTime.MinValue ? "日期未知" : date.Date == DateTime.Today ? "今天" :
                        date.Date == DateTime.Today.AddDays(-1) ? "昨天" : date.ToString("yyyy 年 M 月 d 日");
                    if (day != key) { day = key; entries.Add(new HistoryDay(day)); }
                    var id = h.Str("id");
                    var statusText = h.Num("review") > 0 && state == "completed" ? $"{h.Num("review")} 题待复核" : State(state);
                    entries.Add(new HistoryRow(
                        id, title, meta, labels,
                        date == DateTime.MinValue ? "—" : date.ToString("HH:mm"),
                        fullTime, statusText, h.Num("runs"), h.Num("judged"),
                        id == current, openRow, removeRow!));
                }
                currentEntries = entries;
                repeater.ItemsSource = entries;
                if (savedOffset.HasValue)
                {
                    double offset = savedOffset.Value;
                    w.DispatcherQueue.TryEnqueue(() =>
                        scroller.ChangeView(null, Math.Min(offset, scroller.ScrollableHeight), null, disableAnimation: true));
                }
                count.Text = allEmpty ? "" : matches == histories.Length ? $"共 {matches} 条" : $"匹配 {matches} / {histories.Length} 条";
                scroller.Visible(matches > 0);
                if (matches != 0) return;
                var glyph = Symbol(allEmpty ? "\uE81C" : "\uE721", 38);
                glyph.Opacity = .65;
                glyph.Margin = new(0, 0, 0, 14);
                var titleText = Txt(allEmpty ? "暂无评测记录" : "没有匹配的记录", 20, true);
                var detail = Note(allEmpty ? "完成评测后，可在此查看结果、对比组别与导出报告" : "请更换关键词或清除筛选");
                var action = Act(allEmpty ? "新建评测" : "清除筛选", () =>
                {
                    if (allEmpty) { create = true; w.Close(); }
                    else { search.Text = ""; filter.SelectedIndex = 0; search.Focus(FocusState.Programmatic); }
                }, allEmpty);
                action.Margin = new(0, 16, 0, 32);
                foreach (var item in new FrameworkElement[] { glyph, titleText, detail, action })
                {
                    item.HorizontalAlignment = HorizontalAlignment.Center;
                    empty.Children.Add(item);
                }
            }

            removeRow = async row =>
            {
                if (!await ConfirmAsync(w, $"删除「{row.Title}」的本地记录？\n{row.FullTime}  ·  {row.Labels}\n此操作不可撤销（保留 Harness 会话）。")) return;
                await engine.Call("runs/" + row.Id, null, "DELETE");
                if (current == row.Id) Home();
                await RefreshRecords();
                Render(preserveScroll: true);
                refreshStorage?.Invoke();
            };

            search.KeyDown += (_, e) =>
            {
                if (e.Key != VirtualKey.Down || currentEntries.Count == 0) return;
                int firstIndex = currentEntries.FindIndex(entry => entry is HistoryRow);
                if (firstIndex < 0) return;
                e.Handled = true;
                if (repeater.GetOrCreateElement(firstIndex) is HistoryRowView rowView)
                    rowView.FocusView();
            };

            search.TextChanged += (_, _) => { Render(); scroller.ResetScroll(); };
            filter.SelectionChanged += (_, _) => { Render(); scroller.ResetScroll(); };
            Render();
            return Layout(header, body);
        });

        if (create) { Home(); revealSettings(); entry.Focus(FocusState.Programmatic); }
        if (selected != null) { Navigate(0); await ReadRun(selected); }
    }

    async Task Preview()
    {
        if (active || preparing) return;
        preparing = true;
        Locked();
        try
        {
            var c = await Config();
            var result = await engine.Call("paper", c);
            paperKey = Key(c);
            paperId = result.Str("id");
            var sections = result.Rows("sections");
            estimate.Text = $"试卷已保存  ·  每组每次 {result.Num("total")} 题";
            await ShowDialogWindowAsync(this, "原文试卷", 880, 700, _ =>
            {
                var choose = Combo(sections.Select(s => s.Str("id") + "   ·   " + s.Rows("questions").Length + " 题").ToArray());
                var list = Col();
                var scroller = Scroll(list);
                var page = Note();
                int index = 0;
                Button prev = null!, next = null!;
                prev = Act("上一页", () => { index--; Render(); });
                next = Act("下一页", () => { index++; Render(); });
                void Render()
                {
                    var rows = sections[choose.SelectedIndex].Rows("questions");
                    list.Children.Clear();
                    scroller.ResetScroll();
                    int i = index * 8;
                    foreach (var q in rows.Skip(i).Take(8))
                    {
                        var evidence = q.Rows("evidence");
                        var text = string.Join("、", evidence.Select(e => "原文 " + e.Str("originalTurn") + " → 回放 " + e.Str("replayTurn")));
                        int distance = q.Num("turn") - evidence.Select(e => e.Num("replayTurn")).DefaultIfEmpty().Max();
                        list.Children.Add(Card(Col(
                            Note($"{++i}   {q.Str("origin")}  ·  {q.Str("category")}   第 {q.Str("turn")} 轮"),
                            Txt(q.Str("text"), 15, true),
                            CopyText("参考答案   " + q.Join("expected")),
                            Note($"证据   {text}   ·   距最近证据 {distance} 轮"))));
                    }
                    page.Text = $"第 {index + 1} / {Math.Max(1, (rows.Length + 7) / 8)} 页";
                    prev.IsEnabled = index > 0;
                    next.IsEnabled = i < rows.Length;
                }
                choose.SelectionChanged += (_, _) => { index = 0; Render(); };
                Render();
                return Layout(Col(Txt(estimate.Text, 18, true), choose), scroller,
                    Col(Line(page, prev, next), CopyText(paperId + "\n" + result.Str("path"))));
            });
        }
        finally { preparing = false; Locked(); }
    }
}
