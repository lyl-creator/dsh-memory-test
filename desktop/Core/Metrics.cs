namespace Dsh;

internal sealed partial class Engine
{
    static double? Rate(int n, int total) => total == 0 ? null : (double)n / total;
    static double? Mean(IEnumerable<JsonObject> rows, string key) => rows.Select(x => Value(x, key)).Average();
    static double? Quantile(IEnumerable<double?> values, double q)
    {
        var v = values.OfType<double>().Order().ToArray();
        return v.Length == 0 ? null : v[(int)Math.Ceiling(v.Length * q) - 1];
    }
    static JsonObject Stats(IEnumerable<double?> values)
    {
        var v = values.OfType<double>().Select(x => (double?)x).ToArray();
        return Obj(new { n = v.Length, p50 = Quantile(v, .5), p95 = Quantile(v, .95) });
    }
    static bool Right(JsonObject r) => Judged(r) && r.Flag("correct");
    static bool Covered(JsonObject r) => r.Flag("needsMemory") && r.Rows("evidence").Length > 0 && r.Num("compactedEvidence") == r.Rows("evidence").Length;
    static double? Accuracy(IEnumerable<JsonObject> rows) => rows.Any(Judged) ? Rate(rows.Count(Right), rows.Count()) : null;
    static JsonObject Metrics(string id, JsonObject[] rows, JsonObject[] turns)
    {
        var valid = rows.Where(x => x.Str("status") == "ok" && x["judgement"].Str("decision") != "unavailable").ToArray();
        var judged = rows.Where(Judged).ToArray();
        var memory = rows.Where(x => x.Flag("needsMemory")).ToArray();
        var covered = rows.Where(Covered).ToArray();
        var compressed = rows.Where(x => x.Flag("afterCompaction")).ToArray();
        var stale = judged.Where(x => x.Flag("testsStale")).ToArray();
        var complete = rows.Where(x => x["conversation"].Flag("completed") && x["conversation"]?["tokens"]?["total"] != null).Select(x => x["conversation"]!["tokens"]!.AsObject()).ToArray();
        var cache = complete.Where(x => x["cacheRead"] != null && x["input"] != null).ToArray();
        int read = cache.Sum(x => x.Num("cacheRead")), input = cache.Sum(x => x.Num("cacheInput", x.Num("input")));
        var events = turns.SelectMany(x => x.Rows("events")).ToArray();
        JsonObject[] Events(string type) => events.Where(e => e.Str("type") == type).ToArray();
        var writes = Events("memory-write"); var recalls = Events("recall"); var pressure = Events("pressure-check"); var inc = Events("memory-compress");
        static int? SumOpt(JsonObject[] items, string key) => items.Any(x => x[key] != null) ? items.Sum(x => x.Num(key)) : null;
        var reductions = inc.Where(x => x.Num("beforeTokens") > 0 && x["afterTokens"] != null)
            .Select(x => (double?)(1.0 - (double)x.Num("afterTokens") / x.Num("beforeTokens"))).ToArray();
        var gate = valid.Where(r => r["probe"]?["searched"] != null).ToArray();
        var pos = gate.Where(r => r.Flag("needsMemory")).ToArray(); var neg = gate.Except(pos).ToArray();
        var probes = valid.Where(x => x.Flag("needsMemory") && x["probe"] != null).Select(x => x["probe"]!.AsObject()).ToArray();
        var wrongMem = valid.Where(x => x.Flag("needsMemory") && Judged(x) && !Right(x) && x["probe"] is JsonObject).ToArray();
        int gateMiss = 0, retrievalMiss = 0, injectionMiss = 0, answerError = 0;
        foreach (var r in wrongMem)
        {
            var p = r["probe"]!.AsObject();
            if (p["searched"] != null && !p.Flag("searched")) gateMiss++;
            else if (p.Flag("searched") && Value(p, "candidateRecall") == 0) retrievalMiss++;
            else if (Value(p, "candidateRecall") > 0 && Value(p, "injectionRecall") == 0) injectionMiss++;
            else if (Value(p, "injectionRecall") > 0) answerError++;
        }
        int attrObserved = gateMiss + retrievalMiss + injectionMiss + answerError;
        var replay = new
        {
            turns = turns.Length,
            compactionCount = Events("compaction").Length,
            writeEvents = writes.Length,
            recallEvents = recalls.Length,
            contextWindow = events.Select(x => Value(x, "contextWindow")).Max(),
            pressure = new { checks = pressure.Length, peak = pressure.Select(x => Value(x, "tokens")).Max(), triggers = pressure.Count(x => x.Num("tokens") >= x.Num("threshold")) },
            ruleExtraction = Stats(writes.Select(x => Value(x, "ruleExtractionMs"))),
            modelExtraction = Stats(writes.Select(x => Value(x, "modelExtractionMs"))),
            write = Stats(writes.Select(x => Value(x, "writeMs"))),
            lookup = Stats(recalls.Select(x => Value(x["search"], "elapsedMs"))),
            hashLookup = Stats(recalls.Select(x => Value(x["search"], "hashMs"))),
            rerank = Stats(recalls.Select(x => Value(x["search"], "rerankMs"))),
            compaction = Stats(Events("compaction-duration").Select(x => Value(x, "elapsedMs"))),
            lifecycle = new
            {
                inserted = SumOpt(writes, "inserted"),
                updated = SumOpt(writes, "updated"),
                evicted = SumOpt(writes, "evicted"),
                deleted = SumOpt(writes, "deleted"),
                entities = SumOpt(writes, "entities"),
                intents = SumOpt(writes, "intents"),
                slots = SumOpt(writes, "slots")
            },
            incrementalCompression = new
            {
                events = inc.Length,
                elapsed = Stats(inc.Select(x => Value(x, "elapsedMs"))),
                avgReductionRate = reductions.Length > 0 ? reductions.Average() : null,
                mergedFacts = SumOpt(inc, "mergedFacts")
            },
            byCompaction = turns.GroupBy(x => x.Flag("compacted")).Select(g => new
            {
                compacted = g.Key,
                turns = g.Count(),
                ttft = Stats(g.Select(x => Value(x["timing"], "ttftMs"))),
                turn = Stats(g.Select(x => Value(x["timing"], "turnMs"))),
                averageInputTokens = g.Select(x => Value(x["tokens"], "input")).Average(),
                peakConversationInputTokens = g.Select(x => Value(x, "peakConversationInputTokens")).Max(),
                auxiliaryCalls = g.Sum(x => x.Num("auxiliaryCalls"))
            })
        };
        return Obj(new
        {
            id,
            runs = rows.Length,
            valid = valid.Length,
            judgedQuestions = judged.Length,
            correctQuestions = rows.Count(Right),
            reviewQuestions = rows.Count(x => x["judgement"].Str("decision") == "review"),
            skippedQuestions = rows.Length - valid.Length,
            accuracy = Accuracy(rows),
            judgedAccuracy = Accuracy(judged),
            memoryQuestions = memory.Length,
            memoryAccuracy = Accuracy(memory),
            coveredQuestions = covered.Length,
            coveredAccuracy = Accuracy(covered),
            compressedQuestions = compressed.Length,
            compressedAccuracy = Accuracy(compressed),
            staleQuestions = stale.Length,
            staleRate = Rate(stale.Count(x => x.Flag("stale")), stale.Length),
            abstentionQuestions = rows.Count(x => x.Flag("abstentionExpected")),
            correctRefusals = judged.Count(x => x.Flag("refused") && Right(x)),
            unexpectedRefusals = judged.Count(x => x.Flag("refused") && !Right(x)),
            averageTokens = Mean(complete, "total"),
            averageInputTokens = Mean(complete, "input"),
            averageOutputTokens = Mean(complete, "output"),
            completeUsage = complete.Length,
            cacheHitRate = Rate(read, input),
            cache = new { read, input },
            ttft = Stats(valid.Select(r => Value(r["timing"], "ttftMs"))),
            turn = Stats(valid.Select(r => Value(r["timing"], "turnMs"))),
            injectionQuestions = probes.Count(x => x["injectionRecall"] != null),
            retrievalQuestions = probes.Count(x => x["candidateRecall"] != null),
            candidateRecall = Mean(probes, "candidateRecall"),
            reciprocalRank = Mean(probes, "reciprocalRank"),
            preRerankMrr = Mean(probes, "preRerankMrr"),
            rerankMrrGain = Mean(probes, "rerankMrrGain"),
            injectionRecall = Mean(probes, "injectionRecall"),
            injectedBytes = Mean(probes, "injectedBytes"),
            failureAttribution = new { observed = attrObserved, gateMiss, retrievalMiss, injectionMiss, answerError },
            gateObserved = gate.Length,
            gateFalseNegative = Rate(pos.Count(r => !r["probe"].Flag("searched")), pos.Length),
            gateFalsePositive = Rate(neg.Count(r => r["probe"].Flag("searched")), neg.Length),
            gateErrors = valid.Count(r => r["probe"].Flag("searchFailed")),
            replay,
            categories = rows.GroupBy(x => x.Str("category")).Select(g => new { category = g.Key, n = g.Count(), accuracy = Accuracy(g), compressedN = g.Count(x => x.Flag("afterCompaction")), compressedAccuracy = Accuracy(g.Where(x => x.Flag("afterCompaction"))) }),
            paperBreakdown = rows.Where(x => x["paperOrigin"] != null).GroupBy(x => x.Str("paperOrigin") + (x.Flag("abstentionExpected") ? " · 拒答" : " · 记忆")).Select(g => new { origin = g.Key, judged = g.Count(Judged), planned = g.Count(), accuracy = Accuracy(g.Where(Judged)), covered = g.Count(Covered), coveredAccuracy = Accuracy(g.Where(Covered)) }),
            controlledRetention = judged.Where(x => x.Flag("needsMemory")).GroupBy(x => x.Num("delay", x.Num("extraTurns"))).Select(g => new { distance = g.Key, n = g.Count(), accuracy = Accuracy(g) })
        });
    }
    static string RowKey(JsonObject x) => x.Str("repetition") + "/" + x.Str("caseId");
    static JsonObject Pair(string baseline, string candidate, JsonObject[] a, JsonObject[] b)
    {
        var all = a.Join(b, RowKey, RowKey, (x, y) => (x, y)).ToArray();
        var pairs = all.Where(p => Judged(p.x) && Judged(p.y)).ToArray();
        var comp = pairs.Where(p => Covered(p.x) && Covered(p.y)).ToArray();
        var mem = pairs.Where(p => p.x.Flag("needsMemory") && p.y.Flag("needsMemory")).ToArray();
        var stale = pairs.Where(p => p.x.Flag("testsStale") && p.y.Flag("testsStale")).ToArray();
        object ProbeDelta(string key)
        {
            var d = mem.Select(p => Value(p.y["probe"], key) - Value(p.x["probe"], key)).OfType<double>().ToArray();
            return new { delta = d.Length == 0 ? null : (double?)d.Average(), n = d.Length };
        }
        var usage = all.Where(p => p.x["conversation"].Flag("completed") && p.y["conversation"].Flag("completed"))
            .Select(p => (x: Value(p.x["conversation"]?["tokens"], "total"), y: Value(p.y["conversation"]?["tokens"], "total"))).Where(p => p.x != null && p.y != null).ToArray();
        object Latency(string key)
        {
            var v = all.Select(p => Value(p.y["timing"], key) - Value(p.x["timing"], key)).Where(x => x != null).ToArray();
            return new { n = v.Length, p50DeltaMs = Quantile(v, .5), p95DeltaMs = Quantile(v, .95) };
        }
        return Obj(new
        {
            baseline,
            candidate,
            pairs = pairs.Length,
            @fixed = pairs.Count(p => Right(p.y) && !Right(p.x)),
            regressed = pairs.Count(p => Right(p.x) && !Right(p.y)),
            compressedPairs = comp.Length,
            compressedFixed = comp.Count(p => Right(p.y) && !Right(p.x)),
            compressedRegressed = comp.Count(p => Right(p.x) && !Right(p.y)),
            coveredPairs = comp.Length,
            stalePairs = stale.Length,
            staleDelta = Rate(stale.Count(p => p.y.Flag("stale")) - stale.Count(p => p.x.Flag("stale")), stale.Length),
            candidateRecall = ProbeDelta("candidateRecall"),
            injectionRecall = ProbeDelta("injectionRecall"),
            memoryPairs = mem.Length,
            memoryDelta = Accuracy(mem.Select(p => p.y)) - Accuracy(mem.Select(p => p.x)),
            coveredDelta = Accuracy(comp.Select(p => p.y)) - Accuracy(comp.Select(p => p.x)),
            accuracyDelta = Accuracy(pairs.Select(p => p.y)) - Accuracy(pairs.Select(p => p.x)),
            tokenPairs = usage.Length,
            tokenDelta = usage.Select(p => p.y - p.x).Average(),
            tokenSavings = usage.Sum(p => p.x) > 0 ? 1 - usage.Sum(p => p.y) / usage.Sum(p => p.x) : null,
            ttft = Latency("ttftMs"),
            turn = Latency("turnMs")
        });
    }
    internal static void Summarize(JsonObject s, List<JsonObject> rows, List<JsonObject> turns)
    {
        var ids = rows.Select(x => x.Str("variant")).Distinct().ToArray();
        s["variants"] = JsonSerializer.SerializeToNode(ids.Select(id => new { id }));
        var sets = ids.ToDictionary(id => id, id => rows.Where(x => x.Str("variant") == id).ToArray());
        s["groups"] = JsonSerializer.SerializeToNode(ids.Select(id => Metrics(id, sets[id], turns.Where(t => t.Str("variant") == id).ToArray())));
        s["pairs"] = JsonSerializer.SerializeToNode(ids.SelectMany((a, i) => ids.Skip(i + 1).Select(b => Pair(a, b, sets[a], sets[b]))));
        var bins = rows.Where(x => x.Flag("needsMemory") && (x["delay"] ?? x["recentDistance"]) != null)
            .GroupBy(x => x.Num("delay", x.Num("recentDistance"))).OrderBy(x => x.Key);
        s["decay"] = JsonSerializer.SerializeToNode(bins.Select(g =>
        {
            var matched = g.GroupBy(RowKey).Where(q => q.Count() == ids.Length && q.All(Judged)).SelectMany(x => x).ToArray();
            return new
            {
                distance = g.Key,
                planned = g.Count() / ids.Length,
                n = matched.Length / ids.Length,
                scores = ids.Select(id =>
                {
                    var group = matched.Where(x => x.Str("variant") == id);
                    return new { id, correct = group.Count(Right), accuracy = Accuracy(group) };
                })
            };
        }));
        var events = turns.SelectMany(t => t.Rows("events").Select(e => (id: t.Str("variant"), e))).ToArray();
        var sizes = events.Where(x => x.e["facts"] != null).GroupBy(x => x.e.Num("facts")).OrderBy(g => g.Key).Select(g =>
        {
            var a = g.Where(x => x.id == "float").Select(x => x.e).ToArray(); var b = g.Where(x => x.id == "full").Select(x => x.e).ToArray();
            var f = Mean(a, "codeBytes"); var d = Mean(b, "codeBytes");
            return new { facts = g.Key, pairs = Math.Min(a.Length, b.Length), floatCodeBytes = f, dshCodeBytes = d, codeSavings = f > 0 ? 1 - d / f : null, floatDatabaseBytes = Mean(a, "databaseBytes"), dshDatabaseBytes = Mean(b, "databaseBytes") };
        }).Where(x => x.pairs > 0);
        var searches = events.Where(x => x.e["search"]?["scannedFacts"] != null).GroupBy(x => x.e["search"].Num("scannedFacts")).Select(g =>
        {
            JsonObject Times(string id) => Stats(g.Where(x => x.id == id).Select(x => Value(x.e["search"], "elapsedMs")));
            var a = Times("float"); var b = Times("full"); return new { facts = g.Key, pairs = Math.Min(a.Num("n"), b.Num("n")), @float = a, dsh = b };
        }).Where(x => x.pairs > 0);
        s["matchedIndex"] = Obj(new { sizes, searches });
    }
}
