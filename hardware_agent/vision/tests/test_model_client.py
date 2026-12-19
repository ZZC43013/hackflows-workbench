import unittest

from vision.model_client import model_payload_options, redact


class MiniCPMClientPayloadTests(unittest.TestCase):
    def test_minicpm_disables_thinking_in_chat_template_kwargs(self):
        self.assertEqual(
            model_payload_options("MiniCPM-V-4.7-1B"),
            {"chat_template_kwargs": {"enable_thinking": False}},
        )

    def test_redact_hides_api_keys(self):
        self.assertNotIn("sk-live-secretvalue", redact("Bearer sk-live-secretvalue failed"))


if __name__ == "__main__":
    unittest.main()
