"""Cloud Vision Expert: MiniCPM-V screenshot + live-video analysis.

The package is served by a small aiohttp application embedded in the workbench
server (``dm40_server.py``).  All model calls go to ModelBest's MiniCPM-V
chat-completions API; the camera ingress, session and analysis layers stay
decoupled from the workbench UI.
"""

__all__ = ["__version__"]
__version__ = "1.0.0"
