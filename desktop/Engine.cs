namespace Dsh;

internal static class Data
{
    public static string Str(this JsonNode? n, string key, string fallback = "") => n?[key]?.ToString() ?? fallback;
    public static bool Flag(this JsonNode? n, string key) => n?[key]?.ToString() == "true";
    public static int Num(this JsonNode? n, string key, int fallback = 0) =>
        int.TryParse(n.Str(key), out int value) ? value : fallback;
    public static JsonObject[] Rows(this JsonNode? n, string key) =>
        n?[key] is JsonArray rows ? rows.OfType<JsonObject>().ToArray() : [];
    public static string Join(this JsonNode? n, string key, string sep = " / ") =>
        n?[key] is JsonArray rows ? string.Join(sep, rows.Select(x => x?.ToString())) : n.Str(key);
    public static string DisplayTime(this JsonNode n) =>
        DateTime.TryParse(n.Str("startedAt"), out var dt) ? dt.ToLocalTime().ToString("yyyy/MM/dd HH:mm") : "—";
}


internal sealed partial class Engine : IDisposable
{
    static string ResolveRoot()
    {
        var exeDir = Path.GetDirectoryName(Environment.ProcessPath);
        if (!string.IsNullOrEmpty(exeDir) && Directory.Exists(Path.Combine(exeDir, "evaluation")))
            return exeDir;
        if (Directory.Exists(Path.Combine(AppContext.BaseDirectory, "evaluation")))
            return AppContext.BaseDirectory;
        return Path.GetFullPath(Path.Combine(exeDir ?? AppContext.BaseDirectory, ".."));
    }
    public static readonly string Root = ResolveRoot();
    readonly string root;
    string Eval(string file) => Path.Combine(root, "evaluation", file);
    string Local(string file) => Path.Combine(root, "data", file);
    string Runs => Local("gui-runs");
    readonly object gate = new();
    readonly JsonObject[] catalog;
    readonly Dictionary<string, string> downloads = new();
    readonly Dictionary<string, (long stamp, long length, int[] sizes)> sizes = new();
    static readonly JsonSerializerOptions compact = new() { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping };
    static readonly JsonSerializerOptions pretty = new(compact) { WriteIndented = true, NewLine = "\n" };
    static JsonObject Obj(object x) => JsonSerializer.SerializeToNode(x, compact)!.AsObject();
    static JsonObject Read(string file) => JsonNode.Parse(File.ReadAllText(file))!.AsObject();
    static string Sha(string s) => Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(Encoding.UTF8.GetBytes(s)));
    static string Json(object x, bool indent = false)
    {
        var json = JsonSerializer.Serialize(x, indent ? pretty : compact);
        if (!json.Contains(@"\u", StringComparison.Ordinal)) return indent ? json + "\n" : json;
        // Match JSON.stringify for Unicode scalars escaped by System.Text.Json.
        return Regex.Replace(json, @"(?<!\\)(?:\\\\)*\\u[0-9A-Fa-f]{4}", m =>
        {
            var c = (char)Convert.ToInt32(m.Value[^4..], 16);
            return c < 32 ? m.Value.ToLowerInvariant() : m.Value[..^6] + c;
        }) + (indent ? "\n" : "");
    }
    static void Save(string file, string content, bool replace = true)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(file)!);
        var tmp = file + "." + Guid.NewGuid() + ".tmp";
        try { File.WriteAllText(tmp, content); File.Move(tmp, file, replace); }
        finally { File.Delete(tmp); }
    }
    public Engine(string? folder = null)
    {
        root = folder ?? Root;
        catalog = JsonNode.Parse(File.ReadAllText(Eval("catalog.json")))!.AsArray().OfType<JsonObject>().ToArray();
    }
    public void Start() => Directory.CreateDirectory(Runs);
    public Task<JsonObject> Call(string path, object? body = null, string? method = null)
    {
        var c = body == null ? new JsonObject() : Obj(body);
        return Task.Run(() => Dispatch(path, c, method ?? (body == null ? "GET" : "POST")));
    }
    JsonObject Dispatch(string path, JsonObject c, string method)
    {
        if (path == "paper") return Prepare(c).Paper ?? throw new Exception("请选择原文试卷。");
        if (path == "plan") return Plan(c);
        if (path == "environment")
        {
            using var p = Spawn(Python("--version"));
            return Obj(new { version = ".NET " + Environment.Version, python = p.StandardOutput.ReadToEnd().Trim() });
        }
        if (path == "theme") { Save(Local("theme.txt"), c.Str("theme")); return new(); }
        if (path == "datasets") return Library();
        lock (gate)
        {
            if (path.StartsWith("datasets/")) return Manage(path[9..], method);
            if (path.StartsWith("harness")) return Harness(path, c);
            return Reports(path, c, method);
        }
    }
    string Cache(string id) => id == "timlmembench" ? Local("timlmembench-zh") : Path.Combine(Local("datasets"), id);
    string Replay(string id) => Path.Combine(Cache(id), "replay.jsonl");
    JsonObject Library()
    {
        var items = catalog.Select(item =>
        {
            var x = item.DeepClone().AsObject(); string id = x.Str("id");
            lock (gate)
            {
                if (downloads.TryGetValue(id, out var msg))
                {
                    if (msg == "") x["status"] = "downloading"; else x["error"] = msg;
                }
                else if (id == "timlmembench" && !File.Exists(Replay(id)) && File.Exists(Path.Combine(Cache(id), "splits.json"))) { Manage(id, "POST"); x["status"] = "downloading"; }
            }
            var f = new FileInfo(Replay(id));
            if (f.Exists) try
                {
                    (long stamp, long length, int[] sizes) entry;
                    lock (sizes) sizes.TryGetValue(id, out entry);
                    if (entry.stamp != f.LastWriteTimeUtc.Ticks || entry.length != f.Length)
                    {
                        var sidecar = Path.Combine(Cache(id), "lengths.json");
                        var lengths = File.Exists(sidecar) && File.GetLastWriteTimeUtc(sidecar) >= f.LastWriteTimeUtc ?
                            JsonSerializer.Deserialize<int[]>(File.ReadAllText(sidecar))! : File.ReadLines(f.FullName).Where(l => !string.IsNullOrWhiteSpace(l)).Select(l =>
                            {
                                using var doc = JsonDocument.Parse(l);
                                return doc.RootElement.GetProperty("turns").EnumerateArray().Count(t => t.ValueKind == JsonValueKind.String || !t.TryGetProperty("check", out _));
                            }).ToArray();
                        if (lengths.Length == 0 || lengths.Any(n => n < 0)) throw new Exception();
                        lock (sizes) sizes[id] = entry = (f.LastWriteTimeUtc.Ticks, f.Length, lengths);
                    }
                    x["lengths"] = JsonSerializer.SerializeToNode(entry.sizes); x["cases"] = entry.sizes.Length; x["ready"] = true;
                }
                catch { x["error"] = "缓存损坏，请重新下载。"; }
            return x;
        }).ToArray();
        return Obj(new { items, replayCommand = "dsh web --patch \"" + Eval("replay-web.patch.json") + "\"" });
    }
    JsonObject Manage(string id, string method)
    {
        if (!catalog.Any(x => x.Str("id") == id) || downloads.GetValueOrDefault(id) == "") throw new Exception("数据集不可用或正在下载。");
        if (active != null) throw new Exception("请等当前评测结束。");
        var folder = Cache(id);
        string[] files = id == "timlmembench" ? ["sessions.jsonl", "questions.jsonl", "governance_cases_v1.jsonl", "splits.json", "replay.jsonl"] : ["replay.jsonl"];
        if (method == "DELETE")
        {
            if (Directory.Exists(folder) && File.GetAttributes(folder).HasFlag(FileAttributes.ReparsePoint)) throw new Exception("不能删除链接目录。");
            if (Directory.Exists(folder)) foreach (var name in files.Append("lengths.json")) File.Delete(Path.Combine(folder, name));
            downloads.Remove(id);
            lock (sizes) sizes.Remove(id);
            return new();
        }
        downloads[id] = "";
        _ = Task.Run(() =>
        {
            string tmp = folder + "." + Guid.NewGuid() + ".tmp";
            try
            {
                Directory.CreateDirectory(tmp);
                foreach (var name in files[..^1]) if (File.Exists(Path.Combine(folder, name))) File.Copy(Path.Combine(folder, name), Path.Combine(tmp, name));
                using var p = Spawn(Python(Eval("datasets.py"), id, tmp, "10"));
                var error = p.StandardError.ReadToEnd();
                p.WaitForExit(); if (p.ExitCode != 0) throw new Exception(error.Trim().Split('\n').LastOrDefault() ?? "下载失败");
                Directory.CreateDirectory(folder);
                if (File.Exists(Path.Combine(tmp, "lengths.json"))) File.Move(Path.Combine(tmp, "lengths.json"), Path.Combine(folder, "lengths.json"), true);
                foreach (var name in files) File.Move(Path.Combine(tmp, name), Path.Combine(folder, name), true);
                lock (gate) downloads.Remove(id);
            }
            catch (Exception e) { lock (gate) downloads[id] = e.Message; }
            finally { if (Directory.Exists(tmp)) Directory.Delete(tmp, true); }
        });
        return new();
    }
    static ProcessStartInfo Info(string exe, string dir) => new(exe)
    {
        WorkingDirectory = dir,
        UseShellExecute = false,
        CreateNoWindow = true,
        RedirectStandardInput = true,
        RedirectStandardOutput = true,
        RedirectStandardError = true,
        StandardOutputEncoding = Encoding.UTF8,
        StandardInputEncoding = new UTF8Encoding(false),
        StandardErrorEncoding = Encoding.UTF8
    };
    ProcessStartInfo Python(params string[] args)
    {
        var path = Path.Combine(root, "runtime", "python", "python.exe");
        var info = Info(File.Exists(path) ? path : "py.exe", root);
        if (!File.Exists(path)) info.ArgumentList.Add("-3");
        foreach (var arg in new[] { "-X", "utf8", "-B", "-u" }.Concat(args)) info.ArgumentList.Add(arg);
        return info;
    }
    static Process Spawn(ProcessStartInfo info)
    {
        var p = Process.Start(info)!;
        try { if (!p.HasExited) DshEvaluationJob.FenceProcess(p.Handle); }
        catch { if (!p.HasExited) { p.Kill(true); throw; } }
        return p;
    }
    public void Dispose() { lock (gate) { StopHost(); if (active != null) Cancel(active.Str("id")); } }
}
