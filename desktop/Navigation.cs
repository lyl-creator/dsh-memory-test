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

    UIElement BuildNavigation(FrameworkElement bar, FrameworkElement home)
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
        nav.Content = Layout(bar, pageHost);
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

    static UIElement PageBody(string title, params UIElement[] children)
    {
        var body = Col(Txt(title, 28, true));
        body.Margin = new(24, 12, 24, 32);
        foreach (var item in children) body.Children.Add(item);
        return Scroll(body);
    }

    UIElement Preferences()
    {
        var auto = new CheckBox { Content = "完成后自动归档会话", IsChecked = archive.IsChecked, Margin = new(0, 10, 0, 8) };
        var times = Input(repeat.Text);
        var model = Input(judge.Text);
        var saved = Note();
        void Store()
        {
            Directory.CreateDirectory(DataRoot);
            var temp = PrefFile + "." + Guid.NewGuid() + ".tmp";
            try { File.WriteAllText(temp, prefs.ToJsonString()); File.Move(temp, PrefFile, true); }
            finally { File.Delete(temp); }
        }
        var apply = Act("保存默认值", () =>
        {
            try
            {
                prefs["repeat"] = Number(times, "重复次数").ToString();
                prefs["judge"] = model.Text.Trim();
                prefs["archive"] = auto.IsChecked == true;
                Store();
                saved.Text = "已保存，下次启动生效";
            }
            catch (Exception ex) { _ = AlertAsync(this, ex.Message); }
        }, true);
        theme.Width = 182;
        times.Width = 100;
        model.Width = 240;
        model.VerticalAlignment = VerticalAlignment.Center;
        model.PlaceholderText = "留空沿用被测模型";
        times.Margin = new(0, 0, 0, 6);
        var defaults = Col(Line(Txt("重复次数"), times), Line(Txt("裁判模型"), model));
        defaults.SizeChanged += (_, _) => model.Width = Math.Clamp(defaults.ActualWidth * .43, 180, 400);
        AutomationProperties.SetName(times, "重复次数");
        AutomationProperties.SetName(model, "裁判模型");
        return PageBody("设置",
            Txt("外观", 18, true), Card(Line(Txt("主题"), theme)),
            Txt("本机服务", 18, true), Card(Line(Txt("DeepSeek Harness"), Btn(this, "环境与连接", EnvironmentDialog))),
            Txt("评测默认值", 18, true), Card(Col(defaults, auto, Line(saved, apply))),
            Txt("数据管理", 18, true), StoragePanel(),
            Txt("关于", 18, true), Card(Line(
                Col(Txt("DSH 记忆评测   " + typeof(Workbench).Assembly.GetName().Version!.ToString(3)), Note("作者 lyl-creator")),
                Act("GitHub 仓库", () => Launch(Releases.Repository)),
                Btn(this, "检查更新", async () => { Navigate(1); await checkLatest(); }))));
    }
}
