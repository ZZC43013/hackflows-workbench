import json
import unittest

from vision.protocol import (
    AnalysisValidationError,
    bbox_iou,
    clamp_bbox,
    match_score,
    normalize_analysis,
    parse_model_json,
    title_similarity,
)


class ProtocolTests(unittest.TestCase):
    def test_valid_analysis_is_normalised(self):
        raw = {
            "type": "analysis",
            "summary": "疑似烧灼",
            "observations": ["有烟雾"],
            "findings": [
                {
                    "id": "f1",
                    "title": "元件烧毁",
                    "detail": "可见焦黑",
                    "severity": "HIGH",
                    "confidence": 0.92,
                    "bbox": {"x": 420, "y": 350, "width": 120, "height": 100},
                    "evidence": "烟雾",
                    "recommendation": "断电检查",
                }
            ],
            "limitations": ["单帧"],
        }
        result = normalize_analysis(raw)
        self.assertEqual(result["type"], "analysis")
        self.assertEqual(result["summary"], "疑似烧灼")
        self.assertEqual(len(result["findings"]), 1)
        finding = result["findings"][0]
        self.assertEqual(finding["severity"], "high")
        self.assertEqual(finding["bbox"], {"x": 420, "y": 350, "width": 120, "height": 100})
        self.assertEqual(finding["confidence"], 0.92)
        self.assertEqual(result["limitations"], ["单帧"])

    def test_parse_fenced_json(self):
        value = parse_model_json('```json\n{"type":"analysis","summary":"ok","findings":[]}\n```')
        self.assertEqual(value["summary"], "ok")

    def test_parse_invalid_json_raises(self):
        with self.assertRaises(AnalysisValidationError):
            parse_model_json("not json at all")

    def test_top_level_validation(self):
        with self.assertRaises(AnalysisValidationError):
            normalize_analysis({"type": "other", "summary": "x", "findings": []})
        with self.assertRaises(AnalysisValidationError):
            normalize_analysis({"type": "analysis", "findings": []})
        with self.assertRaises(AnalysisValidationError):
            normalize_analysis({"type": "analysis", "summary": "x", "findings": {}})
        with self.assertRaises(AnalysisValidationError):
            normalize_analysis(["not", "an", "object"])

    def test_bbox_clipping_and_array_rejection(self):
        clipped = clamp_bbox({"x": -50, "y": 900, "width": 200, "height": 300})
        self.assertEqual(clipped, {"x": 0.0, "y": 900.0, "width": 150.0, "height": 100.0})
        self.assertIsNone(clamp_bbox([10, 20, 30, 40]))
        self.assertIsNone(clamp_bbox({"x": 0, "y": 0, "width": 0, "height": 10}))
        self.assertIsNone(clamp_bbox({"x": True, "y": 0, "width": 1, "height": 1}))
        self.assertIsNone(clamp_bbox({"x": 2000, "y": 2000, "width": 10, "height": 10}))

    def test_invalid_findings_are_dropped_not_drawn(self):
        raw = {
            "type": "analysis",
            "summary": "混合结果",
            "findings": [
                {
                    "title": "无效严重级别",
                    "detail": "x",
                    "severity": "critical",
                    "confidence": 0.5,
                    "bbox": {"x": 0, "y": 0, "width": 10, "height": 10},
                },
                {
                    "title": "数组框",
                    "detail": "bbox 是数组",
                    "severity": "low",
                    "confidence": 3,
                    "bbox": [1, 2, 3, 4],
                },
                {
                    "title": "缺详情",
                    "severity": "low",
                    "confidence": 0.5,
                },
            ],
        }
        result = normalize_analysis(raw)
        self.assertEqual(len(result["findings"]), 1)
        finding = result["findings"][0]
        self.assertEqual(finding["title"], "数组框")
        self.assertIsNone(finding["bbox"])
        self.assertEqual(finding["confidence"], 1.0)
        self.assertTrue(any("丢弃" in item for item in result["limitations"]))

    def test_duplicate_ids_are_made_unique(self):
        raw = {
            "type": "analysis",
            "summary": "重复 id",
            "findings": [
                {"id": "same", "title": "A", "detail": "a", "severity": "low", "confidence": 0.5},
                {"id": "same", "title": "B", "detail": "b", "severity": "low", "confidence": 0.5},
            ],
        }
        result = normalize_analysis(raw)
        ids = [item["id"] for item in result["findings"]]
        self.assertEqual(len(set(ids)), 2)

    def test_title_similarity_and_matching(self):
        self.assertGreater(title_similarity("元件过热", "元件过热"), 0.99)
        self.assertGreater(title_similarity("疑似元件过热", "元件过热"), 0.8)
        self.assertLess(title_similarity("元件过热", "线缆松脱"), 0.4)
        left = {
            "title": "疑似元件表面异物与烧蚀",
            "bbox": {"x": 450, "y": 400, "width": 180, "height": 380},
        }
        right = {
            "title": "元件烧毁与冒烟迹象",
            "bbox": {"x": 440, "y": 390, "width": 200, "height": 390},
        }
        self.assertGreater(bbox_iou(left["bbox"], right["bbox"]), 0.8)
        self.assertGreater(match_score(left, right), 0)
        far = {"title": "线缆松脱", "bbox": {"x": 0, "y": 0, "width": 50, "height": 50}}
        self.assertEqual(match_score(left, far), 0)


if __name__ == "__main__":
    unittest.main()
