using System.Net.Http;
using System.Net.WebSockets;
namespace Dsh;

internal sealed partial class Engine
{
    // Respond only to clarification events for the currently submitted session.
    // Permission requests and other windows always continue down the chain.
    sealed class QuestionEvents : IDisposable
    {
        readonly ClientWebSocket socket = new();
        readonly HttpClient http = new(new HttpClientHandler { AllowAutoRedirect = false, UseProxy = false }) { Timeout = TimeSpan.FromSeconds(10) };
        readonly TaskCompletionSource ready = new(TaskCreationOptions.RunContinuationsAsynchronously);
        readonly ConcurrentQueue<JsonObject> skipped = new();
        readonly string streamId = Guid.NewGuid().ToString();
        volatile string session = "";
        volatile bool closed;
        public void Start(JsonObject connection)
        {
            string origin = connection.Str("origin"), cookie = connection.Str("cookie");
            var endpoint = new UriBuilder(origin) { Scheme = origin.StartsWith("https:") ? "wss" : "ws", Path = "/api/remote.mux" };
            socket.Options.Proxy = null;
            foreach (var (key, value) in new[] { ("Origin", origin), ("Cookie", cookie) })
            {
                socket.Options.SetRequestHeader(key, value);
                http.DefaultRequestHeaders.TryAddWithoutValidation(key, value);
            }
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
            try
            {
                socket.ConnectAsync(endpoint.Uri, timeout.Token).GetAwaiter().GetResult();
                var open = Json(new { type = "open", streamId, endpoint = "$events", payload = new { args = new { } } });
                socket.SendAsync(new ArraySegment<byte>(Encoding.UTF8.GetBytes(open)), WebSocketMessageType.Text, true, timeout.Token).GetAwaiter().GetResult();
                _ = Listen(origin);
                ready.Task.WaitAsync(timeout.Token).GetAwaiter().GetResult();
            }
            catch { throw new IOException("Harness 澄清问题通道连接失败，请检查本机服务。"); }
        }
        async Task Listen(string origin)
        {
            string clientId = "";
            try
            {
                byte[] buffer = new byte[8192];
                while (socket.State == WebSocketState.Open)
                {
                    using var frame = new MemoryStream();
                    WebSocketReceiveResult part;
                    do
                    {
                        part = await socket.ReceiveAsync(new ArraySegment<byte>(buffer), CancellationToken.None);
                        if (part.MessageType != WebSocketMessageType.Text || frame.Length > 4000000) return;
                        frame.Write(buffer, 0, part.Count);
                    } while (!part.EndOfMessage);
                    var msg = JsonNode.Parse(frame.ToArray())!;
                    if (msg.Str("streamId") != streamId) continue;
                    if (msg.Str("type") != "item") return;
                    var item = msg["value"];
                    if (item.Str("type") == "ready") { clientId = item.Str("clientId"); ready.TrySetResult(); continue; }
                    if (item.Str("type") != "waterfall") continue;
                    string owner = session;
                    var questions = item?["request"].Rows("questions") ?? [];
                    bool skip = owner != "" && item.Str("agentId") == owner && item.Str("event") == "user-questions/request" && questions.Length > 0 && questions.All(q => q.Str("id") != "" && !q.ContainsKey("intent"));
                    object outcome = skip ? new { kind = "result", value = new { answers = questions.Select(q => new { id = q.Str("id"), selected = Array.Empty<string>() }) } } : new { kind = "next" };
                    var body = Json(new { type = "client-request", method = "$events/result", rpcId = Guid.NewGuid(), payload = new { args = new { clientId, eventId = item.Str("eventId"), outcome } } });
                    using var response = await http.PostAsync(origin + "/api/$events/result", new StringContent(body, Encoding.UTF8, "application/json"));
                    if (skip && response.IsSuccessStatusCode && JsonNode.Parse(await response.Content.ReadAsStringAsync())?["result"].Flag("ok") == true)
                        skipped.Enqueue(Obj(new { type = "web-question-skipped", session = owner, count = questions.Length }));
                }
            }
            catch (Exception ex) when (ex is WebSocketException or IOException or HttpRequestException or OperationCanceledException or ObjectDisposedException or JsonException) { }
            finally { closed = true; ready.TrySetCanceled(); }
        }
        public void Begin(string id)
        {
            if (closed) throw new IOException("Harness 澄清问题连接已断开。");
            session = id;
        }
        public void End(JsonObject result)
        {
            var id = session; session = "";
            while (skipped.TryDequeue(out var item)) if (item.Str("session") == id) result["records"]?.AsArray().Add(item);
        }
        public void Dispose() { socket.Dispose(); http.Dispose(); }
    }
}
