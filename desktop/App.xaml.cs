using Windows.UI.ViewManagement;

namespace Dsh;

public partial class App : Application
{
    readonly UISettings uiSettings = new();
    Engine? engine;
    Workbench? mainWindow;

    public App()
    {
        InitializeComponent();
        UnhandledException += (_, e) =>
        {
            LogCrash(e.Exception);
            e.Handled = true;
        };
    }

    static void LogCrash(Exception? ex)
    {
        if (ex == null) return;
        try
        {
            string dir = Path.Combine(Engine.Root, "data");
            Directory.CreateDirectory(dir);
            File.AppendAllText(Path.Combine(dir, "winui-crash.log"),
                $"[{DateTime.Now:O}] {ex}\r\n\r\n");
        }
        catch { }
    }

    protected override void OnLaunched(LaunchActivatedEventArgs args)
    {
        try
        {
            string path = Path.Combine(Engine.Root, "data", "theme.txt");
            Theme(File.Exists(path) ? File.ReadAllText(path).Trim() : "system");

            engine = new Engine();
            engine.Start();
            mainWindow = new Workbench(engine);
            var dq = mainWindow.DispatcherQueue;
            uiSettings.ColorValuesChanged += (_, _) =>
            {
                if (ThemeMode == "system")
                    dq.TryEnqueue(() => Theme("system"));
            };
            mainWindow.Closed += (_, _) =>
            {
                engine?.Dispose();
                engine = null;
            };
            mainWindow.Activate();
        }
        catch (Exception ex)
        {
            LogCrash(ex);
            Exit();
        }
    }
}
