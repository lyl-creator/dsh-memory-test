"""Download public inputs and convert them to the evaluator's replay format."""
import csv
import io
import json
import re
import shutil
import sys
import urllib.request
from pathlib import Path

MRCR = "https://storage.googleapis.com/mrcr_v2/"
LONGDS = "https://huggingface.co/datasets/zjunlp/LongDS/resolve/6b448459c333ecc050a2e89fcc65c0e044d763ac/"
NETFLIX = "business/netflix_movies_and_tv_shows/task2"
BANDS = tuple(zip((4096, 8192, 16384, 32768, 65536, 131072, 262144, 524288),
                  (8192, 16384, 32768, 65536, 131072, 262144, 524288, 1048576)))


def get(url):
    return urllib.request.urlopen(url, timeout=60)


def replay_case(row, index):
    raw = row["queries"]
    dialogue = re.split(r"(?m)^======== END EXAMPLE \d+ ========$", raw)[-1]
    parts = re.split(r"(?m)^((?:User|Assistant)):[ \t]?", dialogue)
    messages = [(role, content.strip('\r\n')) for role, content in zip(parts[1::2], parts[2::2])]
    if len(messages) < 4 or len(messages) % 2 or messages[-1] != ("Assistant", ""):
        raise ValueError(f"MRCR case {index} has an unexpected end or no history")
    if any(role != ("User" if pos % 2 == 0 else "Assistant")
           for pos, (role, _) in enumerate(messages)):
        raise ValueError(f"MRCR case {index} does not alternate user and assistant")
    history = [{"text": messages[pos][1], "assistant": messages[pos + 1][1]}
               for pos in range(0, len(messages) - 2, 2)]
    if any(not turn["text"] or not turn["assistant"] for turn in history):
        raise ValueError(f"MRCR case {index} has an empty history message")
    answer = row["answer"].strip()
    target = answer[12:].strip()
    if not re.fullmatch(r"[A-Za-z0-9]{12}", answer[:12]) or not target:
        raise ValueError(f"MRCR case {index} has an invalid reference answer")
    evidence = [num for num, turn in enumerate(history, 1) if turn["assistant"].strip() == target]
    if not evidence:
        raise ValueError(f"MRCR case {index} has no matching source message")
    return {"id": f"mrcr-{index}", "category": "相似指令消歧", "turns": history + [
        {"text": messages[-2][1], "check": {"expected": [answer], "scoring": "verbatim",
         "needsMemory": True, "evidenceTurns": evidence, "compact": False}}]}


def download_mrcr(low, high, target, count):
    url = MRCR + f"mrcr_v2p1_8needle_in_%28{low}%2C{high}%29_dynamic_fewshot_text_style_fast.csv"
    csv.field_size_limit(64 * 1024 * 1024)
    with get(url) as source, (target / "replay.jsonl").open("w", encoding="utf-8", newline="\n") as output:
        rows = csv.DictReader(io.TextIOWrapper(source, encoding="utf-8-sig", newline=""))
        converted = 0
        for index, row in enumerate(rows, 1):
            json.dump(replay_case(row, index), output, ensure_ascii=False)
            output.write("\n")
            converted += 1
            if converted == count:
                break
        if not converted:
            raise ValueError("MRCR contained no replay cases")
    return converted


def download_longds(target):
    base = LONGDS + "task/longds_v1.1/" + NETFLIX + "/"
    with get(base + "task.json") as source:
        tasks = json.load(source)
    with get(base + "metadata.json") as source:
        metadata = json.load(source)
    labels = {entry["turn"]: entry for entry in metadata}
    turns = []
    for task in tasks:
        number = task["turn_id"]
        if number != len(turns) + 1:
            raise ValueError("Unexpected LongDS turn order")
        evidence = sorted(set(labels[number]["depends_tasks"]))
        text = "\n\n".join(filter(None, [task["context"], task["question"]]))
        if not turns:
            text = "Input file in this workspace: netflix_titles.csv\n\n" + text
        turns.append({"text": text, "check": {"expected": [json.dumps(task["answer"], ensure_ascii=False)],
                     "needsMemory": bool(evidence), "evidenceTurns": evidence, "compact": False}})
    result = {"id": "longds-netflix-task2", "category": "多轮数据分析", "assets": ["netflix_titles.csv"], "turns": turns}
    (target / "replay.jsonl").write_text(json.dumps(result, ensure_ascii=False) + "\n", encoding="utf-8")
    with get(LONGDS + "data/longds/" + NETFLIX + "/data/netflix_titles.csv") as source:
        with (target / "netflix_titles.csv").open("wb") as output:
            shutil.copyfileobj(source, output)
    return 1


def main(kind, target, count):
    target = Path(target)
    if kind.startswith(("chat-", "beam-", "halu-", "persona-")):
        from dialogues import convert
        return convert(kind, target)
    if kind == "longds-netflix":
        return download_longds(target)
    low, high = map(int, kind.removeprefix("mrcr-").split("-"))
    if (low, high) not in BANDS:
        raise ValueError("Unknown MRCR band")
    return download_mrcr(low, high, target, int(count))


if __name__ == "__main__":
    print(main(*sys.argv[1:]))
