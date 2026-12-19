"""Explicitly requested, read-only DM40A session. Exit on parent pipe closure."""
import asyncio
import json
import os
import sys
import threading
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from assistant.organs.meter_organ import DM40Meter

async def main():
    device = DM40Meter(address=os.environ['HF_DM40_ADDRESS']) if os.getenv('HF_DM40_ADDRESS') else DM40Meter()
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    def watch():
        sys.stdin.buffer.read()
        loop.call_soon_threadsafe(stop.set)
    threading.Thread(target=watch, daemon=True).start()
    try:
        await asyncio.wait_for(device.connect(), 15)
        while not stop.is_set():
            reading = await asyncio.wait_for(device.read_once(), 6)
            print(json.dumps({k:reading.get(k) for k in ("ok","mode","unit","value","timestamp")},allow_nan=False),flush=True)
            await asyncio.sleep(.4)
    except Exception:
        print('{"error":"offline"}',flush=True)
    finally:
        await asyncio.wait_for(device.disconnect(), 5)

if __name__ == "__main__":
    asyncio.run(main())
