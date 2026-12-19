import asyncio
import base64
import json
import unittest
from collections import deque

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from vision.server import create_app
from vision.tests.helpers import EMPTY_ANALYSIS, FIXTURES, analysis_json, analysis_raw, make_settings

VIDEO_BYTES = b"\x00\x00\x00\x18ftypmp42" + b"\x00" * 128
VIDEO = "data:video/mp4;base64," + base64.b64encode(VIDEO_BYTES).decode("ascii")


class FakeUpstream:
    def __init__(self):
        self.chat_requests = []
        self.chat_responses = deque()
        self.default_chat = EMPTY_ANALYSIS

    async def chat(self, request):
        body = await request.json()
        self.chat_requests.append(
            {
                "authorization": request.headers.get("Authorization", ""),
                "content_type": request.headers.get("Content-Type", ""),
                "body": body,
            }
        )
        content = self.chat_responses.popleft() if self.chat_responses else self.default_chat
        return web.json_response(
            {
                "id": "chatcmpl-test",
                "choices": [
                    {
                        "index": 0,
                        "message": {"role": "assistant", "content": content},
                        "finish_reason": "stop",
                    }
                ],
                "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15},
            }
        )


IMAGE = "data:image/jpeg;base64," + base64.b64encode((FIXTURES / "pcb_burn.jpg").read_bytes()).decode(
    "ascii"
)
FRAME = {"image": IMAGE, "capturedAt": 1790000000000, "width": 1024, "height": 768}


class ServerTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.upstream = FakeUpstream()
        upstream_app = web.Application()
        upstream_app.router.add_post("/v1/chat/completions", self.upstream.chat)
        self.up_runner = web.AppRunner(upstream_app)
        await self.up_runner.setup()
        site = web.TCPSite(self.up_runner, "127.0.0.1", 0)
        await site.start()
        port = site._server.sockets[0].getsockname()[1]
        base = f"http://127.0.0.1:{port}"
        self.settings = make_settings(
            api_base=base + "/v1",
            monitor_interval=0.05,
        )
        self.client = TestClient(TestServer(create_app(self.settings)))
        await self.client.start_server()

    async def asyncTearDown(self):
        await self.client.close()
        await self.up_runner.cleanup()

    async def new_session(self):
        response = await self.client.post("/api/vision/sessions", json={})
        self.assertEqual(response.status, 201)
        data = await response.json()
        return data["sessionId"]

    async def state(self, sid):
        response = await self.client.get(f"/api/vision/sessions/{sid}/state")
        self.assertEqual(response.status, 200)
        return await response.json()

    async def feed_until(self, sid, predicate, timeout=6.0):
        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout
        last = None
        while loop.time() < deadline:
            response = await self.client.post(f"/api/vision/sessions/{sid}/frame", json=FRAME)
            self.assertEqual(response.status, 200)
            await asyncio.sleep(0.03)
            last = await self.state(sid)
            if predicate(last):
                return last
        self.fail(f"condition not reached, last state: {json.dumps(last, ensure_ascii=False)[:1000]}")

    async def test_config_never_leaks_the_api_key(self):
        response = await self.client.get("/api/vision/config")
        text = await response.text()
        self.assertEqual(response.status, 200)
        self.assertNotIn("test-key", text)
        data = json.loads(text)
        self.assertTrue(data["visionConfigured"])
        self.assertEqual(data["provider"], "ModelBest")
        self.assertEqual(data["monitorModel"], "test-vision-monitor")
        self.assertEqual(data["questionModel"], "test-vision-question")
        self.assertEqual(data["videoModel"], "test-vision-video")
        self.assertEqual(data["liveVideo"]["clipSeconds"], 1.5)

    async def test_live_video_endpoint_uses_video_model(self):
        sid = await self.new_session()
        self.upstream.chat_responses.append(analysis_json(title="视频异常"))
        response = await self.client.post(
            f"/api/vision/sessions/{sid}/live-video",
            json={"video": VIDEO, "durationMs": 1500, "question": "实时画面有异常吗？"},
        )
        self.assertEqual(response.status, 200)
        data = await response.json()
        self.assertEqual(data["entry"]["kind"], "video")
        self.assertEqual(data["entry"]["video"]["durationMs"], 1500)
        self.assertEqual(data["analysis"]["findings"][0]["title"], "视频异常")
        request = self.upstream.chat_requests[-1]["body"]
        self.assertEqual(request["model"], "test-vision-video")
        self.assertEqual(request["chat_template_kwargs"], {"enable_thinking": False})
        content = request["messages"][0]["content"]
        self.assertEqual(content[0]["type"], "text")
        self.assertIn("实时画面有异常吗？", content[0]["text"])
        self.assertEqual(content[1]["type"], "video_url")
        self.assertTrue(content[1]["video_url"]["url"].startswith("data:video/mp4;base64,"))
        state = await self.state(sid)
        self.assertEqual(state["stats"]["videos"], 1)

    async def test_probe_contacts_are_enriched_with_3d_positions(self):
        sid = await self.new_session()
        raw = analysis_raw(title="测量")
        raw.update(
            {
                "measuring": True,
                "probes": [
                    {"color": "red", "component": "C1", "pin": "1", "confidence": 0.8},
                    {"color": "black", "component": "C2", "pin": "2", "confidence": 0.7},
                ],
            }
        )
        self.upstream.chat_responses.append(json.dumps(raw, ensure_ascii=False))
        response = await self.client.post(
            f"/api/vision/sessions/{sid}/ask",
            json={
                "question": "表笔接在哪两个引脚？",
                "image": IMAGE,
                "hardware": {
                    "connected": True,
                    "device": "DM40A",
                    "value": "3.30",
                    "numericValue": 3.3,
                    "unit": "V",
                    "status": "实时读取",
                },
            },
        )
        self.assertEqual(response.status, 200)
        data = await response.json()
        self.assertTrue(data["analysis"]["measuring"])
        self.assertTrue(data["analysis"]["dm40Measuring"])
        probes = data["analysis"]["probes"]
        self.assertEqual(len(probes), 2)
        self.assertEqual(probes[0]["component"], "C1")
        self.assertEqual(probes[0]["position3d"], {"x": 71.186, "y": 83.058, "z": 0.0})
        self.assertIn("position3d", probes[0])
        payload = self.upstream.chat_requests[-1]["body"]
        content = payload["messages"][0]["content"]
        self.assertIn("<board_model>", content[0]["text"])
        self.assertIn("dm40_measuring", content[0]["text"])

    async def test_live_video_rejects_bad_input_and_cross_origin(self):
        sid = await self.new_session()
        bad = "data:video/mp4;base64," + base64.b64encode(b"not an mp4").decode("ascii")
        response = await self.client.post(
            f"/api/vision/sessions/{sid}/live-video", json={"video": bad}
        )
        self.assertEqual(response.status, 400)

        response = await self.client.post(
            f"/api/vision/sessions/{sid}/live-video",
            json={"video": VIDEO},
            headers={"Origin": "http://evil.example"},
        )
        self.assertEqual(response.status, 403)

    async def test_connectivity_self_test(self):
        self.upstream.chat_responses.append('{"ok":true,"message":"pong"}')
        response = await self.client.post("/api/vision/test/connectivity", json={})
        self.assertEqual(response.status, 200)
        data = await response.json()
        self.assertTrue(data["apiReachable"])
        self.assertTrue(data["jsonMode"])
        self.assertEqual(data["model"], "test-vision-question")

    async def test_monitor_pipeline_dedupes_and_resolves(self):
        sid = await self.new_session()
        self.upstream.chat_responses.extend(
            [
                analysis_json(title="元件过热", bbox={"x": 100, "y": 100, "width": 200, "height": 200}),
                analysis_json(
                    title="疑似元件表面过热",
                    bbox={"x": 105, "y": 102, "width": 195, "height": 198},
                ),
                EMPTY_ANALYSIS,
                EMPTY_ANALYSIS,
            ]
        )
        response = await self.client.post(f"/api/vision/sessions/{sid}/monitor", json={"enabled": True})
        self.assertEqual(response.status, 200)
        state = await self.feed_until(sid, lambda value: len(value["history"]) >= 4)
        self.assertEqual(state["stats"]["alerts"], 1)
        self.assertEqual(state["stats"]["analyses"], 4)
        self.assertEqual(state["activeFindings"], [])

        entries = state["history"]
        kinds = {entry["kind"] for entry in entries}
        self.assertEqual(kinds, {"monitor"})
        self.assertEqual(len(entries[0]["analysis"]["findings"]), 1)
        self.assertEqual(len(entries[1]["analysis"]["findings"]), 1)

        # Upstream request shape for the image model.
        request = self.upstream.chat_requests[0]
        self.assertEqual(request["authorization"], "Bearer test-key")
        self.assertIn("application/json", request["content_type"])
        payload = request["body"]
        self.assertEqual(payload["model"], "test-vision-monitor")
        self.assertEqual(payload["response_format"], {"type": "json_object"})
        self.assertEqual(payload["chat_template_kwargs"], {"enable_thinking": False})
        self.assertFalse(payload["stream"])
        self.assertNotIn("max_tokens", payload)
        self.assertNotIn("modalities", payload)
        self.assertNotIn("reasoning_effort", payload)
        content = payload["messages"][0]["content"]
        self.assertEqual(content[0]["type"], "text")
        self.assertIn("JSON", content[0]["text"])
        self.assertEqual(content[1]["type"], "image_url")
        self.assertTrue(content[1]["image_url"]["url"].startswith("data:image/jpeg;base64,"))

        # The answer endpoint must use the question model and the question text.
        response = await self.client.post(
            f"/api/vision/sessions/{sid}/monitor", json={"enabled": False}
        )
        self.assertEqual(response.status, 200)
        self.upstream.chat_responses.append(analysis_json(title="问答发现", severity="low"))
        before = len(state["history"])
        response = await self.client.post(
            f"/api/vision/sessions/{sid}/ask",
            json={"question": "那个元件是不是过热了？", "image": IMAGE, "width": 1024, "height": 768},
        )
        self.assertEqual(response.status, 200)
        data = await response.json()
        self.assertEqual(data["analysis"]["type"], "analysis")
        self.assertEqual(len(data["analysis"]["findings"]), 1)
        self.assertEqual(data["entry"]["kind"], "question")
        question_request = self.upstream.chat_requests[-1]["body"]
        self.assertEqual(question_request["model"], "test-vision-question")
        self.assertIn("那个元件是不是过热了？", question_request["messages"][0]["content"][0]["text"])
        state = await self.state(sid)
        self.assertGreater(len(state["history"]), before)

    async def test_ask_validates_and_reports_model_failures(self):
        sid = await self.new_session()
        invalid_box = json.dumps(
            {
                "type": "analysis",
                "summary": "数组坐标",
                "findings": [
                    {
                        "id": "bad",
                        "title": "测试",
                        "detail": "bbox 被模型写成了数组",
                        "severity": "low",
                        "confidence": 0.5,
                        "bbox": [1, 2, 3, 4],
                    }
                ],
            },
            ensure_ascii=False,
        )
        self.upstream.chat_responses.append(invalid_box)
        response = await self.client.post(
            f"/api/vision/sessions/{sid}/ask",
            json={"question": "看一下", "image": IMAGE},
        )
        self.assertEqual(response.status, 200)
        data = await response.json()
        self.assertIsNone(data["analysis"]["findings"][0]["bbox"])

        self.upstream.chat_responses.extend(["not json", "still not json"])
        before = len((await self.state(sid))["history"])
        requests_before = len(self.upstream.chat_requests)
        response = await self.client.post(
            f"/api/vision/sessions/{sid}/ask",
            json={"question": "再看一下", "image": IMAGE},
        )
        self.assertEqual(response.status, 502)
        data = await response.json()
        self.assertEqual(data["code"], "invalid_analysis")
        state = await self.state(sid)
        self.assertEqual(len(state["history"]), before)
        self.assertEqual(len(self.upstream.chat_requests), requests_before + 2)

        response = await self.client.post(
            f"/api/vision/sessions/{sid}/frame", json={"image": "data:image/jpeg;base64,AAAA"}
        )
        self.assertEqual(response.status, 400)

    async def test_sse_replays_ready_and_analysis_events(self):
        sid = await self.new_session()
        self.upstream.chat_responses.append(analysis_json(title="事件测试"))
        response = await self.client.post(f"/api/vision/sessions/{sid}/monitor", json={"enabled": True})
        self.assertEqual(response.status, 200)
        state = await self.feed_until(sid, lambda value: len(value["history"]) >= 1)
        self.assertTrue(state["history"])
        await self.client.post(f"/api/vision/sessions/{sid}/monitor", json={"enabled": False})

        sse = await self.client.get(f"/api/vision/sessions/{sid}/events")
        self.assertEqual(sse.status, 200)
        self.assertIn("text/event-stream", sse.headers["Content-Type"])
        chunks = []
        try:
            for _ in range(30):
                chunk = await asyncio.wait_for(sse.content.readuntil(b"\n\n"), timeout=1.0)
                text = chunk.decode("utf-8", "replace")
                chunks.append(text)
                if "event: alert" in text:
                    break
        finally:
            sse.close()
        joined = "".join(chunks)
        self.assertIn("event: ready", joined)
        self.assertIn("event: analysis", joined)
        self.assertIn("event: alert", joined)


if __name__ == "__main__":
    unittest.main()
