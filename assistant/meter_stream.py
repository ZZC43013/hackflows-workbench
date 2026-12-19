"""Run from the project root with python -m assistant.meter_stream."""
import asyncio
import json
import math
import queue
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from .organs.meter_organ import DM40Meter, MODE_BYTES

ALLOWED_ORIGINS = (
    'http://localhost:3456',
    'http://127.0.0.1:3456',
    'http://127.0.0.1:3488',
    'http://localhost:3488',
)
SUPPORTED_COMMANDS = ('set_mode', 'hold', 'rel', 'reset')
MAX_BODY_BYTES = 1024
_stream_lock = threading.Lock()
_cmd_queue: 'queue.Queue[dict]' = queue.Queue()


class MeterHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def _drain_pending_commands(error_msg: str):
    while True:
        try:
            item = _cmd_queue.get_nowait()
        except queue.Empty:
            break
        item['result'] = {'ok': False, 'error': error_msg}
        item['event'].set()


def _parse_command_body(raw: dict):
    action = raw.get('action')
    if not action and 'mode' in raw:
        action = 'set_mode'
    if action == 'set_mode':
        mode = str(raw.get('mode', '')).strip().lower()
        if mode not in MODE_BYTES:
            return None, f'不支持的模式: {mode}'
        return {'action': 'set_mode', 'mode': mode}, None
    if action in ('hold', 'rel'):
        enabled = raw.get('enabled')
        if not isinstance(enabled, bool):
            return None, f'{action} 需要布尔字段 enabled'
        return {'action': action, 'enabled': enabled}, None
    if action == 'reset':
        return {'action': 'reset'}, None
    return None, f'不支持的指令: {action}'


class Stream(BaseHTTPRequestHandler):
    def _send_json(self, status: int, data: dict, origin: str = None):
        payload = json.dumps(data, ensure_ascii=False, allow_nan=False).encode('utf-8')
        self.send_response(status)
        if origin in ALLOWED_ORIGINS:
            self.send_header('Access-Control-Allow-Origin', origin)
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_OPTIONS(self):
        origin = self.headers.get('Origin')
        if self.path != '/command' or origin not in ALLOWED_ORIGINS:
            self.send_error(403)
            return
        self.send_response(204)
        self.send_header('Access-Control-Allow-Origin', origin)
        self.send_header('Access-Control-Allow-Methods', 'POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.send_header('Access-Control-Max-Age', '600')
        self.end_headers()

    def do_GET(self):
        if self.path == '/health':
            self._send_json(200, {
                'ok': True,
                'service': 'dm40a-meter-stream',
                'streaming': _stream_lock.locked(),
                'commands': list(SUPPORTED_COMMANDS),
                'modes': sorted(MODE_BYTES.keys()),
            }, self.headers.get('Origin'))
            return

        origin = self.headers.get('Origin')
        if self.path != '/stream' or origin not in ALLOWED_ORIGINS:
            self.send_error(403)
            return
        self.send_response(200)
        self.send_header('Access-Control-Allow-Origin', origin)
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()
        if not _stream_lock.acquire(blocking=False):
            try:
                self.emit(dict(ok=False, error='仪表流正被另一个页面占用，请先断开其他页面'))
            except (ConnectionError, OSError):
                pass
            return
        try:
            asyncio.run(self.stream())
        except (ConnectionError, OSError):
            pass
        finally:
            _drain_pending_commands('仪表连接已断开')
            _stream_lock.release()

    def do_POST(self):
        origin = self.headers.get('Origin')
        if self.path != '/command' or origin not in ALLOWED_ORIGINS:
            self.send_error(403)
            return
        try:
            length = int(self.headers.get('Content-Length') or '0')
        except ValueError:
            self._send_json(400, {'ok': False, 'error': '无效的 Content-Length'}, origin)
            return
        if length <= 0 or length > MAX_BODY_BYTES:
            self._send_json(400, {'ok': False, 'error': '请求体为空或过大'}, origin)
            return
        try:
            raw = json.loads(self.rfile.read(length).decode('utf-8'))
            if not isinstance(raw, dict):
                raise ValueError('JSON body must be an object')
        except Exception:
            self._send_json(400, {'ok': False, 'error': '请求体必须是有效 JSON 对象'}, origin)
            return

        cmd, err = _parse_command_body(raw)
        if err:
            self._send_json(400, {'ok': False, 'error': err}, origin)
            return
        if not _stream_lock.locked():
            self._send_json(409, {'ok': False, 'error': '仪表未连接，请先等待实时流连上'}, origin)
            return

        item = {'cmd': cmd, 'event': threading.Event(), 'result': None}
        _cmd_queue.put(item)
        if not item['event'].wait(timeout=8.0):
            self._send_json(504, {'ok': False, 'error': '等待仪表执行指令超时'}, origin)
            return
        result = item['result'] or {'ok': False, 'error': '指令未返回结果'}
        self._send_json(200 if result.get('ok') else 502, result, origin)

    def emit(self, data):
        self.wfile.write(('data: ' + json.dumps(data, allow_nan=False) + '\n\n').encode())
        self.wfile.flush()

    async def _run_command(self, meter: DM40Meter, cmd: dict) -> dict:
        action = cmd['action']
        if action == 'set_mode':
            return await asyncio.wait_for(meter.set_mode(cmd['mode']), 5)
        if action == 'hold':
            return await asyncio.wait_for(meter.set_hold(cmd['enabled']), 5)
        if action == 'rel':
            return await asyncio.wait_for(meter.set_rel(cmd['enabled']), 5)
        if action == 'reset':
            return await asyncio.wait_for(meter.reset_state(), 5)
        return {'ok': False, 'error': f'未知指令: {action}'}

    async def _process_pending_commands(self, meter: DM40Meter):
        while True:
            try:
                item = _cmd_queue.get_nowait()
            except queue.Empty:
                break
            try:
                result = await self._run_command(meter, item['cmd'])
            except Exception as error:
                result = {'ok': False, 'error': str(error) or '执行控制指令失败'}
            item['result'] = result
            item['event'].set()
            try:
                self.emit({'ok': True, 'event': 'command', 'command': result})
            except (ConnectionError, OSError):
                raise

    async def stream(self):
        meter = DM40Meter()
        try:
            await asyncio.wait_for(meter.connect(), 15)
            while True:
                await self._process_pending_commands(meter)
                data = await asyncio.wait_for(meter.read_once(), 6)
                if data['ok'] and not math.isfinite(data['value']):
                    data = dict(ok=False, error='读数超出范围')
                self.emit({k: v for k, v in data.items() if k in ('ok', 'value', 'mode', 'unit', 'timestamp', 'error')})
                for _ in range(7):
                    await asyncio.sleep(.05)
                    if not _cmd_queue.empty():
                        break
        except ConnectionError:
            raise
        except Exception as error:
            self.emit(dict(ok=False, error=str(error) or '连接或读取超时'))
        finally:
            _drain_pending_commands('仪表连接已断开')
            await asyncio.wait_for(meter.disconnect(), 5)


if __name__ == '__main__':
    print('DM40A read/control stream on 127.0.0.1:8766', flush=True)
    MeterHTTPServer(('127.0.0.1', 8766), Stream).serve_forever()
