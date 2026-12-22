using Dsh;
using System.IO;
using System.Text.Json.Nodes;
using System.Text;
Console.OutputEncoding = new UTF8Encoding(false);
using var engine = new Engine(Path.GetFullPath(args[0]));
engine.Start();
if (args.Contains("--check") || args.Contains("--audit"))
{
    await Checks.Run(engine, args.Contains("--audit")); return;
}
if (args.Length == 3 && args[1] == "--pdf")
{
    var r = await engine.Call("runs/" + args[2]);
    var sample = await engine.Call("runs/" + args[2] + "/pdf", new { });
    await Pdf.Write(Path.Combine(args[0], "data", "test.pdf"), r["summary"]!, r["display"]!, sample); return;
}
while (Console.ReadLine() is string line)
{
    try
    {
        var r = JsonNode.Parse(line)!;
        Console.WriteLine((await engine.Call(r.Str("path"), r["body"], r["method"]?.ToString())).ToJsonString());
    }
    catch (Exception e) { Console.WriteLine(new JsonObject { ["error"] = e.ToString() }.ToJsonString()); }
}
