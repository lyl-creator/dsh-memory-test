using Microsoft.UI.Xaml.Automation;

namespace Dsh;

internal sealed partial class Workbench : Window
{
    readonly Engine engine;
    readonly Action revealSettings;
    readonly Action<bool> showConfiguration;
    readonly ContentControl workspace = new()
    {
        HorizontalContentAlignment = HorizontalAlignment.Stretch,
        VerticalContentAlignment = VerticalAlignment.Stretch
    };
    bool runningExperiment;
    static SolidColorBrush? dotReadyBrush, dotWarnBrush, dotFailBrush, dotIdleBrush;
    static SolidColorBrush DotReadyBrush => dotReadyBrush ??= new(Windows.UI.Color.FromArgb(255, 16, 163, 74));
    static SolidColorBrush DotWarnBrush => dotWarnBrush ??= new(Windows.UI.Color.FromArgb(255, 217, 119, 6));
    static SolidColorBrush DotFailBrush => dotFailBrush ??= new(Windows.UI.Color.FromArgb(255, 220, 62, 66));
    static SolidColorBrush DotIdleBrush => dotIdleBrush ??= new(Windows.UI.Color.FromArgb(255, 138, 138, 138));
    readonly TextBlock serviceDot = new() { Text = "●", FontSize = 10, VerticalAlignment = VerticalAlignment.Center, Margin = new(0, 0, 5, 0) };
    readonly TextBlock service = Note("检测中…"), status = Note(), readyTitle = Txt("", 26, true),
        summaryLine = Note(), planInfo = Txt(), dataInfo = Txt(), connInfo = Txt(), groupInfo = Txt();
    readonly StackPanel recent = Col(), config = Col();
    readonly Button start, open, stop, run, cancel, records;
    readonly PasswordBox link = new() { MinHeight = 32 };
    readonly DispatcherTimer timer = new() { Interval = TimeSpan.FromSeconds(1) };
    JsonObject harness = new();
    JsonObject[] catalog = [], histories = [];
    bool loading = true, active, polling, preparing, downloads, allowClose, confirmingClose;
    TextBlock? settingsConnNote;
    string? current;
    int tick;
    readonly ScrollViewer overview;
    readonly Grid progressPage;
    readonly ComboBox theme = Combo("跟随系统", "浅色", "深色");
    readonly TextBox log = new()
    {
        IsReadOnly = true,
        AcceptsReturn = true,
        TextWrapping = TextWrapping.Wrap,
        FontFamily = MonoFont
    };
    readonly ScrollViewer logScroll;
    readonly ProgressBar progress = new() { Height = 6, Margin = new(0, 10, 0, 10) };
    readonly TextBlock phase = Txt("", 19, true), elapsedText = Note();
    DateTimeOffset? runStartedAt;

    public Workbench(Engine engine)
    {
        this.engine = engine;
        PrepareWindow(this, "DSH 记忆评测", 1380, 940);

        theme.SelectedIndex = ThemeMode == "dark" ? 2 : ThemeMode == "light" ? 1 : 0;
        AutomationProperties.SetName(theme, "主题");
        theme.SelectionChanged += async (_, _) => await Safe(this, async () =>
        {
            var name = theme.SelectedIndex switch { 1 => "light", 2 => "dark", _ => "system" };
            Theme(name);
            await engine.Call("theme", new { theme = name });
        });

        start = Btn(this, "启动 DSH", () => Service("start"));
        open = Btn(this, "打开 DSH", () => Service("open"));
        stop = Btn(this, "停止", () => Service("stop"));
        run = Btn(this, "开始评测", () => Run(false), true);
        run.MinHeight = 38;
        run.HorizontalAlignment = HorizontalAlignment.Stretch;
        cancel = Btn(this, "终止测试", async () =>
        {
            if (active && current != null && await ConfirmAsync(this, "确定终止本次评测？未完成的会话将被保留。"))
            {
                await engine.Call("runs/" + current + "/cancel", new { });
                cancel!.IsEnabled = false;
                phase.Text = "正在终止…";
            }
        });
        logScroll = Scroll(log);
        elapsedText.Margin = new(0, 0, 8, 0);
        progressPage = Layout(Col(Line(phase, elapsedText, cancel), progress, Txt("运行日志", 16, true)), logScroll);

        records = Btn(this, "评测记录", async () => { Navigate(0); await History(); });
        var library = Btn(this, "数据集库", Library);
        library.IsEnabled = false;

        LoadPreferences();
        BuildForm();
        var settingsScroll = Scroll(config);

        var grid = new Grid();
        var settingsColumn = new ColumnDefinition { Width = new GridLength(394) };
        var settingsRow = new RowDefinition { Height = new GridLength(0) };
        grid.ColumnDefinitions.Add(settingsColumn);
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.RowDefinitions.Add(settingsRow);
        grid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });

        var serviceStatus = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        serviceStatus.Children.Add(serviceDot);
        serviceStatus.Children.Add(service);
        var connection = Line(serviceStatus, start, open, stop);
        connection.Margin = new(0, 0, 0, 4);
        var footerContent = new StackPanel();
        footerContent.Children.Add(connection);
        footerContent.Children.Add(run);
        var footer = new Border
        {
            Child = footerContent,
            Style = AppStyle("DividerTopBorderStyle"),
            Margin = new(0, 4, 12, 0),
            Padding = new(0, 8, 0, 0)
        };

        var title = Txt("评测配置", 18, true);
        bool compact = false, expanded = true;
        var form = Layout(null, settingsScroll, footer);
        Button toggle = null!;
        toggle = Act("收起配置", () => Expand(!expanded));
        var leftHeader = Line(title, toggle);
        leftHeader.MinHeight = 36;
        leftHeader.Margin = new(0, 0, 0, 6);
        var left = new Border { Child = Layout(leftHeader, form) };
        var resultPane = new Border { Child = workspace, Style = AppStyle("LayerBorderStyle") };
        var rightBar = new Border { Child = Line(new Border(), library, records) };
        var right = Layout(rightBar, resultPane);

        grid.Children.Add(left);
        grid.Children.Add(right);
        Grid.SetColumn(right, 1);

        void Expand(bool value)
        {
            expanded = value;
            form.Visible(!compact || expanded);
            toggle.Content = expanded ? "收起配置" : "展开配置";
            toggle.Visible(compact);
            settingsRow.Height = !compact ? new GridLength(0) :
                expanded ? new GridLength(0.55, GridUnitType.Star) : GridLength.Auto;
            settingsRow.MinHeight = compact && expanded ? 186 : 0;
        }

        void LayoutPanes(bool narrow)
        {
            compact = narrow;
            settingsColumn.Width = new GridLength(narrow ? 0 : 394);
            Grid.SetRow(left, 0);
            Grid.SetRowSpan(left, narrow ? 1 : 2);
            Grid.SetColumn(left, 0);
            Grid.SetColumnSpan(left, narrow ? 2 : 1);
            Grid.SetRow(right, narrow ? 1 : 0);
            Grid.SetRowSpan(right, narrow ? 1 : 2);
            Grid.SetColumn(right, narrow ? 0 : 1);
            Grid.SetColumnSpan(right, narrow ? 2 : 1);
            left.Padding = narrow ? new(14, 8, 14, 6) : new(16, 10, 12, 14);
            rightBar.Padding = narrow ? new(14, 2, 14, 6) : new(2, 10, 14, 6);
            resultPane.Margin = narrow ? new(14, 0, 14, 12) : new(2, 0, 14, 14);
            resultPane.Padding = narrow ? new(12, 6, 4, 8) : new(18, 12, 6, 12);
            Expand(expanded);
        }
        LayoutPanes(false);
        grid.SizeChanged += (_, e) =>
        {
            if (e.NewSize.Width > 0 && (e.NewSize.Width < 890) != compact)
                LayoutPanes(e.NewSize.Width < 890);
        };
        showConfiguration = Expand;
        revealSettings = () => { Navigate(0); Expand(true); settingsScroll.ResetScroll(); };

        var root = new Border
        {
            RequestedTheme = CurrentElementTheme(),
            Child = BuildNavigation(grid)
        };
        Content = root;

        static Border Check(string glyph, TextBlock text, Button action)
        {
            var symbol = Symbol(glyph, 17);
            symbol.Margin = new(2, 0, 12, 0);
            var g = new Grid { ColumnSpacing = 4 };
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            Grid.SetColumn(symbol, 0);
            Grid.SetColumn(text, 1);
            Grid.SetColumn(action, 2);
            g.Children.Add(symbol);
            g.Children.Add(text);
            g.Children.Add(action);
            return new Border { Child = g, Padding = new(0, 6, 0, 6), Style = AppStyle("DividerBottomBorderStyle") };
        }

        var checks = Col(
            Check("\uE8F1", dataInfo, Btn(this, "管理数据集", Library)),
            Check("\uE839", connInfo, Btn(this, "连接设置", EnvironmentDialog)),
            Check("\uE774", groupInfo, Act("选择组别", () => { revealSettings(); group.StartBringIntoView(); group.Focus(FocusState.Programmatic); })));

        static TextBlock Section(string text)
        {
            var t = Txt(text, 18, true);
            t.Margin = new(0, 24, 0, 8);
            return t;
        }

        planInfo.LineHeight = 26;
        var all = Btn(this, "查看全部", History);
        all.Margin = new(0, 16, 0, 4);
        overview = Scroll(Col(readyTitle, summaryLine, Section("运行前检查"), checks, Section("评测计划"),
            planInfo, status, Line(Section("最近评测"), all), recent));
        workspace.Content = overview;

        timer.Tick += async (_, _) => await Poll();
        Locked();

        root.Loaded += async (_, _) => await Safe(this, async () =>
        {
            await RefreshDatasets();
            loading = false;
            library.IsEnabled = true;
            SelectDataset("chat-112");
            UpdateForm();
            Locked();
            SyncTimerInterval();
            timer.Start();
            await Task.WhenAll(RefreshRecords(), Service());
        });

        AppWindow.Closing += (_, e) =>
        {
            if (allowClose || !(active || downloads || preparing))
            {
                timer.Stop();
                return;
            }
            e.Cancel = true;
            if (confirmingClose) return;
            confirmingClose = true;
            bool isRunningTest = active;
            DispatcherQueue.TryEnqueue(async () =>
            {
                try
                {
                    string title = isRunningTest ? "评测正在进行" : "任务正在进行";
                    string msg = isRunningTest
                        ? "当前评测尚未结束，关闭窗口将终止本次测试（未完成的会话将被保留）。确定要退出吗？"
                        : "当前仍有准备或下载任务正在执行，关闭窗口将中断任务。确定要退出吗？";
                    string primary = isRunningTest ? "终止并退出" : "中断并退出";
                    string close = isRunningTest ? "继续评测" : "取消";
                    if (await ConfirmAsync(this, msg, title, primary, close))
                    {
                        if (active && current != null)
                        {
                            try { await engine.Call("runs/" + current + "/cancel", new { }); }
                            catch { }
                        }
                        allowClose = true;
                        timer.Stop();
                        Close();
                    }
                }
                finally { confirmingClose = false; }
            });
        };
    }

    string ServiceState => harness.Str("state", "stopped");

    void Locked()
    {
        bool blocked = active || preparing || loading, idle = ServiceState is "stopped" or "failed";
        SetPanelEnabled(config, !blocked);
        records.IsEnabled = !blocked;
        run.IsEnabled = !blocked && (entry.SelectedIndex != 1 || lockedDesign != null);
        start.IsEnabled = !blocked && idle;
        open.IsEnabled = ServiceState == "ready";
        stop.IsEnabled = !blocked && !idle && ServiceState != "stopping";
        SetPanelEnabled(recent, !blocked);
    }

    static void SetPanelEnabled(Panel panel, bool enabled)
    {
        foreach (var child in panel.Children)
        {
            if (child is Control c) c.IsEnabled = enabled;
            else if (child is Panel p) SetPanelEnabled(p, enabled);
            else if (child is Border b && b.Child is Panel inner) SetPanelEnabled(inner, enabled);
            else if (child is Border b2 && b2.Child is Control innerCtrl) innerCtrl.IsEnabled = enabled;
        }
    }

    string serviceSignature = "";
    void SyncTimerInterval()
    {
        var interval = active || downloads || ServiceState is "starting" or "stopping" or "checking"
            ? TimeSpan.FromSeconds(1)
            : refreshConnection != null
                ? TimeSpan.FromSeconds(4)
                : TimeSpan.FromSeconds(15);
        if (timer.Interval != interval) timer.Interval = interval;
    }

    async Task Service(string action = "", object? body = null)
    {
        int seq = ++serviceSequence;
        var r = await engine.Call("harness" + (action == "" ? "" : "/" + action), action == "" ? null : body ?? new { });
        if (seq != serviceSequence) return;
        harness = r;
        SyncTimerInterval();
        string sig = r.ToJsonString() + "|" + (link.Password.Length > 0 ? "1" : "0");
        if (action == "" && sig == serviceSignature) return;
        serviceSignature = sig;
        var state = ServiceState switch
        {
            "ready" => "已连接",
            "failed" => "启动失败",
            "starting" => "启动中",
            "checking" => "检查中",
            "stopping" => "停止中",
            _ => "未启动"
        };
        service.Text = state;
        serviceDot.Foreground = ServiceState switch
        {
            "ready" => DotReadyBrush,
            "starting" or "checking" or "stopping" => DotWarnBrush,
            "failed" => DotFailBrush,
            _ => DotIdleBrush
        };
        var installs = r["installations"];
        var selected = installs.Rows("items").FirstOrDefault(x => x.Str("id") == installs.Str("selectedId"));
        string detail = selected != null ? selected.Str("source") + " " + selected.Str("version") : installs.Str("missing", "未检测到安装");
        var msg = r.Str("error");
        connInfo.Text = link.Password.Length > 0 ? "已设手动地址（运行时验证）" : $"{detail}  ·  {state}  {msg}";
        if (settingsConnNote != null) settingsConnNote.Text = connInfo.Text;
        ToolTipService.SetToolTip(service, connInfo.Text);
        if (msg != "" && action != "") status.Text = msg;
        Locked();
        refreshConnection?.Invoke();
    }

    int serviceSequence;
    Action? refreshConnection;

    async Task Poll()
    {
        if (polling || loading) return;
        polling = true;
        try
        {
            if (active && current != null) await ReadRun(current);
            if (downloads && !active && await RefreshDatasets())
            {
                refreshLibrary?.Invoke();
                refreshStorage?.Invoke();
            }
            bool busy = active || downloads;
            if (!busy || ++tick % 4 == 0 || ServiceState is "starting" or "stopping" or "checking") await Service();
        }
        catch (Exception e) { status.Text = phase.Text = "连接异常，正在重试。" + e.Message; }
        finally { polling = false; }
    }

    void Home()
    {
        if (active || preparing) return;
        bool returning = pageIndex == 0 && !ReferenceEquals(workspace.Content, overview);
        Navigate(0);
        openSequence++;
        current = null;
        runStartedAt = null;
        elapsedText.Text = "";
        status.Text = "";
        progress.IsIndeterminate = false;
        progress.Value = 0;
        workspace.Content = overview;
        if (returning) { showConfiguration(true); PlayEntrance(overview); }
        overview.ResetScroll();
    }

    async Task Run(bool rescore)
    {
        if (active || loading || preparing) return;
        openSequence++;
        if (!rescore && entry.SelectedIndex == 0 && (ExperimentName == "" || histories.Any(h => h.Str("experiment") == ExperimentName)))
            throw new Exception("请填写未使用的实验名称，或选择继续已有实验。");
        if (!rescore && entry.SelectedIndex == 1 && lockedDesign == null) throw new Exception("请选择已有实验。");
        if (!rescore && lockedDesign != null && Members(lockedDesign).Any(h => h.Str("variant") == groups[group.SelectedIndex])
            && !await ConfirmAsync(this, "这组已经完成，仍要重新测试并保留两份记录吗？")) return;
        if (link.Password.Trim() == "" && ServiceState != "ready") { await EnvironmentDialog(); return; }
        if (rescore && !await ConfirmAsync(this, "将使用本机 Harness 重新评分并生成一份新记录。继续？")) return;
        preparing = true;
        Locked();
        try
        {
            var body = rescore
                ? new JsonObject { ["id"] = current, ["judgeModel"] = string.IsNullOrWhiteSpace(judge.Text) ? lastSummary?.Str("judgeModel") : judge.Text.Trim() }
                : await Config();
            body["webUrl"] = link.Password.Trim();
            body["archiveSessions"] = archive.IsChecked == true;
            var reply = await engine.Call(rescore ? "rescore" : "runs", body);
            runningExperiment = !rescore && entry.SelectedIndex != 2;
            current = reply.Str("id");
            runStartedAt = DateTimeOffset.Now;
            elapsedText.Text = "已耗时 00:00";
            active = true;
            SyncTimerInterval();
            phase.Text = rescore ? "正在重新评分" : "正在准备评测";
            log.Text = "";
            progress.IsIndeterminate = true;
            cancel.IsEnabled = true;
            workspace.Content = progressPage;
            PlayEntrance(progressPage);
        }
        finally { preparing = false; Locked(); }
    }

    int openSequence;
    async Task ReadRun(string id)
    {
        int seq = ++openSequence;
        var r = await engine.Call("runs/" + id);
        if (seq != openSequence || active && current != id) return;
        current = id;
        if (r.Str("status") == "running")
        {
            if (runStartedAt == null && DateTimeOffset.TryParse(r.Str("startedAt"), out var st)) runStartedAt = st;
            if (runStartedAt is { } startAt)
            {
                var span = DateTimeOffset.Now - startAt;
                elapsedText.Text = "已耗时 " + (span.TotalHours >= 1 ? span.ToString(@"hh\:mm\:ss") : span.ToString(@"mm\:ss"));
            }
            var turn = r["turn"] ?? r;
            int done = turn.Num("done"), total = turn.Num("total");
            if (r["scoring"] is JsonArray score) { done = score[0]!.GetValue<int>(); total = score[1]!.GetValue<int>(); }
            phase.Text = r.Flag("cancelling") ? "正在终止…" : r.Flag("archiving") ? "正在归档会话…" :
                (r["scoring"] != null ? "语义判分" : r["turn"] != null ? "回放轮次" : "评测进度") + (total > 0 ? $"   {done} / {total}" : "");
            cancel.IsEnabled = !r.Flag("cancelling") && !r.Flag("archiving");
            progress.IsIndeterminate = total <= 0;
            progress.Value = total > 0 ? 100.0 * done / total : 0;
            var text = r.Str("log");
            if (log.Text != text)
            {
                bool follow = logScroll.ScrollableHeight - logScroll.VerticalOffset < 24;
                log.Text = text;
                if (follow) logScroll.ChangeView(null, logScroll.ScrollableHeight, null, disableAnimation: true);
            }
            return;
        }
        bool advance = active && runningExperiment;
        active = false;
        runningExperiment = false;
        runStartedAt = null;
        elapsedText.Text = "";
        SyncTimerInterval();
        progress.IsIndeterminate = false;
        progress.Value = 0;
        refreshStorage?.Invoke();
        preparing = true;
        Locked();
        try { ShowResults(r); await RefreshRecords(); }
        finally { preparing = false; Locked(); }
        if (advance) await Safe(this, () => ContinueExperiment(r));
    }
}
