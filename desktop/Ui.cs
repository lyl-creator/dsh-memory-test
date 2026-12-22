using System.Runtime.InteropServices;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls.Primitives;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media.Animation;
using Windows.Foundation;
using Windows.Graphics;
using Windows.Storage.Pickers;
using Windows.UI;
using Windows.UI.Text;
using Windows.UI.ViewManagement;
using WinRT.Interop;

namespace Dsh;

internal sealed class WrapPanel : Panel
{
    public double HorizontalSpacing { get; set; }
    public double VerticalSpacing { get; set; }

    protected override Size MeasureOverride(Size availableSize)
    {
        double maxWidth = double.IsInfinity(availableSize.Width) ? double.MaxValue : availableSize.Width;
        double lineWidth = 0, lineHeight = 0, totalWidth = 0, totalHeight = 0;
        foreach (var child in Children)
        {
            child.Measure(new Size(maxWidth, double.PositiveInfinity));
            var sz = child.DesiredSize;
            if (lineWidth > 0 && lineWidth + HorizontalSpacing + sz.Width > maxWidth)
            {
                totalWidth = Math.Max(totalWidth, lineWidth);
                totalHeight += lineHeight + VerticalSpacing;
                lineWidth = sz.Width;
                lineHeight = sz.Height;
            }
            else
            {
                if (lineWidth > 0) lineWidth += HorizontalSpacing;
                lineWidth += sz.Width;
                lineHeight = Math.Max(lineHeight, sz.Height);
            }
        }
        totalWidth = Math.Max(totalWidth, lineWidth);
        totalHeight += lineHeight;
        return new Size(totalWidth, totalHeight);
    }

    protected override Size ArrangeOverride(Size finalSize)
    {
        double maxWidth = finalSize.Width;
        double x = 0, y = 0, lineHeight = 0;
        foreach (var child in Children)
        {
            var sz = child.DesiredSize;
            if (x > 0 && x + HorizontalSpacing + sz.Width > maxWidth)
            {
                x = 0;
                y += lineHeight + VerticalSpacing;
                lineHeight = 0;
            }
            if (x > 0) x += HorizontalSpacing;
            child.Arrange(new Rect(x, y, sz.Width, sz.Height));
            x += sz.Width;
            lineHeight = Math.Max(lineHeight, sz.Height);
        }
        return finalSize;
    }
}

internal static class Ui
{
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(nint hwnd);
    [DllImport("user32.dll")] static extern bool EnableWindow(nint hWnd, bool bEnable);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(nint hWnd);
    [DllImport("user32.dll")] static extern bool SetWindowPos(nint hWnd, nint after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] static extern nint SetWindowLongPtr(nint hWnd, int nIndex, nint dwNewLong);
    [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint uiAction, uint uiParam, out uint pvParam, uint fWinIni);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(nint hwnd, int attr, ref int val, int size);
    const uint SPI_GETWHEELSCROLLLINES = 0x0068;
    const uint SWP_FRAMECHANGED_ONLY = 0x0001 | 0x0002 | 0x0004 | 0x0020; // NOSIZE | NOMOVE | NOZORDER | FRAMECHANGED
    const int GWLP_HWNDPARENT = -8;
    const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20;

    static readonly List<Window> openWindows = [];
    static readonly SemaphoreSlim dialogGate = new(1, 1);
    static int openContentDialogs;
    static string themeMode = "system";
    static bool dark;
    public static string ThemeMode => themeMode;
    public static bool IsDark => dark;

    public static readonly ScrollingScrollOptions InstantScroll = new(ScrollingAnimationMode.Disabled, ScrollingSnapPointsMode.Ignore);
    public static readonly ScrollingScrollOptions SmoothScroll = new(ScrollingAnimationMode.Enabled, ScrollingSnapPointsMode.Ignore);
    static SolidColorBrush? transparentBrush, accentMarkerBrush;
    static SolidColorBrush TransparentBrush => transparentBrush ??= new(Colors.Transparent);
    static FontFamily? iconFont, monoFont;
    public static FontFamily IconFont => iconFont ??= new("Segoe Fluent Icons, Segoe MDL2 Assets");
    public static FontFamily MonoFont => monoFont ??= new("Cascadia Mono, Consolas, Microsoft YaHei UI");
    public static SolidColorBrush AccentMarkerBrush => accentMarkerBrush ??= new(Color.FromArgb(255, 0, 120, 212));

    static bool ReadSystemDark()
    {
        try
        {
            var ui = new UISettings();
            var bg = ui.GetColorValue(UIColorType.Background);
            return (0.299 * bg.R + 0.587 * bg.G + 0.114 * bg.B) < 128;
        }
        catch { return false; }
    }

    public static ElementTheme CurrentElementTheme() => themeMode switch
    {
        "light" => ElementTheme.Light,
        "dark" => ElementTheme.Dark,
        _ => ElementTheme.Default
    };

    public static void Theme(string name)
    {
        if (name is not ("dark" or "light")) name = "system";
        themeMode = name;
        dark = name == "dark" || (name == "system" && ReadSystemDark());
        var elemTheme = CurrentElementTheme();
        foreach (var w in openWindows.ToArray())
        {
            if (w.Content is FrameworkElement root) root.RequestedTheme = elemTheme;
            SyncTitleBar(w);
        }
    }

    static void SyncTitleBar(Window w)
    {
        try
        {
            nint hwnd = WindowNative.GetWindowHandle(w);
            if (hwnd == 0) return;
            int mode = dark ? 1 : 0;
            DwmSetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, ref mode, 4);
            var appWin = w.AppWindow;
            if (appWin != null)
            {
                var tb = appWin.TitleBar;
                var bg = dark ? Color.FromArgb(255, 32, 32, 32) : Color.FromArgb(255, 243, 243, 243);
                var fg = dark ? Color.FromArgb(255, 255, 255, 255) : Color.FromArgb(255, 26, 26, 26);
                var muted = dark ? Color.FromArgb(255, 160, 160, 160) : Color.FromArgb(255, 110, 110, 110);
                var hoverBg = dark ? Color.FromArgb(255, 45, 45, 45) : Color.FromArgb(255, 229, 229, 229);
                var pressBg = dark ? Color.FromArgb(255, 56, 56, 56) : Color.FromArgb(255, 218, 218, 218);
                tb.PreferredTheme = dark ? TitleBarTheme.Dark : TitleBarTheme.Light;
                tb.BackgroundColor = bg;
                tb.InactiveBackgroundColor = bg;
                tb.ButtonBackgroundColor = bg;
                tb.ButtonInactiveBackgroundColor = bg;
                tb.ForegroundColor = fg;
                tb.InactiveForegroundColor = muted;
                tb.ButtonForegroundColor = fg;
                tb.ButtonHoverForegroundColor = fg;
                tb.ButtonPressedForegroundColor = fg;
                tb.ButtonInactiveForegroundColor = muted;
                tb.ButtonHoverBackgroundColor = hoverBg;
                tb.ButtonPressedBackgroundColor = pressBg;
            }
            SetWindowPos(hwnd, 0, 0, 0, 0, 0, SWP_FRAMECHANGED_ONLY);
        }
        catch { }
    }

    public static Style AppStyle(string key) => (Style)Application.Current.Resources[key];

    public static void PrepareWindow(Window w, string title, double dipW, double dipH, Window? owner = null, bool dialog = false)
    {
        w.Title = title;
        try { w.SystemBackdrop = new MicaBackdrop(); } catch { }
        nint hwnd = WindowNative.GetWindowHandle(w);
        var windowId = Win32Interop.GetWindowIdFromWindow(hwnd);
        var appWin = AppWindow.GetFromWindowId(windowId);
        double scale = Math.Max(1.0, GetDpiForWindow(hwnd) / 96.0);
        var area = owner != null
            ? DisplayArea.GetFromWindowId(Win32Interop.GetWindowIdFromWindow(WindowNative.GetWindowHandle(owner)), DisplayAreaFallback.Primary).WorkArea
            : DisplayArea.GetFromWindowId(windowId, DisplayAreaFallback.Primary).WorkArea;

        int pxW = Math.Min((int)Math.Round(dipW * scale), Math.Max(640, area.Width - 32));
        int pxH = Math.Min((int)Math.Round(dipH * scale), Math.Max(460, area.Height - 32));
        appWin.Resize(new SizeInt32(pxW, pxH));

        if (owner != null)
        {
            var ownerApp = owner.AppWindow;
            int x = ownerApp.Position.X + (ownerApp.Size.Width - pxW) / 2;
            int y = ownerApp.Position.Y + (ownerApp.Size.Height - pxH) / 2;
            x = Math.Clamp(x, area.X, Math.Max(area.X, area.X + area.Width - pxW));
            y = Math.Clamp(y, area.Y, Math.Max(area.Y, area.Y + area.Height - pxH));
            appWin.Move(new PointInt32(x, y));
        }
        else
        {
            int x = area.X + (area.Width - pxW) / 2;
            int y = area.Y + (area.Height - pxH) / 2;
            appWin.Move(new PointInt32(x, y));
        }

        if (appWin.Presenter is OverlappedPresenter p)
        {
            p.IsResizable = true;
            if (dialog) p.IsMinimizable = false;
        }

        openWindows.Add(w);
        w.Closed += (_, _) => openWindows.Remove(w);
        SyncTitleBar(w);
    }

    public static async Task ShowDialogWindowAsync(Window owner, string title, double dipW, double dipH, Func<Window, FrameworkElement> buildBody)
    {
        var w = new Window();
        PrepareWindow(w, title, dipW, dipH, owner, dialog: true);
        var host = new Border
        {
            Padding = new(20),
            RequestedTheme = CurrentElementTheme(),
            Background = new SolidColorBrush(Colors.Transparent)
        };
        var body = buildBody(w);
        host.Child = body;
        host.KeyDown += (_, e) =>
        {
            if (e.Key == Windows.System.VirtualKey.Escape && openContentDialogs == 0 && !e.Handled)
            {
                e.Handled = true;
                w.Close();
            }
        };
        w.Content = host;
        SyncTitleBar(w);

        nint ownerHwnd = WindowNative.GetWindowHandle(owner);
        nint childHwnd = WindowNative.GetWindowHandle(w);
        SetWindowLongPtr(childHwnd, GWLP_HWNDPARENT, ownerHwnd);
        EnableWindow(ownerHwnd, false);

        var tcs = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        w.Closed += (_, _) =>
        {
            EnableWindow(ownerHwnd, true);
            SetForegroundWindow(ownerHwnd);
            tcs.TrySetResult(true);
        };
        w.Activate();
        await tcs.Task;
    }

    static FrameworkElement DialogAnchor(Window w) => w.Content as FrameworkElement ?? throw new InvalidOperationException("Window has no content.");

    public static async Task<bool> ConfirmAsync(Window owner, string message, string title = "DSH 记忆评测")
    {
        await dialogGate.WaitAsync();
        openContentDialogs++;
        try
        {
            var anchor = DialogAnchor(owner);
            var dialog = new ContentDialog
            {
                Title = title,
                Content = new TextBlock { Text = message, TextWrapping = TextWrapping.Wrap, MaxWidth = 460 },
                PrimaryButtonText = "确定",
                CloseButtonText = "取消",
                DefaultButton = ContentDialogButton.Close,
                RequestedTheme = CurrentElementTheme(),
                XamlRoot = anchor.XamlRoot
            };
            var result = await dialog.ShowAsync();
            return result == ContentDialogResult.Primary;
        }
        finally
        {
            openContentDialogs--;
            dialogGate.Release();
        }
    }

    public static async Task AlertAsync(Window owner, string message, string title = "DSH 记忆评测")
    {
        await dialogGate.WaitAsync();
        openContentDialogs++;
        try
        {
            var anchor = DialogAnchor(owner);
            var dialog = new ContentDialog
            {
                Title = title,
                Content = new TextBlock { Text = message, TextWrapping = TextWrapping.Wrap, MaxWidth = 460 },
                CloseButtonText = "确定",
                DefaultButton = ContentDialogButton.Close,
                RequestedTheme = CurrentElementTheme(),
                XamlRoot = anchor.XamlRoot
            };
            await dialog.ShowAsync();
        }
        finally
        {
            openContentDialogs--;
            dialogGate.Release();
        }
    }

    public static async Task<string?> PickOpenFileAsync(Window owner, params string[] extensions)
    {
        var picker = new FileOpenPicker();
        InitializeWithWindow.Initialize(picker, WindowNative.GetWindowHandle(owner));
        foreach (var ext in extensions) picker.FileTypeFilter.Add(ext);
        var file = await picker.PickSingleFileAsync();
        return file?.Path;
    }

    public static async Task<string?> PickSaveFileAsync(Window owner, string suggestedName, string label, string ext)
    {
        var picker = new FileSavePicker { SuggestedFileName = suggestedName, DefaultFileExtension = ext };
        InitializeWithWindow.Initialize(picker, WindowNative.GetWindowHandle(owner));
        picker.FileTypeChoices.Add(label, [ext]);
        var file = await picker.PickSaveFileAsync();
        return file?.Path;
    }

    public static async Task<string?> PickFolderAsync(Window owner)
    {
        var picker = new FolderPicker();
        InitializeWithWindow.Initialize(picker, WindowNative.GetWindowHandle(owner));
        picker.FileTypeFilter.Add("*");
        var folder = await picker.PickSingleFolderAsync();
        return folder?.Path;
    }

    public static async Task Safe(Window owner, Func<Task> action)
    {
        try { await action(); }
        catch (Exception ex) { await AlertAsync(owner, ex.Message, "DSH 记忆评测"); }
    }

    public static void Visible(this UIElement e, bool show) => e.Visibility = show ? Visibility.Visible : Visibility.Collapsed;

    public static TextBlock Txt(string text = "", double size = 14, bool heading = false, bool muted = false) => new()
    {
        Text = text,
        FontSize = heading ? size + (size >= 18 ? 2 : 1) : size,
        FontWeight = heading ? new FontWeight { Weight = 600 } : new FontWeight { Weight = 400 },
        TextWrapping = TextWrapping.Wrap,
        Margin = new(0, 4, 0, 4),
        Opacity = muted ? .76 : 1,
        VerticalAlignment = VerticalAlignment.Center
    };

    public static TextBlock Note(string text = "") => Txt(text, 13, false, true);

    public static TextBlock Symbol(string glyph, double size = 15) => new()
    {
        Text = glyph,
        FontFamily = IconFont,
        FontSize = size,
        TextWrapping = TextWrapping.NoWrap,
        VerticalAlignment = VerticalAlignment.Center
    };

    public static TextBox Input(string value = "") => new()
    {
        Text = value,
        MinHeight = 32,
        VerticalContentAlignment = VerticalAlignment.Center
    };

    public static TextBlock CopyText(string text) => new()
    {
        Text = text,
        IsTextSelectionEnabled = true,
        TextWrapping = TextWrapping.Wrap,
        Padding = new(0, 3, 0, 3)
    };

    public static ComboBox Combo(params string[] options)
    {
        var c = new ComboBox { MinHeight = 32, HorizontalAlignment = HorizontalAlignment.Stretch };
        c.Options(options);
        return c;
    }

    public static void Options(this ComboBox c, IEnumerable<string> choices, int index = 0)
    {
        var items = choices.ToArray();
        c.Items.Clear();
        foreach (var item in items) c.Items.Add(item);
        c.SelectedIndex = c.Items.Count > 0 ? Math.Clamp(index, 0, c.Items.Count - 1) : -1;
    }

    public static string SelectedText(this ComboBox c) => c.SelectedItem switch
    {
        ComboBoxItem item => item.Content?.ToString() ?? "",
        null => "",
        var other => other.ToString() ?? ""
    };

    public static StackPanel Col(params UIElement[] elements)
    {
        var s = new StackPanel();
        foreach (var e in elements) s.Children.Add(e);
        return s;
    }

    public static WrapPanel Row(params UIElement[] elements)
    {
        var s = new WrapPanel { HorizontalSpacing = 4, VerticalSpacing = 4 };
        foreach (var e in elements) s.Children.Add(e);
        return s;
    }

    public static Grid Line(FrameworkElement fill, params FrameworkElement[] right)
    {
        var g = new Grid { ColumnSpacing = 6 };
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        Grid.SetColumn(fill, 0);
        g.Children.Add(fill);
        for (int i = 0; i < right.Length; i++)
        {
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            Grid.SetColumn(right[i], i + 1);
            g.Children.Add(right[i]);
        }
        return g;
    }

    public static Grid Layout(FrameworkElement? top, FrameworkElement center, FrameworkElement? bottom = null)
    {
        var g = new Grid();
        g.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        g.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        g.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        if (top != null) { Grid.SetRow(top, 0); g.Children.Add(top); }
        Grid.SetRow(center, 1); g.Children.Add(center);
        if (bottom != null) { Grid.SetRow(bottom, 2); g.Children.Add(bottom); }
        return g;
    }

    public static Grid Split(FrameworkElement a, FrameworkElement b)
    {
        var grid = new Grid();
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(12) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        Grid.SetColumn(a, 0); Grid.SetColumn(b, 2);
        grid.Children.Add(a); grid.Children.Add(b);
        return grid;
    }

    public static StackPanel Field(string title, FrameworkElement input)
    {
        AutomationProperties.SetName(input, title);
        var s = Col(Txt(title, 14), input);
        s.Margin = new(0, 7, 0, 2);
        return s;
    }

    internal static double WheelNotch(uint lines, double viewportHeight, bool fractional)
    {
        if (lines == 0) return 0;
        if (fractional) return Math.Min(lines * 40.0, 120.0);
        if (lines == 0xFFFFFFFF) return Math.Max(160, viewportHeight * 0.85);
        return Math.Min(lines * 52.0, Math.Max(156.0, viewportHeight * 0.48));
    }

    public static ScrollView Scroll(UIElement content, bool horizontal = false)
    {
        var host = new Grid { Background = TransparentBrush };
        host.Children.Add(content);
        var sv = new ScrollView
        {
            Content = host,
            IgnoredInputKinds = ScrollingInputKinds.MouseWheel,
            VerticalScrollMode = horizontal ? ScrollingScrollMode.Disabled : ScrollingScrollMode.Enabled,
            VerticalScrollBarVisibility = horizontal ? ScrollingScrollBarVisibility.Hidden : ScrollingScrollBarVisibility.Auto,
            HorizontalScrollMode = horizontal ? ScrollingScrollMode.Enabled : ScrollingScrollMode.Disabled,
            HorizontalScrollBarVisibility = horizontal ? ScrollingScrollBarVisibility.Auto : ScrollingScrollBarVisibility.Hidden
        };
        if (horizontal)
        {
            void OnHorizontalWheel(object sender, PointerRoutedEventArgs e)
            {
                if (sv.ScrollableWidth <= 0) return;
                var props = e.GetCurrentPoint(sv).Properties;
                if (!props.IsHorizontalMouseWheel || props.MouseWheelDelta == 0) return;
                double next = Math.Clamp(sv.HorizontalOffset + props.MouseWheelDelta / 120.0 * 96.0, 0, sv.ScrollableWidth);
                sv.ScrollTo(next, sv.VerticalOffset, SmoothScroll);
                e.Handled = true;
            }
            sv.AddHandler(UIElement.PointerWheelChangedEvent, new PointerEventHandler(OnHorizontalWheel), true);
            return sv;
        }
        double wheelTarget = double.NaN;
        long lastWheelTicks = 0;
        int lastSign = 0;
        sv.ScrollCompleted += (_, _) => wheelTarget = double.NaN;
        sv.PointerPressed += (_, _) => wheelTarget = double.NaN;
        void OnWheel(object sender, PointerRoutedEventArgs e)
        {
            if (sv.ScrollableHeight <= 0) return;
            for (var cur = e.OriginalSource as DependencyObject; cur != null && !ReferenceEquals(cur, sv); cur = VisualTreeHelper.GetParent(cur))
            {
                if (cur is ComboBox { IsDropDownOpen: true }) return;
                if (cur is ScrollView inner && !ReferenceEquals(inner, sv) && inner.ScrollableHeight > 0) return;
            }
            var props = e.GetCurrentPoint(sv).Properties;
            int delta = props.MouseWheelDelta;
            if (props.IsHorizontalMouseWheel || delta == 0) return;
            if ((sv.VerticalOffset <= 0.5 && delta > 0) || (sv.VerticalOffset >= sv.ScrollableHeight - 0.5 && delta < 0))
            {
                wheelTarget = double.NaN;
                return;
            }
            uint lines = SystemParametersInfo(SPI_GETWHEELSCROLLLINES, 0, out var sysLines, 0) ? sysLines : 3u;
            double notch = WheelNotch(lines, sv.ViewportHeight, delta % 120 != 0);
            if (notch == 0) { wheelTarget = double.NaN; return; }
            double step = -delta / 120.0 * notch;
            int sign = Math.Sign(step);
            long now = Stopwatch.GetTimestamp();
            bool continuing = !double.IsNaN(wheelTarget)
                && lastSign == sign
                && lastWheelTicks != 0
                && Stopwatch.GetElapsedTime(lastWheelTicks, now).TotalMilliseconds < 320;
            double baseOffset = continuing ? wheelTarget : sv.VerticalOffset;
            double next = Math.Clamp(baseOffset + step, 0, sv.ScrollableHeight);
            wheelTarget = next;
            lastWheelTicks = now;
            lastSign = sign;
            sv.ScrollTo(sv.HorizontalOffset, next, SmoothScroll);
            e.Handled = true;
        }
        sv.AddHandler(UIElement.PointerWheelChangedEvent, new PointerEventHandler(OnWheel), true);
        return sv;
    }

    public static void ResetScroll(this ScrollView sv) => sv.ScrollTo(0, 0, InstantScroll);

    public static Border Card(UIElement body, double pad = 16) => new()
    {
        Child = body,
        Style = AppStyle("CardBorderStyle"),
        Padding = new(pad)
    };

    public static Expander Disclosure(string name, FrameworkElement content, string? summary = null,
        bool expanded = false, Action<bool>? changed = null)
    {
        var exp = new Expander
        {
            Header = summary == null ? Txt(name) : Line(Txt(name, 15, true), Note(summary)),
            Content = content,
            IsExpanded = expanded,
            HorizontalAlignment = HorizontalAlignment.Stretch,
            HorizontalContentAlignment = HorizontalAlignment.Stretch,
            Padding = new(0),
            Margin = new(0, 4, 0, 4)
        };
        AutomationProperties.SetName(exp, name);
        exp.Expanding += (_, _) => changed?.Invoke(true);
        exp.Collapsed += (_, _) => changed?.Invoke(false);
        return exp;
    }

    public static Button Btn(Window owner, string text, Func<Task> action, bool primary = false)
    {
        var b = new Button
        {
            Content = text,
            Padding = new(12, 5, 12, 5),
            MinHeight = 32,
            Margin = new(2, 2, 2, 2),
            VerticalAlignment = VerticalAlignment.Center
        };
        if (primary) b.Style = AppStyle("AccentButtonStyle");
        bool busy = false;
        b.Click += async (_, _) =>
        {
            if (busy) return;
            busy = true;
            try { await Safe(owner, action); }
            finally { busy = false; }
        };
        return b;
    }

    public static Button Act(string text, Action action, bool primary = false)
    {
        var b = new Button
        {
            Content = text,
            Padding = new(12, 5, 12, 5),
            MinHeight = 32,
            Margin = new(2, 2, 2, 2),
            VerticalAlignment = VerticalAlignment.Center
        };
        if (primary) b.Style = AppStyle("AccentButtonStyle");
        b.Click += (_, _) => action();
        return b;
    }

    public static string Group(string id) => id switch
    {
        "native" => "插件关闭",
        "full" => "插件开启（DSH）",
        "float" => "插件开启（浮点）",
        _ => id
    };

    public static string State(string id) => id switch
    {
        "completed" => "已完成",
        "cancelled" => "已终止",
        "failed" => "未完成",
        "running" => "运行中",
        _ => id
    };

    public static void Launch(string location) => Process.Start(new ProcessStartInfo(location) { UseShellExecute = true });

    internal sealed class PooledElementFactory<TData, TView>(Func<TView> create, Action<TView, TData> bind) : IElementFactory
        where TView : UIElement
    {
        readonly Stack<TView> pool = new();
        public UIElement GetElement(ElementFactoryGetArgs args)
        {
            var view = pool.Count > 0 ? pool.Pop() : create();
            if (args.Data is TData data) bind(view, data);
            return view;
        }
        public void RecycleElement(ElementFactoryRecycleArgs args)
        {
            if (args.Element is TView view) pool.Push(view);
        }
    }

    public static void PlayEntrance(UIElement element)
    {
        element.Transitions ??= [];
        if (element.Transitions.Count == 0)
            element.Transitions.Add(new EntranceThemeTransition { FromVerticalOffset = 18 });
    }
}
