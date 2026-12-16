const types = ".KQRBNPkqrbnp";
const resolution = 16;
const dimensions = 64;
let random = 12907257;
const weights = Array.from({length: dimensions}, () => Int8Array.from({length: resolution ** 2}, () => {
  random ^= random << 13;
  random ^= random >>> 17;
  random ^= random << 5;
  return random & 1 ? 1 : -1;
}));

function luminance(frame, u, v) {
  const px = Math.min(639, Math.max(0, Math.round(frame.left + frame.width * u)));
  const py = Math.min(639, Math.max(0, Math.round(frame.top + frame.height * v)));
  const offset = (py * 640 + px) * 4;
  const rgba = frame.pixels.data;
  return (0.299 * rgba[offset] + 0.587 * rgba[offset + 1] + 0.114 * rgba[offset + 2]) / 255;
}

export function tileBackground(frame, transform, file, rank) {
  const corners = [0.12, 0.88].flatMap(x => [0.12, 0.88].map(y =>
    luminance(frame, ...transform(file + x, rank + y))));
  corners.sort((a, b) => a - b);
  return (corners[1] + corners[2]) / 2;
}

export function describeTiles(frame, transform) {
  const sample = (x, y) => luminance(frame, ...transform(x, y));
  return Array.from({length: 64}, (_, index) => {
    const file = index % 8;
    const rank = Math.floor(index / 8);
    const background = tileBackground(frame, transform, file, rank);
    const shape = [];
    for (let y = 0; y < resolution; y += 1) {
      for (let x = 0; x < resolution; x += 1) {
        const delta = sample(file + 0.08 + (x + 0.5) * 0.84 / resolution,
          rank + 0.08 + (y + 0.5) * 0.84 / resolution) - background;
        shape.push(Math.round(delta * 100));
      }
    }
    const energy = Math.sqrt(shape.reduce((sum, value) => sum + value * value, 0) / shape.length);
    const norm = Math.max(5, energy) * 4;
    const embedding = weights.map(row => {
      let sum = 0;
      for (let i = 0; i < shape.length; i += 1) sum += row[i] * shape[i];
      return Math.round(sum / norm);
    });
    return {embedding, energy, background};
  });
}

export function templateDistance(tile, [energy, embedding]) {
  let sum = 0;
  for (let i = 0; i < dimensions; i += 1) {
    const difference = tile.embedding[i] - embedding[i];
    sum += difference * difference;
  }
  return sum / dimensions + 7 * Math.abs(Math.log(Math.max(4, tile.energy) / Math.max(4, energy)));
}

export function classifyDuolingo(tiles, references) {
  let occupied = 0;
  let recognized = 0;
  const squares = tiles.map(tile => {
    if (tile.energy < 3.1) {
      return [0.975, ...Array(12).fill(0.025 / 12)];
    }
    const distances = [...types].slice(1).map(type =>
      Math.min(...references[type].map(reference => templateDistance(tile, reference))));
    const best = Math.min(...distances);
    if (tile.energy >= 5) {
      occupied += 1;
      if (best < 14) recognized += 1;
    }
    if (best > 25 && tile.energy < 10) return [0.975, ...Array(12).fill(0.025 / 12)];
    const likelihood = distances.map(value => Math.exp((best - value) / 2));
    const total = likelihood.reduce((sum, value) => sum + value, 0);
    const empty = Math.max(0.015, Math.min(0.9, (7 - tile.energy) / 9));
    return [empty, ...likelihood.map(value => value * (1 - empty) / total)];
  });
  const kings = [1, 7].every(index => squares.filter(square => square[index] >= 0.5).length === 1);
  return kings && recognized >= Math.ceil(occupied * 0.7) ? squares : null;
}
