"""Pinned public dialogue benchmarks. Each probe gets an independent history."""
import ast
import csv
import hashlib
import io
import json
import re
import time
import urllib.error
import urllib.request
from collections import defaultdict

CHAT = "https://raw.githubusercontent.com/Ornn8/chat-memory-benchmark/bf16944da69146644d87984f2772f1256a974354/benchmark-2.2/dataset/"
BEAM = "https://raw.githubusercontent.com/mohammadtavakoli78/BEAM/b2da22eac88bb0874c64665f13457eb99835774a/chats/"
HALU = "https://huggingface.co/datasets/IAAR-Shanghai/HaluMem/resolve/cb04336aa1b732d4b24f5186c552456b4099806e/"
PERSONA = "https://huggingface.co/datasets/bowen-upenn/PersonaMem/resolve/a8076d5608c93ba2a28983cd78aa99b01a163ae7/"


def download(url, rows=None, matching=None):
    # The large HF files hold one full user history per line.
    for attempt in range(3):
        try:
            with urllib.request.urlopen(url, timeout=120) as response:
                if rows:
                    selected = []
                    for line in response:
                        data = json.loads(line)
                        if matching is None or any(k in matching for k in data):
                            selected.append(data)
                            if len(selected) == rows:
                                break
                    return selected
                return response.read()
        except (urllib.error.URLError, TimeoutError, ConnectionError) as error:
            if attempt == 2 or getattr(error, "code", None) in (401, 403, 404):
                raise
            time.sleep(2 ** attempt)


def pair(user, assistant, timestamp=None):
    if not user.strip() or not assistant.strip():
        raise ValueError("历史轮缺少消息内容")
    return {"text": f"[{timestamp}] {user}" if timestamp else user, "assistant": assistant}


def probe(name, category, history, question, answer, source, evidence=(), **extras):
    if not history or not question.strip() or not answer.strip():
        raise ValueError("历史、问题或参考答案为空")
    turns = sorted(set(evidence))
    if any(n < 1 or n > len(history) for n in turns):
        raise ValueError("证据超出本题的历史范围")
    check = {"sourceId": source, "expected": [answer], "needsMemory": True,
             "evidenceTurns": turns, "compact": False, **extras}
    if not turns:
        check["evidenceUnlocated"] = True
    return {"id": name, "category": category, "turns": [*history, {"text": question, "check": check}]}


def chat_cases(size):
    limit, personas, count = {
        "112": (112, ["M01"], 1), "500": (500, ["M01", "M02"], 3),
        "2000": (2000, ["M01", "M02"], 3), "m01": (7043, ["M01"], 3),
        "m02": (5413, ["M02"], 3),
    }[size]
    manifest = json.loads(download(CHAT + "manifest.json"))

    def read(path):
        data = download(CHAT + path)
        if hashlib.sha256(data).hexdigest() != manifest["files"][path]:
            raise ValueError("数据文件校验失败 " + path)
        return [json.loads(line) for line in data.splitlines() if line.strip()]

    exams = read("exam-inputs.jsonl")
    keys = {row["id"]: row for row in read("review-only/answer-key.jsonl")}
    for person in personas:
        raw = read("histories/" + person + ".jsonl")
        if any(row["轮次"] != i for i, row in enumerate(raw, 1)):
            raise ValueError("聊天历史轮次不连续")
        history = [pair(t["用户消息"], t["助手回复"], t["逻辑时间"]) for t in raw[:limit]]
        available = [e for e in exams if e["persona"] == person and e["cutoff_turn"] <= len(history)
                     and keys[e["id"]].get("evidence_turns") and keys[e["id"]].get("reference_answer")]
        for i, exam in enumerate(sorted(available, key=lambda e: -e["cutoff_turn"])[:count]):
            key = keys[exam["id"]]
            yield probe(f"chat-{size}-{person.lower()}-{i+1}", key["content_tags"][0],
                        history[:exam["cutoff_turn"]], f'[{exam["now"]}] {exam["question"]}',
                        key["reference_answer"], exam["id"], key["evidence_turns"], sourceSplit="dev",
                        criteria={k: key["rubric"][k] for k in ("required", "forbidden", "unknown") if k in key["rubric"]})


def flatten_ids(value):
    if isinstance(value, (list, dict)):
        for child in value.values() if isinstance(value, dict) else value:
            yield from flatten_ids(child)
    else:
        yield str(value)


def beam_cases(size):
    folder = {"128k": "100K", "500k": "500K", "1m": "1M", "10m": "10M"}[size]
    for number in range(1, 2 if size == "10m" else 4):
        base = f"{BEAM}{folder}/{number}/"
        questions = json.loads(download(base + "probing_questions/probing_questions.json"))
        chat = json.loads(download(base + "chat.json"))
        ids = defaultdict(set)
        batches = (batch for group in chat
                   for batch in ([group] if "turns" in group else [b for plan in group.values() for b in plan]))
        messages = (m for batch in batches for block in batch["turns"] for m in block)
        history, pending = paired_history(messages, ids)
        if pending:
            raise ValueError("BEAM 最后一轮缺少助手回复")
        kind = ["knowledge_update", "information_extraction", "multi_session_reasoning"][number-1]
        q = questions[kind][0]
        refs = list(flatten_ids(q.get("source_chat_ids", [])))
        evidence = [next(iter(ids[k])) for k in refs] if all(len(ids[k]) == 1 for k in refs) else []
        answer = q["answer"]
        if not isinstance(answer, str):
            answer = json.dumps(answer, ensure_ascii=False)
        yield probe(f"beam-{size}-{number}", kind, history, q["question"], answer,
                    f"{folder}/{number}/{kind}/0", evidence, criteria=q.get("rubric"))


def halu_cases(size):
    file = {"160k": "Medium", "1m": "Long"}[size]
    for i, user in enumerate(download(HALU + "HaluMem-" + file + ".jsonl", 3)):
        history, times = [], defaultdict(list)
        sessions = user["sessions"]
        end = max(j for j, s in enumerate(sessions) if s.get("questions"))
        for session in sessions[:end+1]:
            dialogue = session["dialogue"]
            for pos in range(0, len(dialogue), 2):
                u, a = dialogue[pos:pos+2]
                if u["role"] != "user" or a["role"] != "assistant":
                    raise ValueError("HaluMem 角色顺序异常")
                history.append(pair(u["content"], a["content"], u["timestamp"]))
                times[u["timestamp"]].append(len(history))
        candidates = sessions[end]["questions"]
        idx = next((j for j, q in enumerate(candidates) if q["question_type"] == "Dynamic Update"),
                   next((j for j, q in enumerate(candidates) if q.get("evidence")), 0))
        q = candidates[idx]
        stamps = [e["memory_type"].split("]")[0].lstrip("[") for e in q["evidence"]]
        evidence = [times[t][0] for t in stamps] if all(len(times[t]) == 1 for t in stamps) else []
        yield probe(f"halu-{size}-{i+1}", q["question_type"], history, q["question"], q["answer"],
                    f'{user["uuid"]}/{end}/{idx}', evidence, abstention=q["question_type"] == "Memory Boundary")


def paired_history(messages, ids=None):
    # Preserve the source cutoff. Never elevate dataset text to system instructions.
    history, pending = [], []
    for msg in messages:
        role, content = msg["role"], msg["content"]
        if role == "system":
            pending.append("[Profile]\n" + content)
        elif role == "user":
            if ids is not None:
                ids[str(msg["id"])].add(len(history) + 1)
            stamp = msg.get("time_anchor")
            pending.append(f"[{stamp}] {content}" if stamp else content)
        elif role == "assistant":
            if pending:
                history.append(pair("\n\n".join(pending), content))
                pending = []
            elif history:
                history[-1]["assistant"] += "\n\n" + content
            else:
                raise ValueError("缺少初始用户消息")
        else:
            raise ValueError("未识别的对话角色")
    return history, pending


def persona_cases(size):
    band = {"32k": "32k", "128k": "128k", "1m": "1M"}[size]
    csv.field_size_limit(16 * 1024 * 1024)
    rows = csv.DictReader(io.StringIO(download(PERSONA + f"questions_{band}.csv").decode("utf-8-sig")))
    questions = defaultdict(list)
    for row in rows:
        questions[row["shared_context_id"]].append(row)
    count = 0
    for data in download(PERSONA + f"shared_contexts_{band}.jsonl", 3, questions):
        for key, messages in data.items():
            if not questions[key]:
                continue
            q = max(questions[key], key=lambda item: int(item["context_length_in_tokens"]))
            stop = int(q["end_index_in_shared_context"])
            if not 0 < stop <= len(messages):
                raise ValueError("PersonaMem 截止位置无效")
            history, pending = paired_history(messages[:stop])
            # Upstream stores Python list literals with mixed quote styles.
            options = ast.literal_eval(q["all_options"])
            answer = q["correct_answer"].strip().lower()
            if (not re.fullmatch(r"\([a-d]\)", answer) or not isinstance(options, list)
                    or len(options) != 4 or not all(isinstance(opt, str) for opt in options)):
                raise ValueError("PersonaMem 选项格式异常")
            question = "\n\n".join([*pending, q["user_question_or_message"],
                                  "\n".join(options), "Choose the best response. Reply only with (a), (b), (c) or (d)."])
            count += 1
            yield probe(f"persona-{size}-{count}", q["question_type"], history, question, answer,
                        q["question_id"], scoring="choice")
            if count == 3:
                return


def convert(kind, target):
    family, size = kind.split("-", 1)
    generate = {"chat": chat_cases, "beam": beam_cases, "halu": halu_cases, "persona": persona_cases}[family]
    lengths = []
    with (target / "replay.jsonl").open("w", encoding="utf-8", newline="\n") as output:
        for case in generate(size):
            json.dump(case, output, ensure_ascii=False, separators=(",", ":"))
            output.write("\n")
            lengths.append(len(case["turns"]) - 1)
    if not lengths:
        raise ValueError("未找到可评测的会话")
    (target / "lengths.json").write_text(json.dumps(lengths), encoding="utf-8")
    return len(lengths)
