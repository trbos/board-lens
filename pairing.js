import {onMacBridge} from "./engine.js";

const savedHost = "board-lens-host-key";
const savedMac = "board-lens-paired-mac";
const secretPattern = /^[0-9a-f]{36}$/;
const broker = "wss://broker.emqx.io:8084/mqtt";
const mqttModule = "https://cdn.jsdelivr.net/npm/mqtt@5.14.1/dist/mqtt.esm.js";
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function hex(bytes) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

function derive(purpose, secret) {
  return crypto.subtle.digest("SHA-256", encoder.encode("board-lens-" + purpose + "-v1:" + secret));
}

async function configureMac(previousKey) {
  const result = await fetch("/api/pairing", {
    method: "POST", headers: {"Content-Type": "application/json"},
    body: JSON.stringify({previousKey}), signal: AbortSignal.timeout(5000),
  });
  const data = await result.json();
  if (!result.ok || !secretPattern.test(data.secret ?? "")) {
    throw new Error(data.error ?? "The Mac pairing service is unavailable.");
  }
  localStorage.setItem(savedHost, data.secret);
  return data.secret;
}

export async function pairingLink(publicUrl) {
  if (!onMacBridge || !publicUrl) throw new Error("Open the Mac helper to pair a device.");
  const stored = localStorage.getItem(savedHost);
  const secret = await configureMac(secretPattern.test(stored ?? "") ? stored : null);
  const link = new URL(publicUrl);
  link.searchParams.set("v", "2");
  link.hash = "mac=" + secret;
  return link.href;
}

export function resumeMacHost(publicUrl) {
  if (onMacBridge && publicUrl && secretPattern.test(localStorage.getItem(savedHost) ?? "")) {
    return pairingLink(publicUrl);
  }
  return Promise.resolve(null);
}

export async function pairingStatus() {
  if (!onMacBridge) return null;
  try {
    const response = await fetch("/api/pairing", {signal: AbortSignal.timeout(2000)});
    return response.ok ? response.json() : null;
  } catch {
    return null;
  }
}

function linkedSecret() {
  const fromLink = new URLSearchParams(location.hash.slice(1)).get("mac");
  if (secretPattern.test(fromLink ?? "")) {
    localStorage.setItem(savedMac, fromLink);
    history.replaceState(null, "", location.pathname + location.search);
  }
  return localStorage.getItem(savedMac);
}

async function seal(key, topic, data) {
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({name: "AES-GCM", iv: nonce, additionalData: encoder.encode(topic)},
    key, encoder.encode(JSON.stringify(data)));
  return btoa(String.fromCharCode(...nonce, ...new Uint8Array(cipher)));
}

async function unseal(key, topic, message) {
  if (message.length > 1024) return null;
  const packed = Uint8Array.from(atob(message.toString()), char => char.charCodeAt(0));
  const plain = await crypto.subtle.decrypt({name: "AES-GCM", iv: packed.slice(0, 12),
    additionalData: encoder.encode(topic)}, key, packed.slice(12));
  return JSON.parse(decoder.decode(plain));
}

export async function connectSavedMac(onChange) {
  const secret = linkedSecret();
  if (!secretPattern.test(secret ?? "") || onMacBridge) return null;
  const [library, roomHash, keyHash] = await Promise.all([
    import(mqttModule), derive("room", secret), derive("aes", secret),
  ]);
  const key = await crypto.subtle.importKey("raw", keyHash, "AES-GCM", false, ["encrypt", "decrypt"]);
  const room = "board-lens/v1/" + hex(new Uint8Array(roomHash));
  const device = hex(crypto.getRandomValues(new Uint8Array(12)));
  const hostTopic = room + "/mac";
  const deviceTopic = room + "/device/" + device;
  const connect = library.connect ?? library.default.connect;
  const mqtt = connect(broker, {
    clientId: "bl-ipad-" + device, protocolVersion: 4, reconnectPeriod: 2300,
    connectTimeout: 9000, keepalive: 25, clean: true, resubscribe: false,
  });
  const pending = new Map();
  let lastReady = 0;

  async function post(data) {
    if (!mqtt.connected) throw new Error("The Mac relay is reconnecting.");
    const message = await seal(key, hostTopic, {...data, device, at: Date.now()});
    if (!mqtt.connected) throw new Error("The Mac relay is reconnecting.");
    mqtt.publish(hostTopic, message, {qos: 0, retain: false});
  }

  const client = {
    ready: false,
    closed: false,
    analyze(fen) {
      if (!client.ready) return Promise.reject(new Error("The paired Mac is offline."));
      const id = crypto.randomUUID();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => finish(id, new Error("The Mac did not answer.")), 4200);
        pending.set(id, {resolve, reject, timer});
        post({type: "search", id, fen}).catch(error => finish(id, error));
      });
    },
  };

  function finish(id, error, move) {
    const request = pending.get(id);
    if (!request) return;
    pending.delete(id);
    clearTimeout(request.timer);
    if (error) request.reject(error);
    else request.resolve(move);
  }

  function markReady(value) {
    if (value === client.ready) return;
    client.ready = value;
    onChange();
  }

  function hello() {
    if (Date.now() - lastReady > 22000) markReady(false);
    if (mqtt.connected) post({type: "hello"}).catch(() => {});
  }

  mqtt.on("connect", () => mqtt.subscribe(deviceTopic, {qos: 0}, error => {
    if (!error) hello();
  }));
  mqtt.on("message", async (topic, payload, packet) => {
    if (topic !== deviceTopic || packet.retain) return;
    try {
      const reply = await unseal(key, topic, payload);
      if (reply?.type === "ready") {
        lastReady = Date.now();
        markReady(true);
      } else if (reply?.type === "result") {
        finish(reply.id, reply.error ? new Error(reply.error) : null, reply.move);
      }
    } catch { /* Incorrectly authenticated messages are discarded. */ }
  });
  mqtt.on("close", () => {
    markReady(false);
    pending.forEach((_request, id) => finish(id, new Error("The Mac relay disconnected.")));
  });
  mqtt.on("error", () => markReady(false));
  setInterval(hello, 6500);
  addEventListener("visibilitychange", () => { if (!document.hidden) hello(); });
  return client;
}
