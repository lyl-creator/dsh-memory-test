"""Replay evaluation turns over an already-running local Harness Web host."""

import http.client
import http.cookiejar
import json
import os
import socket
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid


class HarnessError(Exception):
    pass


class SameOriginRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if urllib.parse.urlsplit(req.full_url)[:2] != urllib.parse.urlsplit(newurl)[:2]:
            raise HarnessError("Harness 登录跳转离开了当前本机服务")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


class Harness:
    def __init__(self, launch_url):
        url = urllib.parse.urlsplit(launch_url)
        if (url.scheme not in ("http", "https") or url.hostname not in ("localhost", "127.0.0.1", "::1")
                or url.username or url.password or url.path not in ("", "/")
                or not urllib.parse.parse_qs(url.query).get("token")):
            raise HarnessError("请填写 dsh web 终端打印的本机启动链接，链接中带有 token")
        self.local = threading.local()
        self.transport = http.client.HTTPSConnection if url.scheme == "https" else http.client.HTTPConnection
        self.authority = url.netloc
        self.created = {}
        self.memory_events = False
        self.observed = set()
        self.inflight = None
        self.cancelled = threading.Event()
        self.origin = url.scheme + "://" + url.netloc
        cookies = http.cookiejar.CookieJar()
        self.http = urllib.request.build_opener(urllib.request.ProxyHandler({}),
                                                urllib.request.HTTPCookieProcessor(cookies),
                                                SameOriginRedirect())
        try:
            with self.http.open(launch_url, timeout=10):
                pass
        except urllib.error.URLError as error:
            raise HarnessError("无法连接或授权 Harness Web，请检查服务和最新启动链接") from error
        socket_request = urllib.request.Request(self.origin + "/api/remote.mux")
        cookies.add_cookie_header(socket_request)
        self.cookie = socket_request.get_header("Cookie")
        if not self.cookie:
            raise HarnessError("Harness Web 未接受该启动链接")

    def request_json(self, path, body=None, timeout=10, *, readonly=False):
        # One socket per thread: cancellation must never wait for the turn's connection.
        headers = {"Content-Type": "application/json", "Origin": self.origin, "Cookie": self.cookie}
        payload = None if body is None else json.dumps(body, ensure_ascii=False).encode("utf-8")
        for attempt in range(2):
            conn = getattr(self.local, "connection", None)
            if conn is not None and time.monotonic() - self.local.last_used > 30:
                conn.close()
                conn = None
            if conn is None:
                conn = self.transport(self.authority, timeout=timeout)
                conn.connect()
                if conn.sock is not None:
                    conn.sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                self.local.connection = conn
            conn.timeout = timeout
            if conn.sock is not None:
                conn.sock.settimeout(timeout)
            try:
                conn.request("GET" if body is None else "POST", path, payload, headers)
                with conn.getresponse() as response:
                    raw = response.read()
                    self.local.last_used = time.monotonic()
                    if response.status != 200:
                        raise urllib.error.HTTPError(path, response.status, response.reason, None, None)
                    return json.loads(raw)
            except (OSError, http.client.HTTPException) as error:
                conn.close()
                self.local.connection = None
                # Retrying a prompt, create, or /compact could duplicate a committed action.
                if attempt or not readonly or not isinstance(error, (ConnectionError, http.client.RemoteDisconnected)):
                    raise

    def monitor(self, marker):
        # Runs in a daemon thread so a long session/wait cannot block cancellation.
        while not os.path.isfile(marker):
            time.sleep(0.1)
        self.cancelled.set()
        session = self.inflight
        if session in self.created:
            try:
                self.session("cancel", {"sessionId": session}, timeout=3)
            except HarnessError:
                pass
        # Some providers do not release the outstanding wait on cancel.
        # Only this run's private Python worker exits, never the shared Harness.
        time.sleep(4)
        if self.inflight:
            os._exit(130)

    def archive_created(self):
        archived = 0
        for session, cursor in self.created.items():
            if self.cancelled.is_set():
                break
            if cursor is None:
                continue
            try:
                state = self.session("state", {"sessionId": session})
                if (state["running"] or state.get("queue") or state.get("pendingInput")
                        or state["cursor"] != cursor):
                    continue
                value = self.call("workspace/archiveSession", {"request": {"sessionId": session}})
                if session in value["archivedSessionIds"]:
                    archived += 1
            except (HarnessError, KeyError, TypeError):
                continue
        return {"archived": archived, "total": len(self.created)}

    def call(self, endpoint, arguments, timeout=10):
        rpc_id = str(uuid.uuid4())
        payload = {"type": "client-request", "rpcId": rpc_id, "method": endpoint, "payload": {"args": arguments}}
        try:
            data = self.request_json("/api/" + endpoint, payload, timeout,
                                     readonly=endpoint in ("session/state", "session/events", "session/wait"))
        except urllib.error.HTTPError as error:
            raise HarnessError(f"Harness Web {endpoint} 请求失败（HTTP {error.code}）") from error
        except (OSError, http.client.HTTPException, ValueError) as error:
            raise HarnessError(f"Harness Web {endpoint} 连接失败或返回了无法识别的结果") from error
        if data.get("rpcId") != rpc_id or data.get("type") != "server-response":
            raise HarnessError("Harness Web 返回了无法识别的响应")
        result = data["result"]
        if not result["ok"]:
            raise HarnessError(f"Harness Web {endpoint} 失败（{result['error']['code']}）")
        return result.get("value")

    def session(self, method, request, timeout=10):
        return self.call("session/" + method, {"request": request}, timeout)

    def events(self, session, after, through):
        request = {"address": {"kind": "session", "sessionId": session}, "throughSeq": through, "maxMessages": 32}
        events = {}
        while True:
            result = self.session("events", request)
            page = [row["event"] for row in result["records"] if row["type"] == "event"]
            for event in page:
                if after < event["seq"] <= through:
                    events[event["seq"]] = event
            first = min((event["seq"] for event in page), default=0)
            if first <= after + 1 or not result["hasMore"]:
                break
            if first >= request.get("beforeSeq", through + 1):
                raise HarnessError("会话历史分页未向前移动")
            request["beforeSeq"] = first
        return [events[key] for key in sorted(events)]

    def create(self, cwd, title, selection=None, observe=False):
        session = self.session("create", {"cwd": cwd})["sessionId"]
        self.created[session] = None
        if observe and self.memory_events:
            self.observed.add(session)
        if selection:
            selected = self.replay({"sessionId": session, "selection": selection})["selected"]
            if any(selected.get(key) != selection[key] for key in ("provider", "model")):
                raise HarnessError("Harness 未使用指定裁判模型")
        self.session("rename", {"sessionId": session, "title": title})
        return {"session": session}

    def replay(self, payload=None, timeout=10):
        try:
            data = self.request_json("/api/dsh-eval-replay", payload, timeout,
                                     readonly=payload is None or bool(payload.get("measure")))
            if not isinstance(data, dict) or (payload is None and data.get("version") != 1):
                raise ValueError("unsupported replay bridge")
            if payload is None:
                self.memory_events = data.get("memoryEvents") is True
            return data
        except (OSError, http.client.HTTPException, ValueError) as error:
            if payload is None:
                raise HarnessError("当前运行需要新版回放桥，请用评测工具重新启动 DSH。") from error
            if payload.get("measure"):
                raise HarnessError("无法读取当前上下文用量，请检查回放桥及评测工作区。") from error
            raise HarnessError("Harness 未接受本轮原始回复，请检查回放桥和评测工作区") from error

    def turn(self, session, prompt, compact, timeout_ms, assistant=None, threshold=None):
        if session not in self.created:
            raise HarnessError("只能操作本次评测创建的会话")
        request_id = str(uuid.uuid4())
        if assistant is None:
            return self.submit_turn(session, prompt, compact, timeout_ms, request_id, threshold)
        queued = self.replay({"sessionId": session, "requestId": request_id, "user": prompt,
                              "assistant": assistant, "notify": True, "observe": session in self.observed,
                              "measure": threshold is not None})
        if queued.get("busy") is True:
            raise HarnessError("评测会话有其他正在处理的输入")
        notify = queued.get("notify") is True
        completed = False
        try:
            result = self.submit_turn(session, prompt, compact, timeout_ms, request_id, threshold, notify,
                                      prefetched=queued, assistant=assistant)
            if result["answer"] != assistant:
                raise HarnessError("Harness 日志中的助手消息与原始回复不同")
            completed = result.get("notification", False)
            return result
        finally:
            if not completed:
                try:
                    self.replay({"sessionId": session, "requestId": request_id, "cancel": True})
                except HarnessError:
                    pass

    def notified(self, session, request_id, after, remaining):
        # A lost notification may only cause a history read, never another prompt.
        try:
            notice = self.replay({"sessionId": session, "requestId": request_id,
                                  "waitMs": min(2000, remaining)}, timeout=min(3, remaining / 1000))
            if notice.get("requestId") != request_id:
                return None
            events = [e for e in notice["events"] if e["seq"] > after]
            if not events or notice["cursor"] != after + len(events):
                return None
            if any(e["seq"] != after + i for i, e in enumerate(events, 1)):
                return None
            users = [e["data"]["source"].get("rpcId") for e in events
                     if e["type"] == "user/message" and e["data"].get("source", {}).get("kind") == "user"]
            if users == [request_id] and any(e["type"] == "turn/end" for e in events):
                return events, notice.get("observation")
        except (HarnessError, KeyError, TypeError, AttributeError):
            pass
        return None

    def submit_turn(self, session, prompt, compact, timeout_ms, request_id, threshold, notify=False, prefetched=None, assistant=None):
        if (isinstance(prefetched, dict) and prefetched.get("idle") is True
                and type(prefetched.get("cursor")) is int):
            after = prefetched["cursor"]
        else:
            state = self.session("state", {"sessionId": session})
            if state["running"] or state.get("queue") or state.get("pendingInput"):
                raise HarnessError("评测会话有其他正在处理的输入")
            after = state["cursor"]
        check = None
        if threshold is not None:
            if isinstance(prefetched, dict) and type(prefetched.get("tokens")) is int:
                tokens = prefetched["tokens"]
            else:
                measurement = self.replay({"sessionId": session, "requestId": request_id, "measure": True})
                tokens = measurement.get("tokens")
            if type(tokens) is not int or tokens < 0:
                raise HarnessError("没有可用的上下文估算值，已停止本段回放。")
            check = {"type": "pressure-check", "session": session, "tokens": tokens, "threshold": threshold}
            compact = tokens >= threshold
        compact_events = []
        if compact:
            if assistant is not None:
                try:
                    self.replay({"sessionId": session, "requestId": request_id, "cancel": True})
                except HarnessError:
                    pass
            result = self.call("commands/execute", {"agentId": session, "line": "/compact", "submittedAttachments": []},
                               timeout=max(timeout_ms / 1000 + 5, 600))
            if check and isinstance(result, dict) and result.get("kind") == "error":
                raise HarnessError("达到阈值后 Harness 压缩失败，请查看会话记录。")
            if self.cancelled.is_set():
                raise HarnessError("评测已终止")
            if assistant is not None:
                # Re-arm after /compact so a long compaction cannot expire pending/watch before prompt submission.
                rearmed = self.replay({"sessionId": session, "requestId": request_id, "user": prompt,
                                       "assistant": assistant, "notify": True, "observe": session in self.observed})
                if rearmed.get("busy") is True:
                    raise HarnessError("评测会话有其他正在处理的输入")
                notify = rearmed.get("notify") is True
                if rearmed.get("idle") is True and type(rearmed.get("cursor")) is int:
                    after_compact = rearmed["cursor"]
                else:
                    after_compact = self.session("state", {"sessionId": session})["cursor"]
                if after_compact > after:
                    compact_events = self.events(session, after, after_compact)
                after = after_compact
        if self.cancelled.is_set():
            raise HarnessError("评测已终止")
        observe = session in self.observed
        if observe and not notify:
            try:
                observe = self.replay({"sessionId": session, "requestId": request_id, "observe": True},
                                      timeout=2).get("observing") is True
            except HarnessError:
                observe = False
        submitted = time.time_ns() / 1_000_000
        self.session("prompt", {"sessionId": session, "requestId": request_id, "mode": "queue",
                                "content": [{"type": "text", "text": prompt}]})
        stop = time.monotonic() + timeout_ms / 1000
        notice = self.notified(session, request_id, after, timeout_ms) if notify else None
        notified = notice is not None
        observation = None
        if notified:
            events, observation = notice
            cursor = events[-1]["seq"]
        while not notified:
            if self.cancelled.is_set():
                self.session("cancel", {"sessionId": session}, timeout=3)
                raise HarnessError("评测已终止")
            remaining = int((stop - time.monotonic()) * 1000)
            if remaining <= 0:
                raise HarnessError("等待 Harness 回答超时")
            waited = self.session("wait", {"sessionId": session, "timeoutMs": min(remaining, 15000),
                                          "afterSeq": after, "maxMessages": 1}, timeout=min(remaining / 1000 + 5, 20))
            if waited["reason"] == "timeout":
                continue
            if waited["reason"] == "input-required":
                if set(waited["state"].get("pendingInput", [])) == {"question"}:
                    # The Web event connection handles ordinary clarification questions.
                    time.sleep(0.2)
                    continue
                raise HarnessError("Harness 等待人工确认，请在客户端查看此评测会话")
            cursor = waited["state"]["cursor"]
            events = self.events(session, after, cursor)
            if any(event["type"] == "turn/end" for event in events):
                break
            time.sleep(0.1)
        if not any(event["type"] == "user/message" and event["data"].get("source", {}).get("rpcId") == request_id
                   for event in events):
            raise HarnessError("会话日志缺少本次输入，无法核对轮次")
        if compact_events:
            events = compact_events + events
        self.created[session] = cursor
        result = project_turn(events, session, submitted)
        # Recorded histories normally include the measurements in the completion
        # notice. Live answers and notification fallback read only this request.
        if observe and not notified:
            try:
                reply = self.replay({"sessionId": session, "requestId": request_id, "readObservation": True},
                                    timeout=2)
                if reply.get("requestId") == request_id:
                    observation = reply.get("observation")
            except HarnessError:
                pass
        if observe and isinstance(observation, dict) and isinstance(observation.get("records"), list):
            result["records"].extend(row for row in observation["records"]
                                     if isinstance(row, dict) and row.get("type") in ("memory-write", "recall"))
            injection = observation.get("injection")
            if isinstance(injection, dict) and isinstance(injection.get("bytes"), int):
                for row in result["records"]:
                    if row.get("type") == "call" and row.get("purpose") == "conversation":
                        row["injection"] = injection
                        break
        if notify:
            result["notification"] = notified
        if check:
            result["records"].insert(0, check)
        return result


def text_blocks(content):
    return "\n".join(block["text"] for block in content if block.get("type") == "text")


def first_text(stream):
    for item in stream:
        if item["type"] == "text-chunks" and any(text.strip() for text in item["texts"]):
            times = [item["time0"]]
            for delta in item["dt"]:
                times.append(times[-1] + delta)
            return next(stamp for stamp, text in zip(times, item["texts"]) if text.strip())
        chunk = item.get("chunk", {})
        if chunk.get("type") == "text-delta" and chunk.get("text", "").strip():
            return item["time"]
    return None


def project_turn(events, session, submitted):
    rows, starts = [], {}
    answer = error = None
    for event in events:
        kind, seq, at, data = (event[key] for key in ("type", "seq", "time", "data"))
        envelope = {"type": kind, "at": at, "session": session}
        if kind in ("turn/start", "turn/end"):
            rows.append(envelope)
            if kind == "turn/end" and data["reason"]["kind"] != "completed":
                error = "Harness 结束状态为 " + data["reason"]["kind"]
        elif kind == "user/message" and data.get("source", {}).get("kind") == "user":
            rows.append({**envelope, "type": "user", "seq": seq})
        elif kind in ("assistant/message", "assistant/attempt"):
            stream = data.get("stream", [])
            message = data.get("message", {})
            text = text_blocks(message.get("content", []))
            if text.strip():
                answer = text
            usage = data.get("usage") or next((entry["chunk"]["usage"] for entry in reversed(stream)
                                               if entry.get("chunk", {}).get("type") == "usage"), None)
            source = message.get("source", {})
            rows.append({**envelope, "type": "call", "id": seq, "purpose": "conversation", "usage": usage,
                         "startedAt": stream[0].get("time", stream[0].get("time0")) if stream else at,
                         "provider": source.get("provider"), "model": source.get("model"),
                         "firstTextAt": first_text(stream)})
        elif kind == "request/context" and isinstance(data.get("contextWindow"), int) and data["contextWindow"] > 0:
            rows.append({**envelope, "contextWindow": data["contextWindow"]})
        elif kind == "compaction/start":
            starts[data["compactionId"]] = at
        elif kind == "compaction/summary":
            rows.append({**envelope, "type": "compaction", "shadowed": data.get("shadowedSeqs", [])})
            if data.get("llmStreamCall"):
                rows.append({**envelope, "type": "call", "id": seq, "purpose": "compaction",
                             "usage": data.get("usage"), "provider": data.get("provider"), "model": data.get("model")})
        elif kind == "compaction/end":
            started = starts.pop(data["compactionId"], None)
            rows.append({**envelope, "type": "compaction-error" if data.get("error") else "compaction-duration",
                         "elapsedMs": at - started if started is not None else None})
        elif kind == "session/title-llm-request":
            rows.append({**envelope, "type": "auxiliary-unmetered", "purpose": "session-title"})
    return {"session": session, "records": rows, "submittedAt": submitted,
            "wallMs": time.time_ns() / 1_000_000 - submitted, "answer": answer, "error": error}


def main():
    host = None
    # The desktop engine writes UTF-8 JSONL. Windows text pipes otherwise use the system
    # code page (e.g. GBK), silently corrupting prompts and workspace paths.
    for line in sys.stdin.buffer:
        try:
            command = json.loads(line.decode("utf-8"))
            kind = command.pop("kind")
            if kind == "connect":
                host = Harness(command["url"])
                marker = os.environ.get("DSH_EVAL_CANCEL_FILE")
                if marker:
                    threading.Thread(target=host.monitor, args=(marker,), daemon=True).start()
                result = {"origin": host.origin, "cookie": host.cookie}
            elif host.cancelled.is_set():
                raise HarnessError("评测已终止")
            elif kind == "archive":
                result = host.archive_created()
            elif kind == "replay":
                result = host.replay()
            elif kind == "create":
                result = host.create(**command)
            elif kind == "turn":
                host.inflight = command["session"]
                try:
                    result = host.turn(**command)
                finally:
                    host.inflight = None
            else:
                raise HarnessError("未知的评测操作")
            response = {"ok": True, "value": result}
        except HarnessError as error:
            response = {"ok": False, "error": str(error)}
        except (KeyError, TypeError, ValueError, AttributeError):
            response = {"ok": False, "error": "Harness Web 的会话协议与评测器不兼容"}
        sys.stdout.buffer.write((json.dumps(response, ensure_ascii=False) + "\n").encode("utf-8"))
        sys.stdout.buffer.flush()


if __name__ == "__main__":
    main()
