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
    JsonObject Discover()
    {
        var items = new List<JsonObject>();
        void Add(string? file, string source, string? version = null)
        {
            if (string.IsNullOrWhiteSpace(file) || !Path.IsPathFullyQualified(file) || !File.Exists(file)
                || !Regex.IsMatch(file, @"[\\/]dsh\.(exe|cmd)$", RegexOptions.IgnoreCase)) return;
            string path = Path.GetFullPath(file);
            if (items.Any(x => x.Str("path").Equals(path, StringComparison.OrdinalIgnoreCase))) return;
            var dir = Path.GetDirectoryName(path)!;
            foreach (string sub in new[] { "node_modules", ".." })
            {
                var pkg = Path.Combine(dir, sub, "@deepseek-ai", "dsh", "package.json");
                try { if (File.Exists(pkg)) version = Read(pkg).Str("version", version ?? ""); } catch (IOException) { } catch (JsonException) { }
            }
            items.Add(Obj(new { id = Sha(path.ToLowerInvariant()), path, source, version = version ?? "" }));
        }
        Add(Environment.GetEnvironmentVariable("DSH_EVAL_HARNESS"), "指定安装");
        void Desktop(string? dir, string? version = null)
        {
            if (!string.IsNullOrEmpty(dir)) Add(Path.Combine(dir.Trim('"'), @"resources\runtime\cli\bin\dsh.cmd"), "官网桌面版", version);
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
        foreach (string dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';').Select(x => x.Trim().Trim('"')).Where(Path.IsPathFullyQualified))
        {
            Add(Path.Combine(dir, "dsh.exe"), "命令行"); Add(Path.Combine(dir, "dsh.cmd"), "命令行");
        }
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
                    Save(Local("harness-choice.txt"), id); inventory = Discover();
                }
                else
                {
                    var selected = inventory.Rows("items").FirstOrDefault(x => x.Str("id") == inventory.Str("selectedId")) ?? throw new Exception(inventory.Str("missing"));
                    var file = selected.Str("path"); bool check = action == "harness/check";
                    int port;
                    using (var listener = new TcpListener(IPAddress.Loopback, 0)) { listener.Start(); port = ((IPEndPoint)listener.LocalEndpoint).Port; }
                    var args = check ? "web --help" : $"web --patch \"{Eval("replay-web.patch.json")}\" --no-open --port {port} --host 127.0.0.1";
                    bool cmd = file.EndsWith(".cmd", StringComparison.OrdinalIgnoreCase);
                    var info = Info(cmd ? Path.Combine(Environment.SystemDirectory, "cmd.exe") : file, root);
                    info.Arguments = cmd ? "/d /v:off /s /c \"\"%DSH_EVAL_CMD%\" " + args.Replace(Eval("replay-web.patch.json"), "%DSH_EVAL_PATCH%") + "\"" : args;
                    info.Environment["DSH_EVAL_MANAGED_VERSION"] = selected.Str("version"); info.Environment["DSH_EVAL_CMD"] = file; info.Environment["DSH_EVAL_PATCH"] = Eval("replay-web.patch.json");
                    info.Environment["DSH_EVAL_REPLAY_ROOT"] = Runs; info.Environment["DSH_TELEMETRY_DISABLED"] = "1";
                    var p = host = Spawn(info);
                    warning = checkedPlugins = false; hostError = ""; state = check ? "checking" : "starting";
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
                    _ = Task.Run(async () =>
                    {
                        try
                        {
                            var exit = p.WaitForExitAsync();
                            await Task.WhenAny(exit, Task.Delay(check ? 30000 : 90000));
                            lock (gate) if (host == p && !exit.IsCompleted && state != "ready")
                            {
                                StopHost(); state = "failed"; hostError = "等待 Harness 启动超时，请检查版本和插件。"; return;
                            }
                            await exit;
                            lock (gate) if (host == p)
                            {
                                checkedPlugins = true; state = check && p.ExitCode == 0 ? "stopped" : "failed";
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
