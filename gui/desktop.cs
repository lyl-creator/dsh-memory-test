using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class EvaluationWindow : Form
{
#if PORTABLE
    private readonly string root = AppDomain.CurrentDomain.BaseDirectory;
#else
    private readonly string root = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".."));
#endif
    private readonly Process server = new Process();
    private readonly WebView2 view = new WebView2 { Dock = DockStyle.Fill };
    private readonly Label splash = new Label { Text = "正在启动评测服务…",
        Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter };
    private bool dark;
    private bool closing;
    private bool active;

    [System.Runtime.InteropServices.DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr handle, int attribute, ref int value, int size);

    [STAThread]
    private static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new EvaluationWindow());
    }

    private bool StartDark()
    {
        try {
            var file = Path.Combine(root, "data", "theme.txt");
            string theme = File.Exists(file) ? File.ReadAllText(file).Trim() : "system";
            if (theme == "dark" || theme == "light") return theme == "dark";
            return Convert.ToInt32(Microsoft.Win32.Registry.GetValue(
                @"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
                "AppsUseLightTheme", 1)) == 0;
        } catch (Exception) { return false; }
    }

    private void SetPalette(bool isDark)
    {
        dark = isDark;
        var background = dark ? Color.FromArgb(14, 21, 34) : Color.FromArgb(243, 246, 251);
        BackColor = splash.BackColor = view.DefaultBackgroundColor = background;
        ForeColor = splash.ForeColor = dark ? Color.FromArgb(232, 238, 249) : Color.FromArgb(32, 36, 60);
        if (IsHandleCreated) SetTitleBar();
    }

    private void SetTitleBar()
    {
        int value = dark ? 1 : 0;
        if (DwmSetWindowAttribute(Handle, 20, ref value, sizeof(int)) != 0)
            DwmSetWindowAttribute(Handle, 19, ref value, sizeof(int));
    }

    private EvaluationWindow()
    {
        SetPalette(StartDark());
        HandleCreated += (sender, e) => SetTitleBar();
        Text = "DSH 记忆评测";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        var area = Screen.FromPoint(Cursor.Position).WorkingArea;
        Size = new Size(Math.Min(1440, area.Width), Math.Min(950, area.Height));
        if (area.Width <= 1440 || area.Height <= 950) WindowState = FormWindowState.Maximized;
        MinimumSize = new Size(740, 560);
        Controls.Add(view);
        Controls.Add(splash);
        splash.BringToFront();
        FormClosing += (sender, e) => {
            if (active && MessageBox.Show(this, "关闭窗口会停止当前评测。确认退出？", Text,
                MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) != DialogResult.Yes)
                e.Cancel = true;
            else closing = true;
        };
        Shown += Start;
    }

    private async Task<string> StartServer()
    {
#if PORTABLE
        string executable = Path.Combine(root, "runtime", "bun.exe");
        string env = "--no-env-file --no-install ";
#else
        string executable = "node.exe";
        string env = File.Exists(Path.Combine(root, ".env.eval")) ? "--env-file=.env.eval " : "";
#endif
        server.StartInfo = new ProcessStartInfo(executable, env + @"gui\server.mjs --port 0") {
            WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardOutput = true, StandardOutputEncoding = Encoding.UTF8,
            RedirectStandardError = true, StandardErrorEncoding = Encoding.UTF8
        };
#if PORTABLE
        var vars = server.StartInfo.EnvironmentVariables;
        vars["DSH_EVAL_PYTHON"] = Path.Combine(root, "runtime", "python", "python.exe");
        vars["DSH_EVAL_PORTABLE"] = "1";
        vars.Remove("DSH_WEB_START_URL");
        vars.Remove("NODE_OPTIONS");
        vars.Remove("NODE_PATH");
        vars.Remove("BUN_OPTIONS");
        vars.Remove("BUN_INSTALL");
        vars["BUN_CONFIG_NO_INSTALL"] = "1";
        vars["DO_NOT_TRACK"] = "1";
#endif
        try { server.Start(); }
        catch (System.ComponentModel.Win32Exception)
        {
#if PORTABLE
            throw new Exception("无法启动便携版。请将完整 ZIP 解压到可写的本地目录后重试。");
#else
            Process.Start(new ProcessStartInfo(Path.Combine(root, "gui", "setup.html")) { UseShellExecute = true });
            throw new Exception("无法启动 Node.js，请根据安装指南检查环境，然后重新打开评测工具。");
#endif
        }
        try { DshEvaluationJob.FenceProcess(server.Handle); }
        catch { if (!server.HasExited) server.Kill(); throw; }
        server.BeginErrorReadLine();
        var read = server.StandardOutput.ReadLineAsync();
        if (await Task.WhenAny(read, Task.Delay(45000)) != read)
            throw new Exception("本机服务启动超时。");
        var match = Regex.Match(await read ?? "", @" (http://127\.0\.0\.1:\d{1,5})$");
        if (!match.Success) throw new Exception("无法启动服务。请检查程序文件是否齐全、解压目录是否可写。");
        return match.Groups[1].Value;
    }

    private async void Start(object sender, EventArgs args)
    {
        try
        {
            var origin = await StartServer();
            if (closing) return;
            try {
                // Set the browser's initial surface before its controller can paint about:blank.
                const string key = "WEBVIEW2_DEFAULT_BACKGROUND_COLOR";
                var previous = Environment.GetEnvironmentVariable(key);
                try {
                    Environment.SetEnvironmentVariable(key, BackColor.ToArgb().ToString("X8"));
                    var environment = await CoreWebView2Environment.CreateAsync(null, Path.Combine(root, "data", "webview2"));
                    if (closing) return;
                    await view.EnsureCoreWebView2Async(environment);
                } finally { Environment.SetEnvironmentVariable(key, previous); }
            } catch (WebView2RuntimeNotFoundException) {
                if (closing) return;
                var open = new Button { Text = "在浏览器打开评测工具", Dock = DockStyle.Top, Height = 54 };
                open.Click += (sender2, args2) => Process.Start(new ProcessStartInfo(origin + "/") { UseShellExecute = true });
                Controls.Add(new Label { Text = "正在使用默认浏览器。评测期间请保持本窗口开启，关闭将停止评测。",
                    TextAlign = ContentAlignment.MiddleCenter, Dock = DockStyle.Fill });
                Controls[Controls.Count - 1].BringToFront();
                Controls.Add(open);
                open.BringToFront();
                active = true;
                open.PerformClick();
            }
            if (view.CoreWebView2 == null) {
                await server.StandardOutput.ReadToEndAsync();
                if (!closing) throw new Exception("本机评测服务已停止，请重新打开应用。");
                return;
            }
            if (closing) return;
            var web = view.CoreWebView2;
            web.NavigationStarting += (s, e) => {
                if (!e.Uri.StartsWith(origin + "/", StringComparison.Ordinal)) e.Cancel = true;
            };
            web.DownloadStarting += (s, e) => {
                if (!e.DownloadOperation.Uri.StartsWith("blob:" + origin + "/", StringComparison.Ordinal)) return;
                // Show modal UI after the WebView2 callback returns.
                var pending = e.GetDeferral();
                BeginInvoke(new Action(() => {
                    try {
                        using (var dialog = new SaveFileDialog {
                            Filter = "PDF 报告 (*.pdf)|*.pdf", DefaultExt = "pdf",
                            FileName = Path.GetFileName(e.ResultFilePath), RestoreDirectory = true
                        }) {
                            e.Handled = true;
                            if (dialog.ShowDialog(this) == DialogResult.OK) e.ResultFilePath = dialog.FileName;
                            else e.Cancel = true;
                        }
                    } finally { pending.Complete(); }
                }));
            };
            web.NewWindowRequested += (s, e) => {
                e.Handled = true;
                Uri link;
                if (e.IsUserInitiated && Uri.TryCreate(e.Uri, UriKind.Absolute, out link) && link.Scheme == "https")
                    Process.Start(new ProcessStartInfo(link.AbsoluteUri) { UseShellExecute = true });
            };
            web.WebMessageReceived += (s, e) => {
                if (e.Source != origin + "/") return;
                string message = e.WebMessageAsJson;
                if (message == "\"dark\"" || message == "\"light\"") {
                    SetPalette(message == "\"dark\"");
                } else if (message == "true" || message == "false") active = message == "true";
            };
            web.Settings.IsStatusBarEnabled = false;
            web.Settings.AreBrowserAcceleratorKeysEnabled = false;
            web.NavigationCompleted += (s, e) => {
                if (closing || !splash.Visible) return;
                if (!e.IsSuccess) {
                    splash.Text = "评测页面加载失败，请关闭后重试。";
                    return;
                }
                view.BringToFront();
                splash.Hide();
            };
            web.Navigate(origin + "/");
            await server.StandardOutput.ReadToEndAsync();
            if (!closing) throw new Exception("本机评测服务已停止，请重新打开应用。");
        }
        catch (Exception error)
        {
            if (closing) return;
            active = false;
            MessageBox.Show(this, error.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
        }
    }
}
