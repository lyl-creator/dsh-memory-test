"""Offline adapter fixtures. Run with py -3 evaluation/test_dialogues.py."""
import hashlib
import io
import json
import unittest
from unittest.mock import patch

import dialogues as d


class DialogueTests(unittest.TestCase):
    @patch("dialogues.download")
    def test_chat_cutoff_and_evidence(self, fetch):
        def encode(rows):
            return b"\n".join(json.dumps(r).encode() for r in rows)

        files = {
            "exam-inputs.jsonl": encode([{"id": "dev", "persona": "M01", "question": "颜色？",
                                         "cutoff_turn": 1, "now": "today"}]),
            "review-only/answer-key.jsonl": encode([{"id": "dev", "reference_answer": "蓝色",
                "content_tags": ["更新"], "evidence_turns": [1], "rubric": {"required": ["蓝"]}}]),
            "histories/M01.jsonl": encode([{"轮次": n, "逻辑时间": str(n), "用户消息": text, "助手回复": "好"}
                                           for n, text in enumerate(["蓝色", "未来信息"], 1)]),
        }
        manifest = {"files": {path: hashlib.sha256(value).hexdigest() for path, value in files.items()}}
        files["manifest.json"] = json.dumps(manifest).encode()
        fetch.side_effect = lambda path: files[path.removeprefix(d.CHAT)]
        case, = d.chat_cases("112")
        first, last = case["turns"]
        self.assertEqual(first, {"text": "[1] 蓝色", "assistant": "好"})
        self.assertEqual(last["check"]["evidenceTurns"], [1])
        self.assertNotIn("未来信息", str(case))
        files["histories/M01.jsonl"] += b"\n"
        with self.assertRaisesRegex(ValueError, "校验失败"):
            list(d.chat_cases("112"))

    @patch("dialogues.download")
    def test_beam_nested_plans_keep_adjacent_messages(self, fetch):
        question = {"knowledge_update": [{"question": "Now?", "answer": "new",
                     "source_chat_ids": {"old": [0], "new": [3]}}]}
        chat = [{"plan-1": [{"turns": [[{"role": "user", "id": 0, "content": "old"},
            {"role": "assistant", "content": "ok"}, {"role": "user", "id": 2, "content": "wait"}]]}]},
            {"plan-2": [{"turns": [[{"role": "user", "id": 3, "content": "new"},
                                    {"role": "assistant", "content": "noted"}]]}]}]
        fetch.side_effect = [json.dumps(question), json.dumps(chat)]
        case, = d.beam_cases("10m")
        self.assertEqual(case["turns"][1], {"text": "wait\n\nnew", "assistant": "noted"})
        self.assertEqual(case["turns"][-1]["check"]["evidenceTurns"], [1, 2])

    @patch("dialogues.download")
    def test_halu_cutoff_and_ambiguous_time(self, fetch):
        def session():
            return {"dialogue": [{"role": "user", "content": "job", "timestamp": "t"},
                                 {"role": "assistant", "content": "noted"}]}

        candidate = session()
        candidate["questions"] = [{"question": "What job?", "question_type": "Dynamic Update",
                                   "answer": "writer", "evidence": [{"memory_type": "[t][Persona Memory]"}]}]
        user = {"uuid": "u", "sessions": [candidate, session()]}
        fetch.return_value = [user]
        case, = d.halu_cases("160k")
        self.assertEqual(len(case["turns"]), 2)
        self.assertEqual(case["turns"][-1]["check"]["evidenceTurns"], [1])
        user["sessions"].insert(0, session())
        case, = d.halu_cases("1m")
        self.assertTrue(case["turns"][-1]["check"]["evidenceUnlocated"])

    @patch("dialogues.download")
    def test_persona_slice_does_not_reveal_following_reply(self, fetch):
        questions = b"""shared_context_id,question_id,context_length_in_tokens,end_index_in_shared_context,question_type,user_question_or_message,correct_answer,all_options
ctx,q1,52000,4,preference,choose,(b),"['(a) A', '(b) B', '(c) C', '(d) D']"
"""
        messages = [{"role": role, "content": text} for role, text in [
            ("system", "persona"), ("user", "hi"), ("assistant", "hello"),
            ("user", "tail"), ("assistant", "future")]]
        fetch.side_effect = [questions, [{"ctx": messages}]]
        case, = d.persona_cases("128k")
        history, last = case["turns"]
        self.assertIn("persona", history["text"])
        self.assertIn("tail", last["text"])
        self.assertNotIn("future", str(case))
        self.assertEqual(last["check"]["scoring"], "choice")
        self.assertEqual(last["check"]["expected"], ["(b)"])

    @patch("dialogues.urllib.request.urlopen")
    def test_context_selection_skips_unmatched_prefix(self, urlopen):
        urlopen.return_value = io.BytesIO(b'{"other":[]}\n' * 50 + b'{"ctx":[]}\nnot needed')
        self.assertEqual(d.download("fixture", 1, {"ctx"}), [{"ctx": []}])


if __name__ == "__main__":
    unittest.main()
