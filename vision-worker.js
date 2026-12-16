import * as ort from "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/ort.wasm.min.mjs";
import {boardCorners, cameraIndex, orderedCorners, projection} from "./geometry.js";
import {describeTiles, classifyDuolingo, templateDistance, tileBackground} from "./templates.js";
import references from "./duolingo-model.js";
import {screenGrids} from "./screen-grid.js";

const runtime = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/";
const assets = "https://raw.githubusercontent.com/shivanshbtr/Let-It-Chessify-apk/" +
  "914d6f83cfaf76c2657965c83b96f3d9572ed65c/android/app/src/main/assets/models/";
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = runtime;
const inputSize = 640;
const frame = new OffscreenCanvas(inputSize, inputSize);
const frameContext = frame.getContext("2d", {willReadFrequently: true});
const crop = new OffscreenCanvas(64, 64);
const cropContext = crop.getContext("2d", {willReadFrequently: true});
const models = new Map();
const startLayout = "rnbqkbnrpppppppp" + ".".repeat(32) + "PPPPPPPPRNBQKBNR";
const labels = ".KQRBNPkqrbnp";
let physicalProfile = null;
let previousPhysicalCorners = null;

function model(filename) {
  if (!models.has(filename)) {
    models.set(filename, ort.InferenceSession.create(assets + filename, {
      executionProviders: ["wasm"], graphOptimizationLevel: "all",
    }).catch(error => {
      models.delete(filename);
      throw error;
    }));
  }
  return models.get(filename);
}

async function run(session, tensor) {
  const outputs = await session.run({[session.inputNames[0]]: tensor});
  return outputs[session.outputNames[0]];
}

function prepare(bitmap) {
  const scale = inputSize / Math.max(bitmap.width, bitmap.height);
  const width = Math.round(bitmap.width * scale);
  const height = Math.round(bitmap.height * scale);
  const left = Math.floor((inputSize - width) / 2);
  const top = Math.floor((inputSize - height) / 2);
  frameContext.fillStyle = "#727272";
  frameContext.fillRect(0, 0, inputSize, inputSize);
  frameContext.drawImage(bitmap, left, top, width, height);
  bitmap.close();
  const pixels = frameContext.getImageData(0, 0, inputSize, inputSize);
  return {pixels, left, top, width, height};
}

function detectorInput(pixels) {
  const plane = inputSize * inputSize;
  const data = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i += 1) {
    data[i] = pixels.data[i * 4] / 255;
    data[plane + i] = pixels.data[i * 4 + 1] / 255;
    data[plane * 2 + i] = pixels.data[i * 4 + 2] / 255;
  }
  return new ort.Tensor("float32", data, [1, 3, inputSize, inputSize]);
}

function normalize(x, y, frameInfo) {
  return [(x - frameInfo.left) / frameInfo.width, (y - frameInfo.top) / frameInfo.height];
}

function detectedCorners(output, frameInfo) {
  const {data, dims} = output;
  const count = dims[2];
  let best = -1;
  let score = 0.42;
  for (let index = 0; index < count; index += 1) {
    if (data[4 * count + index] > score) {
      score = data[4 * count + index];
      best = index;
    }
  }
  if (best < 0) return null;
  const points = Array.from({length: 4}, (_, corner) => {
    const offset = (5 + corner * 3) * count + best;
    return normalize(data[offset], data[offset + count], frameInfo);
  });
  return orderedCorners(points.every(point => point.every(v => v > -0.05 && v < 1.05)) ? points : null);
}

function overlap(a, b) {
  const width = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
  const height = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
  const shared = width * height;
  return shared / (a.area + b.area - shared);
}

function detections(output) {
  const {data, dims} = output;
  const count = dims[2];
  const candidates = [];
  for (let i = 0; i < count; i += 1) {
    const score = data[count * 4 + i];
    if (score < 0.28) continue;
    const x = data[i], y = data[count + i], w = data[count * 2 + i], h = data[count * 3 + i];
    candidates.push({score, x, y,
      x1: x - w / 2, y1: y - h / 2, x2: x + w / 2, y2: y + h / 2, area: w * h});
  }
  const accepted = [];
  for (const candidate of candidates.sort((a, b) => b.score - a.score)) {
    if (!accepted.some(other => overlap(candidate, other) > 0.62)) {
      accepted.push(candidate);
    }
  }
  return accepted;
}

function assignSquares(pieces, frameInfo, corners) {
  const inverse = projection(corners, boardCorners);
  if (!inverse) return [];
  const used = new Set();
  const output = [];
  for (const piece of pieces) {
    const [col, row] = inverse(...normalize(piece.x, piece.y, frameInfo));
    if (col < 0 || col >= 8 || row < 0 || row >= 8 || !Number.isFinite(col + row)) continue;
    const square = Math.floor(row) * 8 + Math.floor(col);
    if (used.has(square)) continue;
    used.add(square);
    output.push({...piece, square});
  }
  return output;
}

function startingGrid(pieces, frameInfo) {
  if (pieces.length < 31 || pieces.length > 38) return null;
  const ordered = [...pieces.slice(0, 32)].sort((a,b) => a.y - b.y);
  if (ordered.length !== 32 || ordered[16].y - ordered[15].y < frameInfo.height * .17) return null;
  const quad = [0, 24].flatMap(start => {
    const row = ordered.slice(start, start + 8).sort((a,b) => a.x - b.x);
    const [left, right] = [row[0], row[7]];
    return [left, right].map(piece => normalize(piece.x, piece.y, frameInfo));
  });
  [quad[2], quad[3]] = [quad[3], quad[2]];
  const extrapolate = projection([[.5,.5], [7.5,.5], [7.5,7.5], [.5,7.5]], quad);
  return extrapolate && orderedCorners(boardCorners.map(point => extrapolate(...point)));
}

function startingCoverage(pieces) {
  return pieces.filter(piece => piece.square < 16 || piece.square >= 48).length;
}

function boardUniformity(backgrounds) {
  const pairs = [[], []];
  backgrounds.forEach((value, n) => pairs[(n % 8 + Math.floor(n / 8)) % 2].push(value));
  const medians = pairs.map(group => group.sort((a,b) => a-b)[16]);
  const contrast = Math.abs(medians[0] - medians[1]);
  if (contrast < .04) return 0;
  const error = pairs.reduce((sum, group, index) => sum +
    group.reduce((distance, value) => distance + Math.min(1, Math.abs(value - medians[index]) / contrast), 0), 0);
  return 64 - error;
}

function cornerScore(frameInfo, corners) {
  const transform = projection(boardCorners, corners);
  if (!transform) return 0;
  const backgrounds = Array.from({length: 64}, (_, index) =>
    tileBackground(frameInfo, transform, index % 8, Math.floor(index / 8)));
  return boardUniformity(backgrounds);
}

function refineBoard(frameInfo, initial) {
  let best = initial;
  let score = cornerScore(frameInfo, initial);
  for (const amount of [.018, .009, .0045]) {
    for (let corner = 0; corner < 4; corner += 1) {
      for (const axis of [0, 1]) {
        for (const direction of [-1, 1]) {
          const adjusted = best.map((point, index) => index === corner
            ? point.map((value, i) => i === axis ? value + direction * amount : value)
            : point);
          const next = cornerScore(frameInfo, adjusted);
          if (next > score) { score = next; best = adjusted; }
        }
      }
    }
  }
  return best;
}

function physicalLayout(frameInfo, manual, pose, detected) {
  if (manual) return {corners: manual, pieces: assignSquares(detected, frameInfo, manual)};
  const starting = startingGrid(detected, frameInfo);
  const refined = starting ? refineBoard(frameInfo, starting) : null;
  const choices = [pose, refined, previousPhysicalCorners].filter(Boolean).map(corners => {
    const pieces = assignSquares(detected, frameInfo, corners);
    const strength = cornerScore(frameInfo, corners);
    return {corners, pieces, score: pieces.length + 0.6 * strength};
  });
  const best = choices.sort((a,b) => b.score - a.score)[0] ?? null;
  if (best) previousPhysicalCorners = best.corners;
  return best;
}

function setPhysicalProfile(frameInfo, tiles, pieces) {
  if (pieces.length !== 32 || startingCoverage(pieces) !== 32 ||
      boardUniformity(tiles.map(tile => tile.background)) < 31) return false;
  const light = [0, 0];
  const pixels = frameInfo.pixels.data;
  for (const piece of pieces) {
    const index = (Math.round(piece.y) * 640 + Math.round(piece.x)) * 4;
    light[piece.square < 16 ? 0 : 1] += pixels[index] + pixels[index + 1] + pixels[index + 2];
  }
  const rotation = light[0] > light[1] ? 2 : 0;
  physicalProfile = Object.fromEntries([...labels.slice(1)].map(label => [label, []]));
  for (let index = 0; index < 64; index += 1) {
    const label = startLayout[index];
    if (label === ".") continue;
    const {energy, embedding} = tiles[cameraIndex(index, rotation)];
    physicalProfile[label].push([energy, embedding]);
  }
  return rotation;
}

function assignPieceProbabilities(squares, physical, tiles) {
  if (!physicalProfile || physical.length < 2) return;
  for (const {square} of physical) {
    const old = squares[square];
    const distances = [...labels.slice(1)].map(label =>
      Math.min(...physicalProfile[label].map(reference => templateDistance(tiles[square], reference))));
    const best = Math.min(...distances);
    const weights = distances.map(distance => Math.exp((best - distance) / 3));
    const total = weights.reduce((sum, value) => sum + value, 0);
    const trusted = best < 19 ? .88 : .45;
    squares[square] = [old[0], ...weights.map((weight, index) =>
      trusted * (1 - old[0]) * weight / total + (1 - trusted) * old[index + 1])];
  }
}

function equalizeBrightness(rgb) {
  const value = new Uint8Array(4096);
  for (let i = 0; i < value.length; i += 1) {
    value[i] = Math.max(rgb[4 * i], rgb[4 * i + 1], rgb[4 * i + 2]);
  }
  const maps = Array.from({length: 16}, (_, index) => {
    const [col, row] = [(index % 4) * 16, Math.floor(index / 4) * 16];
    const histogram = new Uint16Array(256);
    for (let y = row; y < row + 16; y += 1) {
      for (let x = col; x < col + 16; x += 1) histogram[value[y * 64 + x]] += 1;
    }
    let excess = 0;
    for (let level = 0; level < 256; level += 1) {
      excess += Math.max(0, histogram[level] - 2);
      histogram[level] = Math.min(2, histogram[level]);
    }
    const stride = Math.max(1, Math.floor(256 / Math.max(1, excess)));
    for (let level = 0; level < 256 && excess > 0; level += stride, excess -= 1) histogram[level] += 1;
    let sum = 0;
    return histogram.map(amount => (sum += amount) * 255 / 256);
  });
  return value.map((amount, index) => {
    const x = Math.max(0, (index % 64) / 16 - 0.5);
    const y = Math.max(0, Math.floor(index / 64) / 16 - 0.5);
    const [col, row] = [Math.floor(x), Math.floor(y)];
    const [right, below] = [Math.min(col + 1, 3), Math.min(row + 1, 3)];
    const topMix = maps[row * 4 + col][amount] * (1 - x + col) + maps[row * 4 + right][amount] * (x - col);
    const bottomMix = maps[below * 4 + col][amount] * (1 - x + col) + maps[below * 4 + right][amount] * (x - col);
    return topMix * (1 - y + row) + bottomMix * (y - row);
  });
}

function classifyInput(pieces) {
  const data = new Float32Array(pieces.length * 4096);
  pieces.forEach(({x1, x2, y1, y2}, index) => {
    cropContext.fillStyle = "#727272";
    cropContext.fillRect(0, 0, 64, 64);
    cropContext.drawImage(frame, x1, y1, x2 - x1, y2 - y1, 0, 0, 64, 64);
    const rgb = cropContext.getImageData(0, 0, 64, 64).data;
    const brightness = equalizeBrightness(rgb);
    for (let pixel = 0; pixel < brightness.length; pixel += 1) {
      const r = rgb[pixel * 4], g = rgb[pixel * 4 + 1], b = rgb[pixel * 4 + 2];
      const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
      const adjusted = luminance * brightness[pixel] / Math.max(1, r, g, b);
      data[index * 4096 + pixel] = adjusted / 127.5 - 1;
    }
  });
  return new ort.Tensor("float32", data, [pieces.length, 1, 64, 64]);
}

function digitalBoard(frameInfo, candidates) {
  for (const corners of candidates) {
    const transform = projection(boardCorners, corners);
    if (!transform) continue;
    const squares = classifyDuolingo(describeTiles(frameInfo, transform), references);
    if (squares) return {corners, squares};
  }
  return null;
}

async function analyze({bitmap, manual}) {
  const frameInfo = prepare(bitmap);
  const digital = digitalBoard(frameInfo, manual ? [manual] : screenGrids(frameInfo));
  if (digital) return digital;
  let input;
  let corners = manual;
  if (!corners) {
    input = detectorInput(frameInfo.pixels);
    corners = detectedCorners(await run(await model("corner_detector.onnx"), input), frameInfo);
  }
  if (corners && !manual) {
    const atAngle = digitalBoard(frameInfo, [corners]);
    if (atAngle) return atAngle;
  }
  input ??= detectorInput(frameInfo.pixels);
  const detected = detections(await run(await model("piece_detector.onnx"), input));
  const layout = physicalLayout(frameInfo, manual, corners, detected);
  if (!layout) return {corners: null};
  ({corners} = layout);
  const {pieces} = layout;
  const squares = Array.from({length: 64}, () => [0.97, ...Array(12).fill(0.0025)]);
  if (pieces.length) {
    const transform = projection(boardCorners, corners);
    const tiles = describeTiles(frameInfo, transform);
    const rotation = !physicalProfile && setPhysicalProfile(frameInfo, tiles, pieces);
    if (rotation !== false) {
      for (let index = 0; index < 64; index += 1) {
        const label = startLayout[index];
        if (label === ".") continue;
        const square = cameraIndex(index, rotation);
        squares[square] = Array(13).fill(0.0025);
        squares[square][labels.indexOf(label)] = 0.97;
      }
      return {corners, squares};
    }
    const classifier = await model("physical_classifier.onnx");
    const {data, dims} = await run(classifier, classifyInput(pieces));
    if (dims.at(-1) !== 12 || data.length !== pieces.length * 12) throw new Error("Unexpected piece model output.");
    pieces.forEach(({score, square}, index) => {
      const values = data.slice(12 * index, 12 * (index + 1));
      const max = Math.max(...values);
      const weights = values.map(value => Math.exp(value - max));
      const total = weights.reduce((sum, value) => sum + value, 0);
      const occupied = Math.min(0.98, Math.sqrt(score));
      squares[square] = [1 - occupied, ...weights.map(weight => weight * occupied / total)];
    });
    assignPieceProbabilities(squares, pieces, tiles);
  }
  return {corners, squares};
}

self.onmessage = async ({data}) => {
  try {
    self.postMessage({id: data.id, ...await analyze(data)});
  } catch (error) {
    self.postMessage({id: data.id, error: error.message || "Board recognition failed."});
  }
};
