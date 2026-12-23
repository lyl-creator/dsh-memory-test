"""Opt-in Windows integration test. Requires a local Harness and the built ZIP."""
import json
import os
from pathlib import Path
import shutil
import statistics
import subprocess
import tempfile
import time
import zipfile

ROOT = Path(__file__).resolve().parents[1]


def test(directory):
    app = directory / "DSH-Memory"
    with zipfile.ZipFile(ROOT / "dist/DSH-Memory-Windows-x64.zip") as archive:
        archive.extractall(directory)
    data = app / "data/datasets/chat-112"
    data.mkdir(parents=True)
    shutil.copyfile(ROOT / "data/datasets/chat-112/replay.jsonl", data / "replay.jsonl")
    fixture = (ROOT / "evaluation/fixtures/web-model.mjs").read_text("utf8")
    marker = directory / "ready"
    fixture = fixture.replace("import { LlmAdapter } from '@deepseek-ai/dsh-llm';",
        "import {createRequire} from 'node:module'; import {pathToFileURL} from 'node:url'; "
        "const {LlmAdapter}=await import(pathToFileURL(createRequire(process.argv[1]).resolve('@deepseek-ai/dsh-llm')).href);")
    fixture = fixture.replace("export function apply(ctx)", "export async function apply(ctx)")
    fixture = fixture.replace("new Fixture());", "new Fixture()); (await import('node:fs')).writeFileSync("
                              + json.dumps(str(marker)) + ",'ok');")
    adapter = directory / "model.mjs"
    adapter.write_text(fixture, "utf8")
    plugins = [
        dict(id="dsh-eval-replay", name=str(app / "evaluation/replay-web.mjs")),
        dict(id="memory-fixture", name=str(adapter)),
        dict(id="write-probe", name=str(ROOT / "evaluation/fixtures/write-probe.mjs")),
    ]
    patch = [
        dict(id="workspace-changes", disabled=True),
        dict(id="ui-deliverables", disabled=True),
        dict(id="agent-default-model", config=dict(provider="memory-eval", model="fixture")),
        dict(insert=plugins),
    ]
    (app / "evaluation/replay-web.patch.json").write_text(json.dumps(patch), "utf8")
    env = dict(os.environ, DSH_HOME=str(directory / "home"), DSH_TELEMETRY_DISABLED="1",
               DSH_TEST_WRITES=str(directory / "writes.jsonl"))
    env.pop("DEEPSEEK_API_KEY", None)
    runner = ROOT / "tests/bin/Release/net10.0-windows10.0.19041.0/win-x64/Native.exe"
    with subprocess.Popen([runner, app], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          text=True, encoding="utf8") as process:
        def call(path, body=None):
            process.stdin.write(json.dumps(dict(path=path, body=body)) + "\n")
            process.stdin.flush()
            reply = json.loads(process.stdout.readline())
            if reply.get("error"):
                raise RuntimeError(reply["error"])
            return reply

        try:
            call("harness/start", {})
            for _ in range(450):
                time.sleep(.2)
                if call("harness")["state"] == "ready" and marker.exists():
                    break
            else:
                raise RuntimeError("Mock adapter not ready")
            config = dict(dataset="chat-112", historyMode="recorded", limit=1, repeat=1, mode="web",
                          probeMode="paper", webGroup="native", compaction="natural",
                          judgeModel="memory-eval/judge-fixture", archiveSessions=True)
            config.update(experiment="Smoke", experimentId="smoke-3")
            t_start = time.monotonic()
            for variant in ("native", "float", "full"):
                config["webGroup"] = variant
                path = "runs/" + call("runs", config)["id"]
                for _ in range(1200):
                    time.sleep(.5)
                    result = call(path)
                    if result["status"] != "running":
                        break
                assert result["status"] == "completed", result.get("log")
                report = result["summary"]
                group = report["groups"][0]
                assert report["models"] == ["memory-eval/fixture"]
                assert report["paper"]["id"] == "d198f3bd1beaad962335dd0bdc94886ab8e2a9b6c2a7f3e09f48ad983db02ea1"
                assert group["judgedQuestions"] == group["correctQuestions"] == 10
                assert group["averageTokens"] == 150
                assert group["replay"]["writeEvents"] == 122
                assert result["archive"]["archived"] == 11
                assert len(call(path + "/pdf", {})["items"]) == 10
                config.update(paperId=report["paper"]["id"], lockedDigest=report["datasetSha256"])
                assert result["variant"] == variant and result["design"]["experiment"] == "Smoke"
                body = dict(id=result["id"], automatic=True)
                combined = call("compare-web", body)
                if variant != "full":
                    assert not combined
                turns_file = Path(result["output"]) / "turns.jsonl"
                rec = [json.loads(line) for line in turns_file.read_text("utf8").splitlines() if line.strip()]
                rec = [r for r in rec if r.get("recordedAssistant")]
                walls = [r["wallMs"] for r in rec if r.get("wallMs") is not None]
                notifs = sum(1 for r in rec if r.get("notification"))
                print(f"variant={variant} recorded={len(rec)} notified={notifs}/{len(rec)} "
                      f"p50={statistics.median(walls):.1f}ms mean={statistics.mean(walls):.1f}ms sum={sum(walls)/1000:.2f}s")
            assert call("compare-web", body) == combined
            merged = call("runs/" + combined["id"])["summary"]
            assert [g["id"] for g in merged["groups"]] == ["native", "float", "full"]
            assert len(merged["webSources"]) == 3
            print(f"Harness integration passed in {time.monotonic() - t_start:.1f}s")
        finally:
            process.stdin.close()
            process.wait(timeout=20)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(dir=ROOT / "data", ignore_cleanup_errors=True) as folder:
        test(Path(folder))
