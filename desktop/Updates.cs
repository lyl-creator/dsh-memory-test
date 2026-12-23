using System.Net.Http;
using System.Security.Cryptography;

namespace Dsh;

internal static class Releases
{
    internal const string FileName = "DSH-Memory-Windows-x64.zip";
    internal const string Repository = "https://github.com/lyl-creator/dsh-memory-test";
    internal const string Site = Repository + "/releases";
    static readonly HttpClient client = new() { Timeout = TimeSpan.FromSeconds(20) };
    internal record Package(string Tag, Version Version, string Url, string Digest, long Bytes);
    static Releases() => client.DefaultRequestHeaders.UserAgent.ParseAdd("DSH-Memory/2.2");

    internal static async Task<Package> Latest()
    {
        var release = JsonNode.Parse(await client.GetStringAsync("https://api.github.com/repos/lyl-creator/dsh-memory-test/releases/latest"))!;
        string tag = release.Str("tag_name");
        if (!Regex.IsMatch(tag, @"^v?\d+\.\d+\.\d+$") || !Version.TryParse(tag.TrimStart('v'), out var v))
            throw new Exception("无法识别发布版本。");
        var file = release.Rows("assets").FirstOrDefault(x => x.Str("name") == FileName);
        string url = Site + "/download/" + tag + "/" + FileName;
        if (file.Str("browser_download_url") != url || !Regex.IsMatch(file.Str("digest"), "^sha256:[0-9a-f]{64}$") || file.Num("size") <= 0)
            throw new Exception("发布页缺少可验证的 Windows 便携包。");
        return new(tag, v, url, file.Str("digest")[7..], file.Num("size"));
    }

    internal static async Task Download(Package package, string path, IProgress<int> progress)
    {
        string temp = path + "." + Guid.NewGuid() + ".part";
        using var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(15));
        var ct = timeout.Token;
        try
        {
            using var response = await client.GetAsync(package.Url, HttpCompletionOption.ResponseHeadersRead, ct);
            response.EnsureSuccessStatusCode();
            await using var input = await response.Content.ReadAsStreamAsync(ct);
            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            long total = 0;
            int last = -1;
            await using (var output = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, true))
            {
                byte[] buf = new byte[81920];
                int n;
                while ((n = await input.ReadAsync(buf, ct)) > 0)
                {
                    total += n;
                    if (total > package.Bytes) throw new IOException("更新包过大。");
                    hash.AppendData(buf, 0, n);
                    await output.WriteAsync(buf.AsMemory(0, n), ct);
                    int percent = (int)(total * 100 / package.Bytes);
                    if (last != percent) progress.Report(last = percent);
                }
            }
            if (total != package.Bytes || Convert.ToHexStringLower(hash.GetHashAndReset()) != package.Digest)
                throw new IOException("下载不完整或 SHA-256 校验失败。");
            File.Move(temp, path, true);
        }
        finally { File.Delete(temp); }
    }
}

internal sealed partial class Workbench
{
    Func<Task> checkLatest = null!;

    UIElement UpdatePage()
    {
        var currentVersion = typeof(Workbench).Assembly.GetName().Version!;
        var state = Txt("检查最新版本", 18, true);
        var detail = Note("仅在手动点击时联网检查");
        Releases.Package? latest = null;
        Button check = null!;
        var download = Btn(this, "下载便携包", async () =>
        {
            if (latest == null) return;
            var path = await PickSaveFileAsync(this, Releases.FileName, "Windows 便携包", ".zip");
            if (path == null) return;
            check.IsEnabled = false;
            try
            {
                var progress = new Progress<int>(v => detail.Text = $"正在下载   {v}%");
                await Releases.Download(latest, path, progress);
                state.Text = "下载完成，SHA-256 校验通过";
                detail.Text = "关闭程序后解压覆盖，保留 data 目录即可";
            }
            catch (Exception e) { detail.Text = "下载失败：" + e.Message; }
            finally { check.IsEnabled = true; }
        }, true);
        download.Visible(false);
        checkLatest = async () =>
        {
            if (!check.IsEnabled) return;
            check.IsEnabled = false;
            download.Visible(false);
            state.Text = "正在检查…";
            detail.Text = "";
            try
            {
                latest = await Releases.Latest();
                bool newer = latest.Version > Version.Parse(currentVersion.ToString(3));
                state.Text = newer ? "发现新版本 " + latest.Tag : "暂无更新";
                detail.Text = $"GitHub 最新正式版   {latest.Tag}     ·     Windows x64    {latest.Bytes / 1048576d:N1} MB";
                download.Visible(newer);
            }
            catch (Exception e) { state.Text = "检查失败"; detail.Text = e.Message; }
            finally { check.IsEnabled = true; }
        };
        check = Btn(this, "检查更新", checkLatest);
        var statusRow = SettingsRow("\uE895", "检查最新版本", detail, Row(check, download), first: true);
        if (statusRow.Child is Grid statusGrid && statusGrid.Children[1] is StackPanel textCol)
        {
            state.FontSize = 14;
            state.Margin = new(0);
            textCol.Children[0] = state;
        }
        return PageBody("检查更新",
            $"当前版本 {currentVersion.ToString(3)} · Windows x64 · 手动检查 GitHub Releases 最新正式版与校验信息",
            SettingsSection("版本状态"),
            SettingsGroup(statusRow),
            SettingsSection("发布渠道"),
            SettingsGroup(
                SettingsRow("\uE774", "GitHub Releases", "查看历史版本说明、校验文件与便携包下载", Act("发布记录", () => Launch(Releases.Site)), first: true)));
    }
}
