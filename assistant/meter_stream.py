"""Run from the project root with python -m assistant.meter_stream."""
import asyncio
import json
import math
from http.server import BaseHTTPRequestHandler, HTTPServer
from .organs.meter_organ import DM40Meter

class Stream(BaseHTTPRequestHandler):
    def do_GET(self):
        origin = self.headers.get('Origin')
        if self.path != '/stream' or origin not in ('http://localhost:3456','http://127.0.0.1:3456','http://127.0.0.1:3488','http://localhost:3488'):
            self.send_error(403)
            return
        self.send_response(200)
        self.send_header('Access-Control-Allow-Origin', origin)
        self.send_header('Cache-Control','no-store')
        self.send_header('Content-Type','text/event-stream')
        self.end_headers()
        try:
            asyncio.run(self.stream())
        except (ConnectionError, OSError):
            pass

    def emit(self, data):
        self.wfile.write(('data: '+json.dumps(data,allow_nan=False)+'\n\n').encode())
        self.wfile.flush()

    async def stream(self):
        meter = DM40Meter()
        try:
            await asyncio.wait_for(meter.connect(), 15)
            while True:
                data = await asyncio.wait_for(meter.read_once(), 6)
                if data['ok'] and not math.isfinite(data['value']):
                    data = dict(ok=False,error='读数超出范围')
                self.emit({k:v for k,v in data.items() if k in ('ok','value','mode','unit','timestamp','error')})
                await asyncio.sleep(.35)
        except ConnectionError:
            raise
        except Exception as error:
            self.emit(dict(ok=False,error=str(error) or '连接或读取超时'))
        finally:
            await asyncio.wait_for(meter.disconnect(), 5)

if __name__ == '__main__':
    print('DM40A read-only stream on 127.0.0.1:8766',flush=True)
    HTTPServer(('127.0.0.1',8766), Stream).serve_forever()
