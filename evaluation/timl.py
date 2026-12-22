import hashlib, json, re, urllib.request
from datetime import datetime

FILES = {'sessions.jsonl': '53a6545cfcdcf6c14fc191662decb6455cbe1ea0f8f79c39801d07ffb8f6ea34', 'questions.jsonl': 'a6835de49ee3338436a2b0fc7f5fc4c32da164d39e3157c6f5fd4f6912bfb961', 'governance_cases_v1.jsonl': 'df1bc505a7f32d17ca75d916c965719b6fd3f6c356d69ab195129c93d0118daf', 'splits.json': '8914253c3fe7593d170febbc20bb704b3c5e67972af61f85b84b3f5c619111c4'}

BASE = "https://raw.githubusercontent.com/lyirs/TimlMemBench/447b195344a2feaf995176446379e60632831f94/data/timlmembench/zh/canonical/"
TYPES = dict(knowledge_update="槽位更正", current_state="槽位更正", temporal_reasoning="时间推理",
             abstention="无证据拒答", information_extraction="信息抽取与指代")


def read(folder, file):
    path = folder / file
    if path.exists():
        data = path.read_bytes()
    else:
        with urllib.request.urlopen(BASE + file, timeout=90) as response:
            data = response.read()
    if hashlib.sha256(data).hexdigest() != FILES[file]:
        raise ValueError("TimlMemBench 文件校验失败 " + file)
    if not path.exists():
        path.write_bytes(data)
    return [json.loads(x) for x in data.splitlines()] if file.endswith("jsonl") else json.loads(data)


def unique(values):
    return list(dict.fromkeys(v for v in values if v and v.strip()))


def convert(folder):
    sessions, questions, governance, splits = (read(folder, f) for f in FILES)
    dev, train = set(splits["dev"]), set(splits["train"])
    historical = {q["world_id"] for q in questions if q["question_type"] == "temporal_reasoning" and q["question_id"] in train}
    selected = [q for q in questions if q["question_id"] in dev or (q["world_id"] in historical and q["question_id"] in train)]
    cases = []
    for world in sorted({q["world_id"] for q in selected}):
        timeline = sorted((s for s in sessions if s["world_id"] == world),
                          key=lambda s: (datetime.fromisoformat(s["started_at"].split(" -> ")[0].replace("Z", "+00:00")), s["session_id"]))
        history = [dict(t, session=s["session_id"]) for s in timeline for t in s["turns"] if t["text"].strip()]
        positions = {t["turn_id"]: i for i, t in enumerate(history, 1)}
        ends = {t["session"]: i for i, t in enumerate(history, 1)}
        candidates = []
        for q in selected:
            if q["world_id"] != world or q["question_type"] not in TYPES:
                continue
            candidates.append(dict(id=q["question_id"], split="dev" if q["question_id"] in dev else "train",
                stop=ends.get((q.get("source_session_window") or {}).get("end_session_id"), 0),
                category=TYPES[q["question_type"]], prompt=q["prompt"], expected=unique([q["expected_answer"], *q["acceptable_answers"]]),
                evidence=q["evidence_turn_ids"], abstain=q.get("unanswerable", False)))
        for g in governance:
            if g["sample_id"] != world or g["case_type"] != "supersede_correctness":
                continue
            evidence = g["operation_turn_ids"]
            stale = unique(v for v in g["forbidden_answer_spans"] if v not in g["expected_answer"])
            if stale:
                candidates.append(dict(id=g["case_id"], split="train" if world in historical else "dev",
                    stop=max(positions.get(t, len(history)+1) for t in g["setup_turn_ids"] + evidence),
                    category="槽位更正", prompt=g["query"], expected=unique([g["expected_answer"]]), evidence=evidence, stale=stale))
        groups = {}
        for x in sorted(candidates, key=lambda x: ("stale" not in x, x["stop"], x["id"])):
            if (30 <= x["stop"] <= len(history) and x["expected"] and x["prompt"].strip()
                    and (x.get("abstain") or x["evidence"]) and all(positions.get(t, 1e9) <= x["stop"] for t in x["evidence"])):
                groups.setdefault(x["category"], x)
        if not groups or world in historical and "时间推理" not in groups:
            continue
        turns, actual = [], {}
        probes = sorted(groups.values(), key=lambda x: (x["stop"], x["id"]))
        for i, t in enumerate(history[:probes[-1]["stop"]], 1):
            date = t["timestamp"][:10] + " " if t.get("timestamp") else ""
            turns.append("请记住一条历史对话记录，并只回复「已收到」。\n" + date + t["speaker_id"] + "说：\n" + t["text"])
            actual[t["turn_id"]] = len(turns)
            for x in probes:
                if x["stop"] != i:
                    continue
                check = dict(sourceId=x["id"], sourceSplit=x["split"], category=x["category"], expected=x["expected"],
                             evidenceTurns=list(dict.fromkeys(actual[v] for v in x["evidence"])),
                             needsMemory=not x.get("abstain"), abstention=bool(x.get("abstain")))
                if x.get("stale"):
                    check.update(currentState=True, stale=x["stale"], staleMatch="span")
                turns.append(dict(text=x["prompt"] + "\n请根据先前的历史对话记录，用一句简短的话直接回答。", check=check))
        cases.append(dict(id="timl-zh-"+re.sub("[^a-z0-9]+", "-", world.lower()), category="TimlMemBench 中文", turns=turns))
    cases.sort(key=lambda c: (-sum(1 + int("currentState" in t["check"]) for t in c["turns"] if isinstance(t, dict)), c["id"]))
    with (folder / "replay.jsonl").open("w", encoding="utf-8", newline="\n") as out:
        for c in cases:
            out.write(json.dumps(c, ensure_ascii=False, separators=(",", ":")) + "\n")
    return len(cases)
