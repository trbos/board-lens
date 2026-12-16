import {macMove, onMacBridge} from "./engine.js";
import {validateFen} from "./position.js";

const savedHost = "board-lens-host-key";
const savedMac = "board-lens-paired-mac";
const loadPeer = () => import("https://esm.sh/peerjs@1.5.5?bundle").then(module => module.Peer ?? module.default);
const secretPattern = /^[0-9a-f]{36}$/;
const validFen = fen => typeof fen === "string" && fen.length <= 120 && validateFen(fen).ok;

function hex(bytes) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

async function hostId(secret) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return "board-lens-" + hex(new Uint8Array(digest)).slice(0, 38);
}

function peerReady(peer) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Pairing service timed out.")), 10000);
    peer.once("open", () => { clearTimeout(timeout); resolve(); });
    peer.once("error", error => { clearTimeout(timeout); reject(error); });
  });
}

let host = null;
export async function pairingLink(publicUrl) {
  if (!onMacBridge || !publicUrl) throw new Error("Open the Mac helper to create a pairing link.");
  let secret = localStorage.getItem(savedHost);
  if (!secretPattern.test(secret ?? "")) {
    secret = hex(crypto.getRandomValues(new Uint8Array(18)));
    localStorage.setItem(savedHost, secret);
  }
  if (!host || host.destroyed || host.disconnected) {
    host?.destroy();
    const Peer = await loadPeer();
    host = new Peer(await hostId(secret));
    host.on("connection", connection => {
      let allowed = false;
      let working = false;
      const timer = setTimeout(() => { if (!allowed) connection.close(); }, 5000);
      connection.on("close", () => clearTimeout(timer));
      connection.on("data", async request => {
        if (!allowed) {
          if (request?.type !== "hello" || request.secret !== secret) { connection.close(); return; }
          allowed = true;
          clearTimeout(timer);
          connection.send({type: "ready"});
          return;
        }
        if (request?.type !== "search" || typeof request.id !== "string" || !validFen(request.fen)) return;
        if (working) { connection.send({id: request.id, error: "Mac engine is busy."}); return; }
        working = true;
        try {
          const move = await macMove(request.fen);
          if (connection.open) connection.send({id: request.id, move});
        } catch (error) {
          if (connection.open) connection.send({id: request.id, error: error.message});
        } finally {
          working = false;
        }
      });
    });
    try {
      await peerReady(host);
    } catch (error) {
      host.destroy();
      host = null;
      throw error;
    }
  }
  const link = new URL(publicUrl);
  link.hash = "mac=" + secret;
  return link.href;
}

function linkedSecret() {
  const fromLink = new URLSearchParams(location.hash.slice(1)).get("mac");
  if (secretPattern.test(fromLink ?? "")) {
    localStorage.setItem(savedMac, fromLink);
    history.replaceState(null, "", location.pathname + location.search);
  }
  return localStorage.getItem(savedMac);
}

export async function connectSavedMac(onChange) {
  const secret = linkedSecret();
  if (!secretPattern.test(secret ?? "") || onMacBridge) return null;
  const Peer = await loadPeer();
  const peer = new Peer();
  const requests = new Map();
  try {
    await peerReady(peer);
  } catch (error) {
    peer.destroy();
    throw error;
  }
  const connection = peer.connect(await hostId(secret), {reliable: true});
  const client = {
    ready: false,
    closed: false,
    async analyze(fen) {
      if (!client.ready) throw new Error("The paired Mac is offline.");
      const id = crypto.randomUUID();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          requests.delete(id);
          reject(new Error("The paired Mac timed out."));
        }, 5000);
        requests.set(id, {resolve, reject, timer});
        connection.send({type: "search", id, fen});
      });
    },
  };
  function disconnect() {
    if (client.closed) return;
    client.ready = false;
    client.closed = true;
    clearTimeout(timeout);
    onChange();
    peer.destroy();
  }
  const timeout = setTimeout(() => { if (!client.ready) disconnect(); }, 8000);
  connection.on("open", () => connection.send({type: "hello", secret}));
  connection.on("data", message => {
    if (message?.type === "ready") {
      clearTimeout(timeout);
      client.ready = true;
      onChange();
      return;
    }
    const request = requests.get(message?.id);
    if (!request) return;
    requests.delete(message.id);
    clearTimeout(request.timer);
    if (message.error) request.reject(new Error(message.error));
    else request.resolve(message.move);
  });
  connection.on("close", disconnect);
  connection.on("error", disconnect);
  return client;
}

export function resumeMacHost(publicUrl) {
  if (onMacBridge && publicUrl && secretPattern.test(localStorage.getItem(savedHost) ?? "")) {
    return pairingLink(publicUrl);
  }
  return Promise.resolve(null);
}
