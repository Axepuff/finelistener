"""Exercise two Whisper requests on one Windows server with a system-only PATH."""
import argparse
import ctypes
import io
import json
import math
import os
from pathlib import Path
import re
import socket
import struct
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import wave


def check_inference(opener, port):
    # Model loading alone never launches the CUDA kernels used by inference.
    audio = io.BytesIO()
    with wave.open(audio, 'wb') as wav:
        wav.setparams((1, 2, 16000, 0, 'NONE', ''))
        wav.writeframes(b''.join(struct.pack('<h', int(3000 * math.sin(2 * math.pi * 220 * i / 16000)))
                                 for i in range(32000)))
    body = (b'--whisper-smoke\r\nContent-Disposition: form-data; name="file"; filename="test.wav"\r\n'
            b'Content-Type: audio/wav\r\n\r\n' + audio.getvalue() +
            b'\r\n--whisper-smoke\r\nContent-Disposition: form-data; name="response_format"\r\n\r\n'
            b'verbose_json\r\n--whisper-smoke--\r\n')
    for _ in range(2):
        request = urllib.request.Request(f'http://127.0.0.1:{port}/inference', data=body,
                                         headers={'Content-Type': 'multipart/form-data; boundary=whisper-smoke'})
        with opener.open(request, timeout=90) as response:
            if not isinstance(json.load(response).get('text'), str):
                raise ValueError('Whisper did not return a transcript')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('runtime', type=Path)
    parser.add_argument('model', type=Path)
    parser.add_argument('--require-no-nvidia-driver', action='store_true')
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument('--auto-device', action='store_true', help='Let the native server choose its default GPU')
    selection.add_argument('--require-backend', choices=['cuda', 'vulkan'], help='Fail if inference uses another backend')
    args = parser.parse_args()
    if sys.platform != 'win32':
        raise ValueError('Run this Windows runtime check on Windows')
    runtime = args.runtime.resolve()
    model = args.model.resolve()
    ctypes.windll.kernel32.SetErrorMode(0x0001 | 0x0002 | 0x8000)
    with socket.socket() as available:
        available.bind(('127.0.0.1', 0))
        port = available.getsockname()[1]
    with tempfile.TemporaryDirectory(prefix='finelistener-whisper-') as temporary:
        env = {key: os.environ[key] for key in ('SystemRoot', 'WINDIR', 'USERPROFILE', 'LOCALAPPDATA') if key in os.environ}
        env.update(PATH=str(Path(env['SystemRoot']) / 'System32'), TEMP=temporary, TMP=temporary)
        nvidia_driver_present = (Path(env['SystemRoot']) / 'System32/nvcuda.dll').exists()
        if args.require_no_nvidia_driver and nvidia_driver_present:
            raise ValueError('This check requires a machine without an NVIDIA driver')
        log_path = Path(temporary) / 'server.log'
        command = [str(runtime / 'whisper-server.exe'), '--model', str(model),
                   '--host', '127.0.0.1', '--port', str(port), '--threads', '2']
        if args.require_backend == 'vulkan':
            env['CUDA_VISIBLE_DEVICES'] = '-1'
        if not args.auto_device and not args.require_backend:
            command.append('--no-gpu')
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with log_path.open('wb') as log:
            process = subprocess.Popen(command, cwd=temporary, env=env, stdout=log, stderr=log,
                                       creationflags=subprocess.CREATE_NO_WINDOW)
            try:
                deadline = time.monotonic() + 60
                while time.monotonic() < deadline:
                    code = process.poll()
                    if code is not None:
                        raise RuntimeError(f'Whisper exited before readiness: 0x{code & 0xffffffff:08X}')
                    try:
                        with opener.open(f'http://127.0.0.1:{port}/health', timeout=1) as response:
                            if json.load(response).get('status') == 'ok':
                                break
                    except (urllib.error.URLError, TimeoutError):
                        pass  # The native server has not finished loading its model yet.
                    time.sleep(0.1)
                else:
                    raise TimeoutError('Whisper did not become ready within 60 seconds')
                check_inference(opener, port)
                log.flush()
                output = log_path.read_text(encoding='utf-8', errors='replace')
                match = re.search(r'whisper_backend_init_gpu: using (\S+) backend', output)
                backend = match[1] if match else 'CPU'
                if args.require_backend and not backend.lower().startswith(args.require_backend):
                    raise ValueError(f'Expected {args.require_backend} inference, got {backend}')
                print(json.dumps({'systemPathOnly': True, 'inferenceRequests': 2,
                                  'backend': backend, 'nvidiaDriverPresent': nvidia_driver_present}))
            except Exception:
                log.flush()
                print(log_path.read_text(encoding='utf-8', errors='replace')[-8000:], file=sys.stderr)
                raise
            finally:
                if process.poll() is None:
                    process.terminate()
                    try:
                        process.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait(timeout=5)


if __name__ == '__main__':
    main()
