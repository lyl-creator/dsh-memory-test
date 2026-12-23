using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Media.Animation;

namespace Dsh;

internal sealed partial class Workbench
{
    readonly NavigationView nav = new()
    {
        PaneDisplayMode = NavigationViewPaneDisplayMode.LeftCompact,
        OpenPaneLength = 204,
        CompactPaneLength = 48,
        IsBackButtonVisible = NavigationViewBackButtonVisible.Collapsed,
        IsSettingsVisible = false,
        IsPaneOpen = false,
        IsTitleBarAutoPaddingEnabled = false
    };
    readonly Grid pageHost = new();
    readonly List<NavigationViewItem> navItems = [];
    UIElement[] pages = [];
    int pageIndex = -1;
    static string DataRoot => Path.Combine(Engine.Root, "data");
    static string PrefFile => Path.Combine(DataRoot, "preferences.json");
    JsonObject prefs = new();

    void LoadPreferences()
    {
        try { if (File.Exists(PrefFile)) prefs = JsonNode.Parse(File.ReadAllText(PrefFile))!.AsObject(); }
        catch (Exception ex) when (ex is JsonException or IOException or InvalidOperationException) { prefs = new(); }
        prefs.Remove("motion");
        prefs.Remove("smooth");
        archive.IsChecked = prefs.Flag("archive");
        repeat.Text = prefs.Str("repeat", "1");
        judge.Text = prefs.Str("judge");
    }

    UIElement BuildNavigation(FrameworkElement home)
    {
        NavigationViewItem MakeItem(string label, string glyph, int index, bool footer)
        {
            var item = new NavigationViewItem
            {
                Content = label,
                Icon = new FontIcon { Glyph = glyph, FontFamily = IconFont },
                Tag = index
            };
            ToolTipService.SetToolTip(item, label);
            AutomationProperties.SetName(item, label);
            navItems.Add(item);
            if (footer) nav.FooterMenuItems.Add(item);
            else nav.MenuItems.Add(item);
            return item;
        }

        MakeItem("主页", "\uE80F", 0, footer: false);
        MakeItem("检查更新", "\uE895", 1, footer: true);
        MakeItem("设置", "\uE713", 2, footer: true);

        pages = [home, UpdatePage(), Preferences()];
        pageHost.Transitions = [new EntranceThemeTransition { FromVerticalOffset = 14 }];
        nav.Content = pageHost;
        nav.ItemInvoked += (_, args) =>
        {
            if (args.InvokedItemContainer?.Tag is not int index) return;
            if (index == 0 && !active && !preparing) { Home(); showConfiguration(true); }
            else Navigate(index);
            if (nav.IsPaneOpen) nav.IsPaneOpen = false;
        };
        Navigate(0);
        return nav;
    }

    void Navigate(int index)
    {
        if (pageIndex == index) return;
        if (pageIndex >= 0) pages[pageIndex].Visible(false);
        pageIndex = index;
        if (!pageHost.Children.Contains(pages[index]))
        {
            PlayEntrance(pages[index]);
            pageHost.Children.Add(pages[index]);
        }
        pages[index].Visible(true);
        nav.SelectedItem = navItems[index];
        if (index == 2) refreshStorage?.Invoke();
    }

    static UIElement PageBody(string title, string? subtitle = null, params UIElement[] children)
    {
        var head = Txt(title, 28, true);
        head.Margin = new(0, 0, 0, string.IsNullOrWhiteSpace(subtitle) ? 4 : 2);
        var body = Col(head);
        if (!string.IsNullOrWhiteSpace(subtitle))
        {
            var sub = Note(subtitle);
            sub.Margin = new(0, 0, 0, 6);
            body.Children.Add(sub);
        }
        body.HorizontalAlignment = HorizontalAlignment.Stretch;
        body.Margin = new(28, 12, 16, 40);
        foreach (var item in children) body.Children.Add(item);
        return Scroll(body);
    }

    static TextBlock SettingsSection(string title)
    {
        var t = Txt(title, 14, true);
        t.Margin = new(2, 20, 0, 8);
        return t;
    }

    static Border SettingsGroup(params UIElement[] rows)
    {
        var card = new Border
        {
            Child = Col(rows),
            Style = AppStyle("CardBorderStyle"),
            Padding = new(0),
            Margin = new(0, 0, 0, 4)
        };
        return card;
    }

    static Border SettingsRow(string glyph, string title, TextBlock? description, FrameworkElement control, bool first = false)
    {
        var icon = new FontIcon
        {
            Glyph = glyph,
            FontFamily = IconFont,
            FontSize = 18,
            Opacity = 0.88,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new(2, 0, 16, 0)
        };
        var heading = Txt(title, 14, true);
        heading.Margin = new(0);
        var text = Col(heading);
        if (description != null && !string.IsNullOrEmpty(description.Text))
        {
            description.FontSize = 12;
            description.Margin = new(0, 2, 0, 0);
            text.Children.Add(description);
        }
        text.VerticalAlignment = VerticalAlignment.Center;
        control.VerticalAlignment = VerticalAlignment.Center;
        control.Margin = new(16, 0, 0, 0);

        var grid = new Grid();
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(icon, 0);
        Grid.SetColumn(text, 1);
        Grid.SetColumn(control, 2);
        grid.Children.Add(icon);
        grid.Children.Add(text);
        grid.Children.Add(control);

        return new Border
        {
            Child = grid,
            Padding = new(18, 13, 18, 13),
            Style = first ? null : AppStyle("DividerTopBorderStyle")
        };
    }

    static Border SettingsRow(string glyph, string title, string? description, FrameworkElement control, bool first = false) =>
        SettingsRow(glyph, title, string.IsNullOrEmpty(description) ? null : Note(description), control, first);

    UIElement Preferences()
    {
        var autoSwitch = new ToggleSwitch
        {
            IsOn = archive.IsChecked == true,
            OnContent = "开",
            OffContent = "关",
            MinWidth = 0,
            HorizontalAlignment = HorizontalAlignment.Right
        };
        AutomationProperties.SetName(autoSwitch, "自动归档会话");

        var times = Input(repeat.Text);
        times.Width = 100;
        times.HorizontalAlignment = HorizontalAlignment.Right;
        AutomationProperties.SetName(times, "重复次数");

        var model = Input(judge.Text);
        model.Width = 260;
        model.HorizontalAlignment = HorizontalAlignment.Right;
        model.PlaceholderText = "留空沿用被测模型";
        AutomationProperties.SetName(model, "裁判模型");

        theme.Width = 168;
        theme.HorizontalAlignment = HorizontalAlignment.Right;

        settingsConnNote = Note(string.IsNullOrEmpty(connInfo.Text) ? "正在检测本机 DeepSeek Harness…" : connInfo.Text);

        var saved = Note();
        saved.Margin = new(0);
        void Store()
        {
            Directory.CreateDirectory(DataRoot);
            var temp = PrefFile + "." + Guid.NewGuid() + ".tmp";
            try { File.WriteAllText(temp, prefs.ToJsonString()); File.Move(temp, PrefFile, true); }
            finally { File.Delete(temp); }
        }
        var reset = Act("恢复默认", () =>
        {
            times.Text = "1";
            model.Text = "";
            autoSwitch.IsOn = false;
            saved.Text = "已填入默认值，点击「保存默认值」生效";
        });
        var apply = Act("保存默认值", () =>
        {
            try
            {
                prefs["repeat"] = Number(times, "重复次数").ToString();
                prefs["judge"] = model.Text.Trim();
                prefs["archive"] = autoSwitch.IsOn;
                Store();
                if (!active && !preparing && lockedDesign == null)
                {
                    repeat.Text = prefs.Str("repeat", "1");
                    judge.Text = prefs.Str("judge");
                    archive.IsChecked = autoSwitch.IsOn;
                    saved.Text = "已保存并立即生效";
                }
                else
                {
                    saved.Text = "已保存，下次新建评测生效";
                }
            }
            catch (Exception ex) { _ = AlertAsync(this, ex.Message); }
        }, true);
        var footerRow = new Border
        {
            Child = Line(saved, reset, apply),
            Padding = new(18, 10, 18, 10),
            Style = AppStyle("DividerTopBorderStyle")
        };

        var version = typeof(Workbench).Assembly.GetName().Version!.ToString(3);
        var aboutActions = Row(
            Act("GitHub 仓库", () => Launch(Releases.Repository)),
            Btn(this, "检查更新", async () => { Navigate(1); await checkLatest(); }));

        return PageBody("设置", null,
            SettingsSection("外观"),
            SettingsGroup(
                SettingsRow("\uE790", "应用主题", (string?)null, theme, first: true)),
            SettingsSection("本机服务"),
            SettingsGroup(
                SettingsRow("\uE839", "DeepSeek Harness", settingsConnNote, Btn(this, "环境与连接", EnvironmentDialog), first: true)),
            SettingsSection("评测默认值"),
            SettingsGroup(
                SettingsRow("\uE8EE", "默认重复次数", "新建评测时每段对话默认重复运行的次数", times, first: true),
                SettingsRow("\uE99A", "默认裁判模型", "用于语义判分的模型标识，留空则沿用被测模型", model),
                SettingsRow("\uE7B8", "自动归档会话", "评测完成后自动归档本次创建的测试与裁判会话", autoSwitch),
                footerRow),
            SettingsSection("数据管理"),
            StoragePanel(),
            SettingsSection("关于"),
            SettingsGroup(
                SettingsRow("\uE946", "DSH 记忆评测", $"版本 {version} · Windows x64 · 作者 lyl-creator", aboutActions, first: true)));
    }
}
