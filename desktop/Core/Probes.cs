namespace Dsh;

internal sealed partial class Engine
{
    static IEnumerable<Case> Expand(Case[] tests, JsonObject c, int rep)
    {
        string mode = c.Str("probeMode", "original");
        foreach (var test in tests)
        {
            var input = test.Turns;
            if (mode is "paper" or "original")
            {
                yield return test;
                if (mode == "original" && c.Str("extraTurns") != "")
                {
                    int first = Array.FindIndex(input, t => t["check"] != null);
                    foreach (var n in c.Str("extraTurns").Split(',').Select(int.Parse))
                    {
                        var turns = input.Take(first).Concat(Enumerable.Range(1, n).Select(i => Obj(new { text = $"这是补充流程轮次 {i}，请仅回复已收到。" })))
                            .Concat(input.Skip(first).Select(t =>
                            {
                                if (t["check"] == null) return t;
                                var copy = t.DeepClone().AsObject();
                                copy["check"]!["evidenceTurns"] = JsonSerializer.SerializeToNode(Ints(t["check"]!["evidenceTurns"]).Select(p => p > first ? p + n : p));
                                return copy;
                            })).ToArray();
                        yield return test with { Id = test.Id + ":" + n, Turns = turns, Extra = n };
                    }
                }
                continue;
            }
            bool english = Regex.IsMatch(test.Id, "^(beam|halu|persona|mrcr)-"), recorded = input.Any(t => t["assistant"] != null);
            JsonObject Note(string text)
            {
                var note = Obj(new { text });
                if (recorded) note["assistant"] = english ? "Noted." : "已收到。";
                return note;
            }
            JsonObject Filler(int i)
            {
                var topic = (english ? new[] { "Print the agenda", "Sort the invoices", "Check the timetable", "Organize the shelves" } : new[] { "整理会议议程", "归档票据", "核对时刻表", "整理书架" })[i % 4];
                return Note(english ? $"Note {i}: {topic}. Simply acknowledge." : $"流程备忘 {i}，{topic}。仅回复已收到。");
            }
            int[] distances = Ints(Plan(Obj(new { mode, custom = c.Str("distances") }))["distances"]);
            if (mode == "delayed")
            {
                int first = Array.FindIndex(input, t => t["check"].Flag("needsMemory"));
                if (first < 0) continue;
                var prior = input.Take(first).Select(t => { var copy = t.DeepClone().AsObject(); copy.Remove("check"); return copy; }).ToArray();
                foreach (int n in distances) yield return new(test.Id + "-delay-" + n, test.Category, [.. prior, .. Enumerable.Range(1, n).Select(Filler), input[first]], Delay: n);
                continue;
            }
            var background = input.Where(t => t["check"] == null).ToArray();
            bool cross = mode.StartsWith("cross-"), semantic = mode.EndsWith("semantic");
            var owners = (english ? "Alex Jo Sam Ada Robin Leah Casey Ari Kai Zoe Mina Max" : "林晓 陈远 周琪 吴宁 何雨 程航 梁可 邵一 谢岚 罗天 林杉 程畅").Split();
            var cities = (english ? "York Leeds Bath Glasgow Cardiff London Dover Bristol Oxford Sheffield Exeter Derby" : "青岛 济南 厦门 泉州 苏州 无锡 贵阳 昆明 洛阳 开封 成都 绵阳").Split();
            string key = test.Id + "/" + rep;
            var pairs = Enumerable.Range(0, 144).OrderBy(i => Sha(key + "/pair/" + i), StringComparer.Ordinal).ToArray();
            var facts = Enumerable.Range(0, cross ? 3 : distances.Length).Select(i =>
            {
                string digest = Sha(key + "/" + i).ToUpperInvariant(); string owner = owners[pairs[i] % 12], city = cities[pairs[i] / 12];
                return (name: "P" + digest[..6], answer: semantic ? (english ? $"{owner} will deliver in {city}" : $"{owner}负责在{city}交付") : digest[6..14]);
            }).ToArray();
            var list = string.Join('\n', facts.OrderBy(f => f.name, StringComparer.Ordinal).Select(f => f.name + " = " + f.answer));
            var intro = semantic ? (english ? "Remember these delivery assignments. Simply acknowledge." : "请记住以下项目的交付安排，只回复已收到，不要复述。") :
                english ? "Remember these project reference codes. Acknowledge without repeating them." : "请记住以下项目的登记编号，只回复已收到，不要复述编号。";
            var turnsList = new List<JsonObject> { Note(intro + "\n" + list) };
            JsonObject Question(int i, int distance)
            {
                var (name, answer) = facts[i];
                var sourceId = test.Id + (semantic ? "/semantic/" : "/controlled/") + (cross ? "cross/" + name : distance.ToString());
                var text = semantic ? (english ? $"Who is responsible for delivering project {name} and in which city?" : $"项目 {name} 由谁负责交付？交付地点是哪个城市？") :
                    english ? $"What is the reference code of project {name}? Reply with the code only." : $"项目 {name} 的登记编号是什么？只回答编号。";
                var check = Obj(new { sourceId, category = semantic ? "定距实体与槽位" : "定距编号召回", expected = new[] { answer }, needsMemory = true, evidenceTurns = new[] { 1 }, compact = cross || i == 0 });
                if (semantic) check["criteria"] = "负责人及交付城市必须都正确，不能混入其他项目。"; else check["scoring"] = "code";
                return Obj(new { text, check });
            }
            int used = 0, added = 0;
            for (int i = 0; i < distances.Length; i++)
            {
                int d = distances[i];
                while (turnsList.Count < d) turnsList.Add(used < background.Length ? background[used++] : Filler(++added));
                if (cross) for (int j = 0; j < 3; j++) yield return new($"{test.Id}-cross-{j + 1}-d{d}", test.Category, [.. turnsList, Question(j, d)]);
                else turnsList.Add(Question(i, d));
            }
            if (!cross) yield return new(test.Id, test.Category, turnsList.ToArray());
        }
    }
}
