using Microsoft.Win32;
using System.Net;
using System.Net.Sockets;

namespace Dsh;

internal sealed partial class Engine
{
    Process? host;
    JsonObject? inventory;
    string state = "stopped", hostError = "", url = "";
    bool warning, checkedPlugins;

    internal static string ReadDesktopVersion(string installDir, string? fallback = null)
    {
        try
        {
            var exe = Path.Combine(installDir, "DeepSeek Harness.exe");
            if (File.Exists(exe))
            {
                var info = FileVersionInfo.GetVersionInfo(exe);
                if (!string.IsNullOrWhiteSpace(info.FileVersion)) return info.FileVersion.Trim();
                if (!string.IsNullOrWhiteSpace(info.ProductVersion)) return info.ProductVersion.Trim();
            }
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
        return fallback ?? "";
    }

    internal static string FormatInstallCommand(JsonObject? item, string patchPath) =>
        item?.Str("kind") == "npx"
            ? $"npx -y @deepseek-ai/dsh web --patch \"{patchPath}\""
            : $"dsh web --patch \"{patchPath}\"";

    internal JsonObject Discover()
    {
        var items = new List<JsonObject>();
        void Add(string? file, string source, string? version = null, string kind = "bin", string? forcedId = null)
        {
            if (string.IsNullOrWhiteSpace(file) || !Path.IsPathFullyQualified(file) || !File.Exists(file)) return;
            if (kind == "bin" && !Regex.IsMatch(file, @"[\\/]dsh\.(exe|cmd)$", RegexOptions.IgnoreCase)) return;
            string path = Path.GetFullPath(file);
            string id = forcedId ?? Sha(path.ToLowerInvariant());
            if (items.Any(x => x.Str("id") == id || (kind == "bin" && x.Str("kind") == "bin" && x.Str("path").Equals(path, StringComparison.OrdinalIgnoreCase))))
                return;
            if (kind == "bin")
            {
                var dir = Path.GetDirectoryName(path)!;
                foreach (string sub in new[] { "node_modules", ".." })
                {
                    var pkg = Path.Combine(dir, sub, "@deepseek-ai", "dsh", "package.json");
                    try { if (File.Exists(pkg)) version = Read(pkg).Str("version", version ?? ""); }
                    catch (IOException) { }
                    catch (JsonException) { }
                }
            }
            items.Add(Obj(new { id, path, source, version = version ?? "", kind }));
        }

        Add(Environment.GetEnvironmentVariable("DSH_EVAL_HARNESS"), "指定安装");

        void Desktop(string? dir, string? regVersion = null)
        {
            if (string.IsNullOrEmpty(dir)) return;
            var cleanDir = dir.Trim('"');
            var liveVersion = ReadDesktopVersion(cleanDir, regVersion);
            Add(Path.Combine(cleanDir, @"resources\runtime\cli\bin\dsh.cmd"), "官网桌面版", liveVersion);
        }
        foreach (var h in new[] { Registry.CurrentUser, Registry.LocalMachine })
            foreach (var sub in new[] { @"SOFTWARE\", @"SOFTWARE\WOW6432Node\" }) try
                {
                    using var key = h.OpenSubKey(sub + @"Microsoft\Windows\CurrentVersion\Uninstall");
                    foreach (var name in key?.GetSubKeyNames() ?? [])
                    {
                        using var app = key!.OpenSubKey(name);
                        if (app?.GetValue("DisplayName") as string == "DeepSeek Harness")
                            Desktop(app.GetValue("InstallLocation") as string, app.GetValue("DisplayVersion") as string);
                    }
                }
                catch (UnauthorizedAccessException) { }
                catch (System.Security.SecurityException) { }
                catch (IOException) { }
        foreach (var baseDir in new[] { Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs") })
            Desktop(Path.Combine(baseDir, "DeepSeek Harness"));

        var pathDirs = (Environment.GetEnvironmentVariable("PATH") ?? "")
            .Split(';', StringSplitOptions.RemoveEmptyEntries)
            .Select(x => x.Trim().Trim('"'))
            .Where(Path.IsPathFullyQualified)
            .ToArray();
        foreach (string dir in pathDirs)
        {
            Add(Path.Combine(dir, "dsh.exe"), "命令行");
            Add(Path.Combine(dir, "dsh.cmd"), "命令行");
        }

        var appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        if (!string.IsNullOrEmpty(appData))
            Add(Path.Combine(appData, "npm", "dsh.cmd"), "npm 全局");

        // Discover cached npx installations (newest first, deduped by version)
        try
        {
            var npxCache = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "npm-cache", "_npx");
            if (Directory.Exists(npxCache))
            {
                var foundNpx = new List<(DateTime Stamp, string Bin, string Version)>();
                foreach (var dir in Directory.EnumerateDirectories(npxCache))
                {
                    var pkg = Path.Combine(dir, "node_modules", "@deepseek-ai", "dsh", "package.json");
                    var bin = Path.Combine(dir, "node_modules", ".bin", "dsh.cmd");
                    if (!File.Exists(pkg) || !File.Exists(bin)) continue;
                    try
                    {
                        var ver = Read(pkg).Str("version");
                        if (!string.IsNullOrWhiteSpace(ver))
                            foundNpx.Add((File.GetLastWriteTimeUtc(pkg), bin, ver));
                    }
                    catch (IOException) { }
                    catch (JsonException) { }
                }
                var seenVersions = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                foreach (var entry in foundNpx.OrderByDescending(x => x.Stamp))
                {
                    if (seenVersions.Add(entry.Version))
                        Add(entry.Bin, "npx 缓存", entry.Version);
                }
            }
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }

        // Offer live npx @deepseek-ai/dsh runner when npx.cmd is available
        string? npxPath = pathDirs
            .Select(d => Path.Combine(d, "npx.cmd"))
            .FirstOrDefault(File.Exists);
        if (npxPath == null)
        {
            var defaultNpx = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "npx.cmd");
            if (File.Exists(defaultNpx)) npxPath = defaultNpx;
        }
        if (npxPath != null)
            Add(npxPath, "npx 运行", "@deepseek-ai/dsh", kind: "npx", forcedId: "npx-latest");

        var file = Local("harness-choice.txt");
        string choice = File.Exists(file) ? File.ReadAllText(file).Trim() : "auto";
        var selected = choice == "auto" ? items.FirstOrDefault() : items.Find(x => x.Str("id") == choice);
        return Obj(new { choice, items, selectedId = selected.Str("id"), missing = selected == null ? "未找到所选的本机 DeepSeek Harness，请检查安装或重新选择。" : "" });
    }

    void StopHost()
    {
        var p = host; host = null; url = ""; state = "stopped"; hostError = "";
        if (p != null) { try { if (!p.HasExited) p.Kill(true); } catch (InvalidOperationException) { } finally { p.Dispose(); } }
    }

    JsonObject Harness(string action, JsonObject c)
    {
        if (inventory == null || action == "harness/refresh") inventory = Discover();
        if (action == "harness/open")
        {
            if (state != "ready") throw new Exception("请先启动 DSH。");
            Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
        }
        else if (action is "harness/select" or "harness/start" or "harness/check" or "harness/stop")
        {
            if (active != null) throw new Exception("请先终止当前测试。");
            if (action == "harness/stop") StopHost();
            else
            {
                if (host != null) throw new Exception("请先停止本工具启动的服务。");
                if (action == "harness/select")
                {
                    var id = c.Str("id");
                    if (id != "auto" && !inventory.Rows("items").Any(x => x.Str("id") == id)) throw new Exception("安装项已失效。");
                    Save(Local("harness-choice.txt"), id);
                    inventory = Discover();
                }
                else
                {
                    var selected = inventory.Rows("items").FirstOrDefault(x => x.Str("id") == inventory.Str("selectedId")) ?? throw new Exception(inventory.Str("missing"));
                    var file = selected.Str("path");
                    bool check = action == "harness/check";
                    bool isNpx = selected.Str("kind") == "npx";
                    int port;
                    using (var listener = new TcpListener(IPAddress.Loopback, 0)) { listener.Start(); port = ((IPEndPoint)listener.LocalEndpoint).Port; }
                    var prefix = isNpx ? "-y @deepseek-ai/dsh " : "";
                    var args = check ? prefix + "web --help" : prefix + $"web --patch \"{Eval("replay-web.patch.json")}\" --no-open --port {port} --host 127.0.0.1";
                    bool cmd = file.EndsWith(".cmd", StringComparison.OrdinalIgnoreCase);
                    var info = Info(cmd ? Path.Combine(Environment.SystemDirectory, "cmd.exe") : file, root);
                    info.Arguments = cmd ? "/d /v:off /s /c \"\"%DSH_EVAL_CMD%\" " + args.Replace(Eval("replay-web.patch.json"), "%DSH_EVAL_PATCH%") + "\"" : args;
                    info.Environment["DSH_EVAL_MANAGED_VERSION"] = selected.Str("version");
                    info.Environment["DSH_EVAL_CMD"] = file;
                    info.Environment["DSH_EVAL_PATCH"] = Eval("replay-web.patch.json");
                    info.Environment["DSH_EVAL_REPLAY_ROOT"] = Runs;
                    info.Environment["DSH_TELEMETRY_DISABLED"] = "1";
                    var p = host = Spawn(info);
                    warning = checkedPlugins = false;
                    hostError = "";
                    state = check ? "checking" : "starting";
                    void Scan(object sender, DataReceivedEventArgs e)
                    {
                        if (e.Data == null) return;
                        lock (gate)
                        {
                            if (host != p) return;
                            warning |= Regex.IsMatch(e.Data, "skipping profile bundle | is incompatible with dsh ", RegexOptions.IgnoreCase);
                            var match = Regex.Match(e.Data, @"http://(?:127\.0\.0\.1|localhost):" + port + @"/\?token=[\w.%-]+");
                            if (!check && match.Success) { url = match.Value; state = "ready"; checkedPlugins = true; }
                        }
                    }
                    p.OutputDataReceived += Scan; p.ErrorDataReceived += Scan; p.BeginOutputReadLine(); p.BeginErrorReadLine();
                    int waitMs = isNpx ? (check ? 90000 : 180000) : (check ? 30000 : 90000);
                    _ = Task.Run(async () =>
                    {
                        try
                        {
                            var exit = p.WaitForExitAsync();
                            await Task.WhenAny(exit, Task.Delay(waitMs));
                            lock (gate) if (host == p && !exit.IsCompleted && state != "ready")
                            {
                                StopHost(); state = "failed"; hostError = "等待 Harness 启动超时，请检查版本、网络或插件。"; return;
                            }
                            await exit;
                            lock (gate) if (host == p)
                            {
                                checkedPlugins = true;
                                state = check && p.ExitCode == 0 ? "stopped" : "failed";
                                if (state == "failed") hostError = "Harness 已退出，请检查安装版本和插件配置。";
                                host = null; url = ""; p.Dispose();
                            }
                        }
                        catch (InvalidOperationException) { }
                    });
                }
            }
        }
        return Obj(new { state, error = hostError, installations = inventory, plugins = new { @checked = checkedPlugins, warning } });
    }

    sealed class Client : IDisposable
    {
        readonly Process process;
        readonly QuestionEvents events = new();
        public Client(Engine engine, string marker)
        {
            var info = engine.Python(engine.Eval("web_client.py"));
            info.Environment["DSH_EVAL_CANCEL_FILE"] = marker;
            process = Spawn(info); process.BeginErrorReadLine();
        }
        public JsonObject Request(object command)
        {
            var msg = Obj(command);
            if (msg.Str("kind") == "turn") events.Begin(msg.Str("session"));
            process.StandardInput.WriteLine(Json(msg)); process.StandardInput.Flush();
            var line = process.StandardOutput.ReadLine() ?? throw new IOException("Python 回放客户端已退出。");
            var r = JsonNode.Parse(line)!;
            if (!r.Flag("ok")) throw new Exception(r.Str("error"));
            var result = r["value"]!.AsObject();
            if (msg.Str("kind") == "connect") events.Start(result);
            if (msg.Str("kind") == "turn") events.End(result);
            return result;
        }
        public void Dispose()
        {
            events.Dispose(); try { process.StandardInput.Close(); if (!process.WaitForExit(1500)) process.Kill(true); }
            finally { process.Dispose(); }
        }
    }
}
