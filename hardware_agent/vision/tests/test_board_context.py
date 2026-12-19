import unittest

from vision.board_context import (
    get_board_context_text,
    get_board_model,
    hardware_is_measuring,
    normalize_probe_contacts,
)
from vision.prompts import monitor_prompt


MEASURING = {
    "connected": True,
    "device": "DM40A",
    "value": "3.30",
    "numericValue": 3.3,
    "unit": "V",
    "status": "实时读取",
}


class BoardContextTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.board = get_board_model()
        cls.context = get_board_context_text()

    def test_board_export_is_loaded_with_all_pads(self):
        self.assertIsNotNone(self.board)
        self.assertEqual(len(self.board.components), 76)
        self.assertEqual(sum(len(component.pins) for component in self.board.components.values()), 505)
        self.assertEqual(self.board.z_top, 0.0)
        self.assertEqual(self.board.z_bottom, -1.75)
        self.assertEqual(self.board.components["U1"].value, "STM32H723ZGT6")

    def test_duplicate_pad_numbers_keep_all_positions(self):
        candidates = self.board.lookup("U2", "41")
        self.assertEqual(len(candidates), 9)
        self.assertTrue(all(candidate.net == "GND" for candidate in candidates))

    def test_context_contains_3d_positions_and_format(self):
        self.assertIn("<board_model>", self.context)
        self.assertIn("top_z=0.0", self.context)
        self.assertIn("C1|100nF|C0603|T|70.48,83.06", self.context)
        self.assertIn("1:GND@71.19,83.06", self.context)
        self.assertIn("</board_model>", self.context)

    def test_dm40_gate_requires_connected_and_a_value(self):
        self.assertFalse(hardware_is_measuring(None))
        self.assertFalse(hardware_is_measuring({"connected": False, "value": "3.3"}))
        self.assertFalse(hardware_is_measuring({"connected": True, "value": "", "numericValue": None}))
        self.assertTrue(hardware_is_measuring(MEASURING))
        self.assertFalse(hardware_is_measuring({"connected": True, "status": "实时读取"}))

    def test_probe_contacts_are_enriched_from_board_data(self):
        raw = {
            "measuring": True,
            "probes": [
                {"color": "red", "component": "C1", "pin": "1", "confidence": 0.8},
                {"color": "black", "component": "U2", "pin": "41", "confidence": 0.7},
            ],
        }
        result = normalize_probe_contacts(raw, MEASURING, self.board)
        self.assertTrue(result["measuring"])
        self.assertEqual(len(result["probes"]), 2)
        red, black = result["probes"]
        self.assertEqual((red["component"], red["pin"], red["net"]), ("C1", "1", "GND"))
        self.assertEqual(red["position3d"], {"x": 71.186, "y": 83.058, "z": 0.0})
        self.assertEqual(red["componentSide"], "T")
        self.assertEqual(red["positionSource"], "board")
        self.assertTrue(black["ambiguous"])
        self.assertIsNone(black["position3d"])
        self.assertEqual(len(black["positions3d"]), 9)
        self.assertEqual(black["componentSide"], "T")

    def test_model_coordinates_are_checked_and_disambiguate_duplicate_pads(self):
        candidates = self.board.lookup("U2", "41")
        chosen = candidates[3]
        chosen_position = {
            "x": round(chosen.x, 3),
            "y": round(chosen.y, 3),
            "z": round(chosen.z, 3),
        }
        raw = {
            "measuring": True,
            "probes": [
                {
                    "color": "red",
                    "component": "U2",
                    "pin": "41",
                    "position3d": chosen_position,
                },
                {
                    "color": "black",
                    "component": "C1",
                    "pin": "1",
                    "position3d": {"x": 1.0, "y": 2.0, "z": 3.0},
                },
            ],
        }
        result = normalize_probe_contacts(raw, MEASURING, self.board)
        self.assertTrue(result["measuring"])
        red, black = result["probes"]
        self.assertEqual(red["positionSource"], "model")
        self.assertFalse(red["ambiguous"])
        self.assertEqual(red["position3d"], chosen_position)
        self.assertEqual(len(red["positions3d"]), 1)
        self.assertEqual(black["positionSource"], "board")
        self.assertTrue(any("不一致" in item for item in result["limitations"]))

    def test_net_name_in_pin_field_resolves_to_canonical_pad(self):
        raw = {
            "measuring": True,
            "probes": [
                {"color": "red", "component": "U1", "pin": "PE2"},
                {"color": "black", "component": "Q1", "pin": "DTR"},
            ],
        }
        result = normalize_probe_contacts(raw, MEASURING, self.board)
        self.assertTrue(result["measuring"])
        self.assertEqual(
            [(item["component"], item["pin"], item["resolvedFrom"]) for item in result["probes"]],
            [("U1", "1", "net"), ("Q1", "2", "net")],
        )
        self.assertTrue(result["limitations"])

    def test_probe_contacts_are_cleared_when_not_measuring(self):
        raw = {
            "measuring": True,
            "probes": [
                {"component": "C1", "pin": "1"},
                {"component": "C1", "pin": "2"},
            ],
        }
        result = normalize_probe_contacts(raw, {"connected": False}, self.board)
        self.assertFalse(result["measuring"])
        self.assertEqual(result["probes"], [])

    def test_invalid_or_incomplete_probe_output_is_safe(self):
        result = normalize_probe_contacts(
            {
                "measuring": True,
                "probes": [
                    {"component": "C1", "pin": "1"},
                    {"component": "NOPE", "pin": "1"},
                ],
            },
            MEASURING,
            self.board,
        )
        self.assertFalse(result["measuring"])
        self.assertEqual(result["probes"], [])
        self.assertTrue(result["limitations"])

        result = normalize_probe_contacts({"measuring": True}, MEASURING, self.board)
        self.assertFalse(result["measuring"])
        self.assertEqual(result["probes"], [])

        result = normalize_probe_contacts(
            {"measuring": True, "probes": [{"component": "C1", "pin": "1"}]},
            MEASURING,
            self.board,
        )
        self.assertFalse(result["measuring"])

    def test_prompt_includes_board_map_and_probe_fields(self):
        prompt = monitor_prompt(MEASURING)
        self.assertIn("<board_model>", prompt)
        self.assertIn("measuring", prompt)
        self.assertIn("probes", prompt)
        self.assertIn("dm40_measuring", prompt)
        self.assertIn("position3d", prompt)
        self.assertNotIn("不需要写坐标或 net", prompt)
        self.assertIn("C1|100nF", prompt)


if __name__ == "__main__":
    unittest.main()
