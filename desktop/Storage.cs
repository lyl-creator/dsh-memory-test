namespace Dsh;

internal sealed partial class Workbench
{
    static readonly string[] storageRoots = ["datasets", "timlmembench-zh", "gui-runs", "papers"];

    internal static DirectoryInfo StorageRoot(string root, string category)
    {
        if (!storageRoots.Contains(category)) throw new ArgumentException(nameof(category));
        var folder = new DirectoryInfo(Path.Combine(root, category));
        if (!folder.Exists || !folder.Attributes.HasFlag(FileAttributes.ReparsePoint)) return folder;
        var target = folder.ResolveLinkTarget(true) as DirectoryInfo;
        if (target == null || !target.Name.Equals(category, StringComparison.OrdinalIgnoreCase))
            throw new IOException("无法确认数据链接的目标目录。");
        return target;
    }

    static readonly EnumerationOptions localFiles = new() { AttributesToSkip = FileAttributes.ReparsePoint, IgnoreInaccessible = true };

    internal static FileInfo[] PapersIn(DirectoryInfo folder) => !folder.Exists ? [] :
        folder.EnumerateDirectories("*", localFiles)
            .Where(d => Regex.IsMatch(d.Name, "^[a-f0-9]{64}$"))
            .SelectMany(d => d.EnumerateFiles("paper.json", localFiles))
            .Where(f => f.Name == "paper.json").ToArray();

    internal static int DeletePapers(DirectoryInfo folder, FileInfo[] approved)
    {
        var paths = approved.Select(f => f.FullName).ToHashSet();
        int count = 0;
        folder.Refresh();
        if (folder.Exists && folder.Attributes.HasFlag(FileAttributes.ReparsePoint)) throw new IOException("缓存目录已变化。");
        foreach (var f in PapersIn(folder))
        {
            if (!paths.Contains(f.FullName)) continue;
            f.Delete();
            count++;
            if (!f.Directory!.EnumerateFileSystemInfos().Any()) f.Directory.Delete();
        }
        return count;
    }

    Action? refreshStorage;

    static string SizeLabel(string[] keys, CancellationToken token)
    {
        long bytes = 0;
        try
        {
            foreach (var key in keys)
            {
                var folder = StorageRoot(DataRoot, key);
                if (!folder.Exists) continue;
                var files = key == "papers" ? PapersIn(folder) : folder.EnumerateFiles("*", new EnumerationOptions
                {
                    RecurseSubdirectories = true,
                    IgnoreInaccessible = false,
                    AttributesToSkip = FileAttributes.ReparsePoint
                });
                foreach (var file in files)
                {
                    token.ThrowIfCancellationRequested();
                    bytes += file.Length;
                }
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { return "暂时无法统计"; }
        return bytes switch
        {
            < 1024 => $"{bytes} B",
            < 1048576 => $"{bytes / 1024d:N1} KB",
            < 1073741824 => $"{bytes / 1048576d:N1} MB",
            _ => $"{bytes / 1073741824d:N2} GB"
        };
    }

    UIElement StoragePanel()
    {
        var datasets = Note("正在统计…");
        var runs = Note("正在统计…");
        var cache = Note("正在统计…");
        Button Delete(string label, Func<Task> action) => Btn(this, label, async () =>
        {
            if (active || preparing || loading || downloads) throw new Exception("请等待当前评测或下载完成");
            try { await action(); }
            finally { refreshStorage?.Invoke(); }
        });
        var clean = Delete("清理", async () =>
        {
            var folder = StorageRoot(DataRoot, "papers");
            var files = await Task.Run(() => PapersIn(folder));
            if (files.Length == 0) { cache.Text = "暂无试卷缓存"; return; }
            if (!await ConfirmAsync(this, $"删除 {files.Length} 份试卷缓存？\n{folder.FullName}\n已保存的报告和随附试卷将保留。")) return;
            preparing = true;
            Locked();
            try
            {
                int n = await Task.Run(() => DeletePapers(folder, files));
                cache.Text = $"已清理 {n} 份缓存";
                paperKey = paperId = null;
            }
            finally { preparing = false; Locked(); }
        });
        static Border Item(string name, TextBlock detail, Button button, bool first = false) => new()
        {
            Child = Line(Col(Txt(name), detail), button),
            Padding = new(0, 7, 0, 4),
            Style = first ? null : AppStyle("DividerTopBorderStyle")
        };
        var panel = Card(Col(
            Item("数据集缓存", datasets, Delete("管理…", Library), true),
            Item("评测记录", runs, Delete("管理…", History)),
            Item("试卷缓存", cache, clean)));

        CancellationTokenSource? scan = null;
        async Task Refresh()
        {
            scan?.Cancel();
            if (pageIndex != 2) return;
            using var request = new CancellationTokenSource();
            scan = request;
            var token = request.Token;
            try
            {
                await Task.Delay(220, token);
                var sizes = await Task.Run(() => (
                    SizeLabel(storageRoots[..2], token),
                    SizeLabel(["gui-runs"], token),
                    SizeLabel(["papers"], token)), token);
                token.ThrowIfCancellationRequested();
                (datasets.Text, runs.Text, cache.Text) = sizes;
            }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { }
            finally { if (scan == request) scan = null; }
        }
        refreshStorage = () => _ = Safe(this, Refresh);
        panel.Loaded += (_, _) => refreshStorage();
        return panel;
    }
}
