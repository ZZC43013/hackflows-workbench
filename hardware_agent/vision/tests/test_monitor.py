import asyncio
import json
import unittest

from vision.monitor import CameraSession
from vision.model_client import Telemetry, UpstreamError

from vision.tests.helpers import (
    EMPTY_ANALYSIS,
    FakeGateway,
    analysis_json,
    analysis_raw,
    make_settings,
)


class MonitorTests(unittest.IsolatedAsyncioTestCase):
    def make_session(self, gateway, **overrides):
        settings = make_settings(**overrides)
        return CameraSession("sess_test", settings, gateway, Telemetry())

    async def test_detects_dedupes_resolves_and_reopens(self):
        gateway = FakeGateway(
            responses=[
                analysis_json(title="元件过热", bbox={"x": 100, "y": 100, "width": 200, "height": 200}),
                analysis_json(title="疑似元件表面过热", bbox={"x": 105, "y": 102, "width": 195, "height": 198}),
                EMPTY_ANALYSIS,
                EMPTY_ANALYSIS,
                analysis_json(title="元件过热", bbox={"x": 100, "y": 100, "width": 200, "height": 200}),
            ]
        )
        session = self.make_session(gateway, resolve_after_misses=2)
        session.set_frame(b"image-1", "image/jpeg")
        frame = session.latest_frame

        await session._run_analysis("monitor", frame)
        self.assertEqual(len(session.active), 1)
        first_id = session.active[0]["id"]
        self.assertEqual(session.stats["alerts"], 1)

        # Same problem, different wording, nearly identical box: one active issue.
        await session._run_analysis("monitor", frame)
        self.assertEqual(len(session.active), 1)
        self.assertEqual(session.active[0]["id"], first_id)
        self.assertEqual(session.stats["alerts"], 1)

        # First miss keeps the issue; second miss resolves it.
        await session._run_analysis("monitor", frame)
        self.assertEqual(len(session.active), 1)
        await session._run_analysis("monitor", frame)
        self.assertEqual(len(session.active), 0)
        self.assertEqual(session.stats["alerts"], 1)

        # Re-appearing within the reopen window keeps the same id and does not
        # create a brand-new issue.
        await session._run_analysis("monitor", frame)
        self.assertEqual(len(session.active), 1)
        self.assertEqual(session.active[0]["id"], first_id)
        self.assertEqual(session.stats["alerts"], 2)

        types = [event["type"] for event in session.events]
        alerts = [event for event in session.events if event["type"] == "alert"]
        resolutions = [event for event in session.events if event["type"] == "resolution"]
        self.assertEqual([event["status"] for event in alerts], ["new", "reopened"])
        self.assertEqual(len(resolutions), 1)
        self.assertIn("analysis", types)

    async def test_question_does_not_age_out_unrelated_monitor_findings(self):
        gateway = FakeGateway(
            responses=[
                analysis_json(title="元件过热"),
                EMPTY_ANALYSIS,  # question analysis
                EMPTY_ANALYSIS,  # monitor analysis resolves with resolve_after_misses=1
            ]
        )
        session = self.make_session(gateway, resolve_after_misses=1)
        session.set_frame(b"image", "image/jpeg")
        frame = session.latest_frame
        await session._run_analysis("monitor", frame)
        self.assertEqual(len(session.active), 1)

        result = await session.ask("画面有没有异常？")
        self.assertEqual(result["analysis"]["findings"], [])
        self.assertEqual(len(session.active), 1)

        await session._run_analysis("monitor", frame)
        self.assertEqual(len(session.active), 0)

    async def test_ask_requires_frame_and_rejects_empty_question(self):
        session = self.make_session(FakeGateway())
        with self.assertRaises(Exception):
            await session.ask("有问题吗？")
        session.set_frame(b"image", "image/jpeg")
        with self.assertRaises(ValueError):
            await session.ask("   ")

    async def test_analysis_uses_hardware_context(self):
        gateway = FakeGateway(responses=[EMPTY_ANALYSIS])
        session = self.make_session(gateway)
        session.set_frame(
            b"image",
            "image/jpeg",
            hardware={"connected": True, "value": "5.02", "unit": "V", "status": "实时读取"},
        )
        await session._run_analysis("monitor", session.latest_frame)
        prompt = gateway.calls[0]["prompt"]
        self.assertIn("<hardware_context>", prompt)
        self.assertIn("5.02", prompt)
        self.assertIn("不要", prompt)

    async def test_measured_probepins_are_attached_to_analysis(self):
        hardware = {"connected": True, "device": "DM40A", "value": "3.30", "numericValue": 3.3, "unit": "V"}
        raw = analysis_raw(title="表笔测量")
        raw.update(
            {
                "measuring": True,
                "probes": [
                    {"color": "red", "component": "C1", "pin": "1", "confidence": 0.8},
                    {"color": "black", "component": "C2", "pin": "2", "confidence": 0.7},
                ],
            }
        )
        gateway = FakeGateway(responses=[json.dumps(raw, ensure_ascii=False)])
        session = self.make_session(gateway)
        session.set_frame(b"image", "image/jpeg", hardware=hardware)
        result = await session._run_analysis("monitor", session.latest_frame)
        self.assertTrue(result["analysis"]["measuring"])
        self.assertTrue(result["analysis"]["dm40Measuring"])
        self.assertEqual(len(result["analysis"]["probes"]), 2)
        self.assertEqual(result["analysis"]["probes"][0]["component"], "C1")
        self.assertEqual(result["analysis"]["probes"][0]["position3d"]["z"], 0.0)

        # Hardware says not measuring: the model's probes are cleared.
        gateway = FakeGateway(responses=[json.dumps(raw, ensure_ascii=False)])
        session = self.make_session(gateway)
        session.set_frame(
            b"image", "image/jpeg", hardware={"connected": False, "value": None}
        )
        result = await session._run_analysis("monitor", session.latest_frame)
        self.assertFalse(result["analysis"]["measuring"])
        self.assertFalse(result["analysis"]["dm40Measuring"])
        self.assertEqual(result["analysis"]["probes"], [])

    async def test_monitor_loop_uses_latest_frame_and_drops_old_ones(self):
        started = asyncio.Event()
        release = asyncio.Event()

        async def on_call(index, call):
            if index == 0:
                started.set()
                await release.wait()
            return None

        gateway = FakeGateway(on_call=on_call)
        session = self.make_session(gateway, monitor_interval=0.01)
        session.set_frame(b"image-1", "image/jpeg")
        await session.set_monitor(True)
        await asyncio.wait_for(started.wait(), 2)

        # While the first analysis is still in flight, newer frames overwrite
        # the single latest-frame slot.
        session.set_frame(b"image-2", "image/jpeg")
        session.set_frame(b"image-3", "image/jpeg")
        release.set()

        for _ in range(200):
            if len(gateway.calls) >= 2:
                break
            await asyncio.sleep(0.01)
        self.assertGreaterEqual(len(gateway.calls), 2)
        self.assertEqual(gateway.calls[0]["image"], b"image-1")
        self.assertEqual(gateway.calls[1]["image"], b"image-3")

        await asyncio.sleep(0.08)
        self.assertEqual(len(gateway.calls), 2, "unchanged frames must not be re-analysed")
        await session.set_monitor(False)
        await session.close()

    async def test_invalid_model_structure_is_retried_once(self):
        gateway = FakeGateway(
            responses=[
                '{"type":"analysis","findings":[]}',  # missing summary
                analysis_json(title="重试成功"),
            ]
        )
        session = self.make_session(gateway)
        session.set_frame(b"image", "image/jpeg")
        result = await session._run_analysis("monitor", session.latest_frame)
        self.assertEqual(len(gateway.calls), 2)
        self.assertEqual(result["analysis"]["findings"][0]["title"], "重试成功")
        self.assertIn("格式纠正", gateway.calls[1]["prompt"])

        # Two malformed replies in a row still fail safely (no partial analysis).
        gateway = FakeGateway(responses=["not json", "still not json"])
        session = self.make_session(gateway)
        session.set_frame(b"image", "image/jpeg")
        with self.assertRaises(Exception):
            await session._run_analysis("monitor", session.latest_frame)
        self.assertEqual(len(gateway.calls), 2)

    async def test_video_analysis_records_history_and_event(self):
        gateway = FakeGateway(responses=[analysis_json(title="视频发现")])
        session = self.make_session(gateway)
        result = await session.analyze_video(
            b"fake-mp4-bytes",
            "video/mp4",
            question="片段里有异常吗？",
            duration_ms=1500,
        )
        self.assertEqual(result["entry"]["kind"], "video")
        self.assertEqual(result["entry"]["video"]["durationMs"], 1500)
        self.assertEqual(session.stats["videos"], 1)
        self.assertEqual(len(session.analysis_history), 1)
        self.assertEqual(gateway.calls[0]["kind"], "video")
        self.assertIn("短视频片段", gateway.calls[0]["prompt"])
        self.assertIn("片段里有异常吗？", gateway.calls[0]["prompt"])
        video_events = [event for event in session.events if event["type"] == "analysis"]
        self.assertEqual(video_events[-1]["kind"], "video")
        self.assertTrue(video_events[-1]["video"])

    async def test_monitor_survives_upstream_error_and_reports_it(self):
        gateway = FakeGateway(responses=[UpstreamError("upstream boom", status=500)])
        session = self.make_session(gateway, monitor_interval=0.01)
        session.set_frame(b"image-1", "image/jpeg")
        await session.set_monitor(True)

        for _ in range(200):
            if any(event["type"] == "error" for event in session.events):
                break
            await asyncio.sleep(0.01)
        errors = [event for event in session.events if event["type"] == "error"]
        self.assertTrue(errors)
        self.assertIn("upstream boom", errors[0]["message"])
        self.assertTrue(session.monitor_enabled)

        # A newer frame can still be analysed after the failure.
        session.set_frame(b"image-2", "image/jpeg")
        for _ in range(200):
            if len(gateway.calls) >= 2 and session.analysis_history:
                break
            await asyncio.sleep(0.01)
        self.assertEqual(len(gateway.calls), 2)
        self.assertEqual(len(session.analysis_history), 1)
        await session.set_monitor(False)
        await session.close()


if __name__ == "__main__":
    unittest.main()
