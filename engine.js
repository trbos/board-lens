const bridge = "http://127.0.0.1:8785";
const stockfishWasm = "https://unpkg.com/stockfish@19.0.2/bin/stockfish-19-lite-single.wasm";
const validMove = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
export const onMacBridge = location.origin === bridge || location.origin === "http://localhost:8785";

export async function macAvailable(interactive = false) {
  if (!onMacBridge && !interactive) {
    try {
      const permission = await navigator.permissions.query({name: "loopback-network"});
      if (permission.state !== "granted") return null;
    } catch {
      if (localStorage.getItem("board-lens-mac") !== "allowed") return null;
    }
  }
  try {
    const response = await fetch(bridge + "/api/status", {
      signal: AbortSignal.timeout(interactive ? 15000 : 1200), targetAddressSpace: "loopback",
    });
    if (!response.ok) return null;
    const info = await response.json();
    if (info.app !== "board-lens") return null;
    localStorage.setItem("board-lens-mac", "allowed");
    return info;
  } catch {
    return null;
  }
}

export async function macMove(fen) {
  const response = await fetch(bridge + "/api/analyze", {
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({fen}),
    signal: AbortSignal.timeout(8500), targetAddressSpace: "loopback",
  });
  if (!response.ok) throw new Error("The Mac engine could not finish.");
  return (await response.json()).move;
}

let worker = null;
let initialization = null;

function pauseFor(worker, test, launch, milliseconds) {
  return new Promise((resolve, reject) => {
    const finish = (callback, value) => {
      clearTimeout(timeout);
      worker.removeEventListener("message", receive);
      worker.removeEventListener("error", fail);
      callback(value);
    };
    const fail = () => finish(reject, new Error("Browser Stockfish did not respond."));
    const receive = ({data}) => {
      if (typeof data === "string" && test(data)) finish(resolve, data);
    };
    const timeout = setTimeout(fail, milliseconds);
    worker.addEventListener("message", receive);
    worker.addEventListener("error", fail);
    launch();
  });
}

async function browserMove(fen) {
  if (!worker) {
    const source = new URL("./stockfish-worker.js", import.meta.url);
    source.hash = encodeURIComponent(stockfishWasm);
    worker = new Worker(source);
    initialization = pauseFor(worker, line => line === "readyok", () => {
      worker.postMessage("uci");
      worker.postMessage("isready");
    }, 20000);
  }
  try {
    await initialization;
    const line = await pauseFor(worker, line => line.startsWith("bestmove "), () => {
      worker.postMessage("position fen " + fen);
      worker.postMessage("go movetime 400");
    }, 6500);
    const move = line.split(" ")[1];
    return validMove.test(move) ? move : null;
  } catch (error) {
    worker.terminate();
    worker = null;
    throw error;
  }
}

export async function recommend(fen, mac, peer) {
  if (peer?.ready) {
    try { return {move: await peer.analyze(fen), source: "Paired Mac"}; } catch { /* use a local engine */ }
  }
  if (mac) {
    try { return {move: await macMove(fen), source: "Mac engine"}; } catch { /* use browser Stockfish */ }
  }
  return {move: await browserMove(fen), source: "Browser engine"};
}
