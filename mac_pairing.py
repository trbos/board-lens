"""Runs the encrypted iPad connection from the Mac helper."""

import base64
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import ssl
from threading import RLock
from time import monotonic, time


SECRET = re.compile(r"[0-9a-f]{36}")
CLIENT = re.compile(r"[0-9a-f]{24}")
REQUEST = re.compile(r"[0-9a-f-]{36}")
BROKER = "broker.emqx.io"
PORT = 8084


def derive(purpose, secret):
    return hashlib.sha256(f"board-lens-{purpose}-v1:{secret}".encode()).digest()


class MacPairing:
    def __init__(self, path, analyze):
        self.path = Path(path)
        self.analyze = analyze
        self.lock = RLock()
        self.secret = None
        self.client = None
        self.online = False
        self.devices = {}
        self.requests = {}

    def resume(self):
        if self.path.is_file():
            self.configure()

    def configure(self, previous_key=None):
        if previous_key is not None and not SECRET.fullmatch(previous_key):
            raise ValueError("Invalid pairing key.")
        with self.lock:
            if self.secret:
                return self.secret
            import paho.mqtt.client as mqtt
            from cryptography.hazmat.primitives.ciphers.aead import AESGCM

            if self.path.is_file():
                secret = self.path.read_text().strip()
                if not SECRET.fullmatch(secret):
                    raise ValueError("The saved Mac pairing key is invalid.")
            else:
                secret = previous_key or secrets.token_hex(18)
                self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                with os.fdopen(os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as file:
                    file.write(secret + "\n")
            self.room = "board-lens/v1/" + derive("room", secret).hex()
            self.cipher = AESGCM(derive("aes", secret))
            client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2,
                                 client_id="bl-mac-" + secrets.token_hex(10),
                                 transport="websockets")
            client.tls_set_context(ssl.create_default_context())
            client.ws_set_options(path="/mqtt")
            client.reconnect_delay_set(min_delay=1, max_delay=16)
            client.on_connect = self.on_connect
            client.on_subscribe = self.on_subscribe
            client.on_disconnect = self.on_disconnect
            client.on_message = self.on_message
            client.connect_async(BROKER, PORT, keepalive=30)
            self.secret = secret
            self.client = client
            client.loop_start()
            return secret

    def status(self):
        with self.lock:
            self.devices = {device: seen for device, seen in self.devices.items() if monotonic() - seen < 27}
            return {"relayReady": self.online, "connected": self.online and bool(self.devices)}

    def on_connect(self, client, _userdata, _flags, reason, _properties):
        if not reason.is_failure:
            client.subscribe(self.room + "/mac")

    def on_subscribe(self, _client, _userdata, _mid, reasons, _properties):
        with self.lock:
            self.online = all(not reason.is_failure for reason in reasons)

    def on_disconnect(self, _client, _userdata, _flags, _reason, _properties):
        with self.lock:
            self.online = False

    def send(self, device, data):
        topic = self.room + "/device/" + device
        nonce = secrets.token_bytes(12)
        payload = json.dumps(data, separators=(",", ":")).encode()
        sealed = nonce + self.cipher.encrypt(nonce, payload, topic.encode())
        self.client.publish(topic, base64.b64encode(sealed), qos=0, retain=False)

    def on_message(self, _client, _userdata, message):
        if message.retain or len(message.payload) > 1024:
            return
        from cryptography.exceptions import InvalidTag
        try:
            sealed = base64.b64decode(message.payload, validate=True)
            payload = self.cipher.decrypt(sealed[:12], sealed[12:], message.topic.encode())
            data = json.loads(payload)
            device = data.get("device", "")
            age = abs(time() - data.get("at", 0) / 1000)
            if not CLIENT.fullmatch(device) or not age < 45:
                return
        except (AttributeError, InvalidTag, ValueError, TypeError):
            return
        if data.get("type") == "hello":
            with self.lock:
                self.devices[device] = monotonic()
            self.send(device, {"type": "ready"})
            return
        request_id = data.get("id", "")
        if data.get("type") != "search" or not isinstance(request_id, str) or not REQUEST.fullmatch(request_id):
            return
        now = monotonic()
        with self.lock:
            if now - self.devices.get(device, -100) >= 27:
                return
            self.requests = {key: sent for key, sent in self.requests.items() if now - sent < 45}
            if request_id in self.requests:
                return
            self.requests[request_id] = now
        _, result = self.analyze({"fen": data.get("fen")})
        self.send(device, {**result, "type": "result", "id": request_id})

    def close(self):
        if self.client:
            self.client.disconnect()
            self.client.loop_stop()
