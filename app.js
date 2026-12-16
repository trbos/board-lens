import {boardCorners, orderedCorners, projection, squareOrigin} from "./geometry.js";
import {Chess, validateFen, cameraFen, interpret, openingPosition} from "./position.js?v=2";
import {macAvailable, onMacBridge, recommend} from "./engine.js";
import {connectSavedMac, pairingLink, pairingStatus, resumeMacHost} from "./pairing.js?v=2";

const el = id => document.getElementById(id);
const video = el("camera");
const demo = el("demo");
const overlay = el("overlay");
const context = overlay.getContext("2d");
const settings = el("settings");
const status = el("settings-status");
const demoCorners = [[0.230, 0.086], [0.781, 0.086], [0.833, 0.910], [0.180, 0.910]];

let chess = new Chess();
let stream = null;
let showingDemo = false;
let worker = null;
let timer = null;
let sequence = 0;
let activeFrame = null;
let corners = null;
let manual = null;
let taps = null;
let rotation = 0;
let preferredRotation = null;
let lastReading = null;
let pendingPhysicalMove = null;
let solution = null;
let boardStable = false;
let engineBusy = false;
let engineKey = null;
let mac = null;
let peer = null;
let peerConnecting = false;
let visibleControlTimer = null;
let noticeTimer = null;
let uncertainFrames = 0;
let bootstrapping = false;
let initialReading = null;

function notice(message, timeout = 0) {
  clearTimeout(noticeTimer);
  el("notice").textContent = message;
  el("notice").hidden = !message;
  if (message && timeout) noticeTimer = setTimeout(() => notice(""), timeout);
}

function showSettingsControl() {
  clearTimeout(visibleControlTimer);
  el("show-settings").hidden = false;
  if (stream || showingDemo) visibleControlTimer = setTimeout(() => {
    if (!settings.open && document.activeElement !== el("show-settings")) el("show-settings").hidden = true;
  }, 3200);
}

function viewport() {
  const width = overlay.clientWidth;
  const height = overlay.clientHeight;
  const [sourceWidth, sourceHeight] = showingDemo
    ? [demo.naturalWidth, demo.naturalHeight] : [video.videoWidth, video.videoHeight];
  if (!width || !height || !sourceWidth || !sourceHeight) return null;
  const scale = Math.min(width / sourceWidth, height / sourceHeight);
  const w = sourceWidth * scale, h = sourceHeight * scale;
  return {width, height, w, h, x: (width - w) / 2, y: (height - h) / 2};
}

function draw() {
  const bounds = viewport();
  const width = overlay.clientWidth;
  const height = overlay.clientHeight;
  const density = Math.min(2, devicePixelRatio);
  if (overlay.width !== Math.round(width * density) || overlay.height !== Math.round(height * density)) {
    overlay.width = Math.round(width * density);
    overlay.height = Math.round(height * density);
  }
  context.setTransform(density, 0, 0, density, 0, 0);
  context.clearRect(0, 0, width, height);
  if (!bounds) return;
  const toScreen = ([x, y]) => [bounds.x + bounds.w * x, bounds.y + bounds.h * y];
  if (taps) {
    context.fillStyle = "#daf878";
    taps.forEach(point => {
      context.beginPath();
      context.arc(...toScreen(point), 6, 0, Math.PI * 2);
      context.fill();
    });
    return;
  }
  if (!corners || !solution || !boardStable) return;
  const transform = projection(boardCorners, corners);
  if (!transform) return;
  const point = (x, y) => toScreen(transform(x, y));
  function mark(square) {
    const [x, y] = squareOrigin(square, rotation);
    const points = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]].map(([a, b]) => point(a, b));
    context.beginPath();
    context.moveTo(...points[0]);
    points.slice(1).forEach(p => context.lineTo(...p));
    context.closePath();
    context.fillStyle = "#daf8784a";
    context.fill();
    context.lineWidth = 1.4;
    context.strokeStyle = "#daf878d9";
    context.stroke();
    return point(x + 0.5, y + 0.5);
  }
  const [start, end] = [mark(solution.from), mark(solution.to)];
  const angle = Math.atan2(end[1] - start[1], end[0] - start[0]);
  const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
  const thickness = Math.min(8, Math.max(3, length * 0.045));
  const tip = thickness * 2.6;
  context.lineCap = "round";
  context.lineWidth = thickness;
  context.strokeStyle = "#daf878";
  context.fillStyle = "#daf878";
  context.beginPath();
  context.moveTo(...start);
  context.lineTo(end[0] - Math.cos(angle) * tip * .45, end[1] - Math.sin(angle) * tip * .45);
  context.stroke();
  context.beginPath();
  context.moveTo(...end);
  for (const direction of [angle - 0.5, angle + 0.5]) {
    context.lineTo(end[0] - Math.cos(direction) * tip, end[1] - Math.sin(direction) * tip);
  }
  context.closePath();
  context.fill();
}

function allowedSide() {
  const side = document.querySelector('input[name="side"]:checked').value;
  return side === "both" || side === chess.turn();
}

function startingTurn() {
  const selected = el("turn").value;
  if (selected !== "auto") return selected;
  return document.querySelector('input[name="side"]:checked').value === "b" ? "b" : "w";
}

function setMove(move) {
  solution = move;
  el("move-description").textContent = move ? "Next move " + move.san : "";
  draw();
}

async function requestMove() {
  const fen = chess.fen();
  if (!boardStable || !allowedSide() || chess.isGameOver()) {
    setMove(null);
    return;
  }
  if (engineBusy || fen === engineKey) return;
  engineKey = fen;
  engineBusy = true;
  try {
    const result = await recommend(fen, mac, peer);
    if (fen !== chess.fen() || !allowedSide() || engineKey !== fen) return;
    const move = chess.moves({verbose: true}).find(option => option.lan === result.move);
    if (move) setMove(move);
    el("engine-status").textContent = result.source + " · Stockfish";
  } catch (error) {
    status.textContent = error.message;
    if (!solution && (stream || showingDemo)) notice("Stockfish could not load. Tap settings to retry.", 3800);
  } finally {
    engineBusy = false;
    if (engineKey !== chess.fen()) requestMove();
  }
}

function setPosition(fen) {
  chess = new Chess(fen);
  bootstrapping = false;
  initialReading = null;
  pendingPhysicalMove = null;
  engineKey = null;
  boardStable = showingDemo;
  setMove(null);
  if (showingDemo) requestMove();
}

function scheduleFrame(delay = 230) {
  clearTimeout(timer);
  if (stream && !showingDemo) timer = setTimeout(readFrame, delay);
}

async function readFrame() {
  if (!stream || showingDemo) return;
  if (document.hidden || taps || activeFrame !== null) { scheduleFrame(450); return; }
  if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) { scheduleFrame(120); return; }
  const id = ++sequence;
  activeFrame = id;
  try {
    const bitmap = await createImageBitmap(video);
    if (activeFrame !== id || !worker) { bitmap.close(); return; }
    worker.postMessage({id, bitmap, manual}, [bitmap]);
  } catch (error) {
    activeFrame = null;
    notice(error.message || "Camera frame unavailable.", 3500);
    scheduleFrame(700);
  }
}

function updateReading(data) {
  if (data.id !== activeFrame) return;
  activeFrame = null;
  scheduleFrame();
  if (!stream || showingDemo || taps) return;
  if (data.error) {
    notice("Could not read the board. Tap settings to mark its corners.");
    status.textContent = data.error;
    boardStable = false;
    draw();
    return;
  }
  corners = data.corners;
  if (!corners) {
    boardStable = false;
    pendingPhysicalMove = null;
    initialReading = null;
    uncertainFrames += 1;
    if (uncertainFrames === 3) notice("Keep the whole board in view, or tap settings to mark the corners.", 5500);
    draw();
    return;
  }
  if (!data.squares) return;
  lastReading = data.squares;
  const result = interpret(chess, lastReading, preferredRotation);
  rotation = result.rotation;
  if (bootstrapping) {
    const observed = openingPosition(lastReading, startingTurn(), rotation, preferredRotation !== null);
    if (!observed) {
      initialReading = null;
      uncertainFrames += 1;
      if (uncertainFrames === 5) notice("Steady the camera, or set the current position in settings.", 5500);
      draw();
      return;
    }
    const same = observed.fen === initialReading?.fen && observed.rotation === initialReading?.rotation;
    initialReading = {...observed, frames: same ? initialReading.frames + 1 : 1};
    if (initialReading.frames < 3) return;
    rotation = observed.rotation;
    setPosition(observed.fen);
    boardStable = true;
    notice("");
    requestMove();
    return;
  }
  if (result.kind === "same") {
    boardStable = true;
    pendingPhysicalMove = null;
    uncertainFrames = 0;
    if (el("notice").textContent.startsWith("Could not read")) notice("");
  } else if (result.kind === "move") {
    if (pendingPhysicalMove === result.move.lan) {
      chess.move({from: result.move.from, to: result.move.to, promotion: result.move.promotion});
      pendingPhysicalMove = null;
      engineKey = null;
      setMove(null);
      boardStable = true;
    } else {
      pendingPhysicalMove = result.move.lan;
      boardStable = false;
    }
  } else {
    boardStable = false;
    pendingPhysicalMove = null;
    uncertainFrames += 1;
    if (uncertainFrames === 5) notice("Open settings to rescan the current position.", 5500);
  }
  draw();
  requestMove();
}

function stopCamera() {
  clearTimeout(timer);
  activeFrame = null;
  stream?.getTracks().forEach(track => track.stop());
  stream = null;
  video.srcObject = null;
  video.hidden = true;
  worker?.terminate();
  worker = null;
  lastReading = null;
  taps = null;
}

async function startCamera() {
  el("start").disabled = true;
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("Open Board Lens over HTTPS or on this Mac.");
    const next = await navigator.mediaDevices.getUserMedia({
      audio: false, video: {facingMode: {ideal: "environment"}, width: {ideal: 1280}, height: {ideal: 960}},
    });
    stopCamera();
    stream = next;
    showingDemo = false;
    demo.hidden = true;
    video.hidden = false;
    video.srcObject = stream;
    await video.play();
    setPosition(new Chess().fen());
    bootstrapping = true;
    corners = manual = null;
    preferredRotation = null;
    rotation = 0;
    uncertainFrames = 0;
    worker = new Worker(new URL("./vision-worker.js", import.meta.url), {type: "module"});
    worker.onmessage = ({data}) => updateReading(data);
    worker.onerror = () => {
      activeFrame = null;
      notice("Board recognition could not load. You can restart the camera from settings.");
    };
    el("welcome").hidden = true;
    notice("Looking for the board…", 4200);
    stream.getVideoTracks()[0]?.addEventListener("ended", resetView, {once: true});
    showSettingsControl();
    scheduleFrame(0);
  } catch (error) {
    resetView();
    notice(error.name === "NotAllowedError" ? "Allow camera access in your browser to continue." : error.message);
  } finally {
    el("start").disabled = false;
  }
}

function resetView() {
  stopCamera();
  showingDemo = false;
  demo.hidden = true;
  el("welcome").hidden = false;
  boardStable = false;
  engineKey = null;
  setMove(null);
  notice("");
  showSettingsControl();
}

function demoView() {
  stopCamera();
  showingDemo = true;
  demo.hidden = false;
  el("welcome").hidden = true;
  preferredRotation = null;
  rotation = 0;
  corners = demoCorners;
  setPosition(new Chess().fen());
  if (!demo.complete) demo.addEventListener("load", draw, {once: true});
  notice("Demo", 1500);
  showSettingsControl();
}

function beginCorners() {
  if (!stream) { status.textContent = "Start the camera first."; return; }
  settings.close();
  activeFrame = null;
  taps = [];
  uncertainFrames = 0;
  boardStable = false;
  draw();
  notice("Tap the board’s four outer corners.");
}

el("view").addEventListener("click", event => {
  if (event.target.closest("button")) return;
  showSettingsControl();
  if (!taps) return;
  const bounds = viewport();
  if (!bounds) return;
  const [x, y] = [(event.clientX - bounds.x) / bounds.w, (event.clientY - bounds.y) / bounds.h];
  if (x < 0 || x > 1 || y < 0 || y > 1) return;
  taps.push([x, y]);
  if (taps.length === 4) {
    const marked = orderedCorners(taps);
    if (!marked) { taps = []; notice("Choose four different corners around the board."); return; }
    corners = manual = marked;
    taps = null;
    notice("Board corners set", 3000);
    scheduleFrame(0);
  }
  draw();
});

el("show-settings").onclick = () => {
  status.textContent = "";
  el("fen").value = chess.fen();
  settings.showModal();
};
el("close-settings").onclick = () => settings.close();
settings.onclose = () => { el("show-settings").blur(); showSettingsControl(); };
el("start").onclick = startCamera;
el("demo-button").onclick = demoView;
el("stop").onclick = () => { settings.close(); resetView(); };
el("calibrate").onclick = beginCorners;
el("rotate").onclick = () => {
  preferredRotation = rotation = (rotation + 1) % 4;
  if (!showingDemo) boardStable = false;
  draw();
  status.textContent = "Rotated one quarter-turn.";
};
el("read").onclick = () => {
  if (!lastReading) { status.textContent = "Point the running camera at the board first."; return; }
  el("fen").value = cameraFen(lastReading, rotation, startingTurn());
  status.textContent = "Check the detected position, then choose Apply position.";
};
el("load").onclick = () => {
  const fen = el("fen").value.trim();
  const checked = validateFen(fen);
  if (!checked.ok) { status.textContent = checked.error; return; }
  setPosition(fen);
  settings.close();
};
el("reset").onclick = () => { setPosition(new Chess().fen()); settings.close(); };
el("rescan").onclick = () => {
  if (!stream) { status.textContent = "Start the camera first."; return; }
  bootstrapping = true;
  initialReading = null;
  uncertainFrames = 0;
  boardStable = false;
  setMove(null);
  settings.close();
  notice("Reading the current position…", 3500);
};
const storedSide = localStorage.getItem("board-lens-side");
const storedTurn = localStorage.getItem("board-lens-starting-turn");
if (["w", "b", "both"].includes(storedSide)) document.querySelector('input[name="side"][value="' + storedSide + '"]').checked = true;
if (["auto", "w", "b"].includes(storedTurn)) el("turn").value = storedTurn;
el("turn").onchange = () => {
  localStorage.setItem("board-lens-starting-turn", el("turn").value);
  initialReading = null;
};
document.querySelectorAll('input[name="side"]').forEach(input => input.addEventListener("change", () => {
  localStorage.setItem("board-lens-side", input.value);
  initialReading = null;
  engineKey = null;
  setMove(null);
  requestMove();
}));
addEventListener("resize", draw);
addEventListener("keydown", event => {
  if ((event.key === "s" || event.key === "S") && !settings.open && !event.target.closest("input, select")) {
    el("show-settings").onclick();
  }
});

function connectionChanged() {
  el("engine-status").textContent = peer?.ready ? "Paired Mac · Stockfish" :
    mac ? "Mac engine · " + mac.threads + " CPU cores" :
      peer ? "Looking for your Mac · Browser engine available" : "Browser engine";
  el("pair").hidden = !onMacBridge || !mac?.publicUrl;
  el("connect").hidden = Boolean(mac || peer);
  engineKey = null;
  requestMove();
}

el("connect").onclick = async () => {
  el("connect").disabled = true;
  mac = await macAvailable(true);
  connectionChanged();
  status.textContent = mac ? "Connected to Stockfish on this Mac." : "Mac helper unavailable. The browser engine is ready.";
  el("connect").disabled = false;
};
el("pair").onclick = async () => {
  el("pair").disabled = true;
  status.textContent = "Starting pairing…";
  try {
    const [{default: qrcode}, link] = await Promise.all([
      import("./qr-code.mjs"), pairingLink(mac.publicUrl),
    ]);
    el("pairing-url").value = link;
    const code = qrcode(0, "M");
    code.addData(link);
    code.make();
    const display = el("pairing-qr");
    const modules = code.getModuleCount();
    const size = 8;
    display.width = display.height = (modules + 8) * size;
    const ink = display.getContext("2d");
    ink.fillStyle = "#fff";
    ink.fillRect(0, 0, display.width, display.height);
    ink.fillStyle = "#000";
    for (let row = 0; row < modules; row += 1) {
      for (let col = 0; col < modules; col += 1) {
        if (code.isDark(row, col)) ink.fillRect((col + 4) * size, (row + 4) * size, size, size);
      }
    }
    el("pairing-panel").hidden = false;
    await refreshPairingStatus();
  } catch (error) {
    status.textContent = error.message || "Could not pair this Mac.";
  } finally {
    el("pair").disabled = false;
  }
};

async function refreshPairingStatus() {
  if (!onMacBridge) return;
  const result = await pairingStatus();
  if (!result) return;
  el("device-status").textContent = result.connected ? "Connected to your iPad." :
    result.relayReady ? "Ready for your iPad." : "";
}

showSettingsControl();
macAvailable().then(info => {
  mac = info;
  connectionChanged();
  if (mac) resumeMacHost(mac.publicUrl).catch(() => {});
  if (onMacBridge && new URLSearchParams(location.search).has("host")) el("show-settings").onclick();
});
async function reconnectPeer() {
  if (peerConnecting || peer && !peer.closed) return;
  peerConnecting = true;
  try {
    peer = await connectSavedMac(connectionChanged);
    if (peer) connectionChanged();
  } catch {
    peer = null;
  } finally {
    peerConnecting = false;
  }
}
reconnectPeer();
if (onMacBridge) {
  refreshPairingStatus();
  setInterval(refreshPairingStatus, 2200);
}
if (!onMacBridge) setInterval(reconnectPeer, 12000);
