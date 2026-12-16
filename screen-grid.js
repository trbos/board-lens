function edgeStrength(frame, axis) {
  const {pixels, left, top, width, height} = frame;
  const vertical = axis === "x";
  const begin = vertical ? left : top;
  const length = vertical ? width : height;
  const otherBegin = vertical ? top : left;
  const otherLength = vertical ? height : width;
  const data = pixels.data;
  const colors = (a, b) => {
    const index = (vertical ? 640 * b + a : 640 * a + b) * 4;
    return data[index] * 0.3 + data[index + 1] * 0.6 + data[index + 2] * 0.1;
  };
  const strengths = new Float32Array(length);
  for (let i = 2; i < length - 2; i += 1) {
    let sum = 0;
    for (let sample = 1; sample < 30; sample += 1) {
      const point = otherBegin + Math.floor(otherLength * sample / 30);
      sum += Math.min(28, Math.abs(colors(begin + i - 1, point) - colors(begin + i + 1, point)));
    }
    strengths[i] = sum / 29;
  }
  return strengths;
}

function lineCandidates(strengths) {
  const samples = Array.from(strengths).sort((a, b) => a - b);
  const floor = Math.max(0.65, samples[Math.floor(samples.length * 0.65)]);
  const prominent = Array.from({length: strengths.length - 4}, (_, i) => i + 2)
    .filter(i => strengths[i] > floor && strengths[i] >= strengths[i - 1] && strengths[i] >= strengths[i + 1])
    .sort((a, b) => strengths[b] - strengths[a]).slice(0, 72);
  const candidates = [];
  for (const first of prominent) {
    for (const last of prominent) {
      const step = (last - first) / 6;
      const start = first - step;
      const end = last + step;
      if (step < 16 || start < -3 || end > strengths.length + 3) continue;
      let score = 0;
      let hit = 0;
      for (let line = 0; line < 7; line += 1) {
        const i = Math.round(first + line * step);
        const strength = Math.max(strengths[i], strengths[i - 1], strengths[i + 1]);
        score += Math.min(9, strength);
        if (strength > floor) hit += 1;
      }
      if (hit >= 6) candidates.push({start, end, score: score + hit * 2});
    }
  }
  const distinct = [];
  for (const candidate of candidates.sort((a, b) => b.score - a.score)) {
    if (distinct.some(previous => Math.abs(previous.start - candidate.start) < 5 &&
        Math.abs(previous.end - candidate.end) < 5)) continue;
    distinct.push(candidate);
    if (distinct.length >= 12) break;
  }
  return distinct;
}

function checkerScore(frame, col, row) {
  const parity = [[], []];
  const width = (col.end - col.start) / 8, height = (row.end - row.start) / 8;
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      const points = [];
      for (const dy of [0.12, 0.88]) for (const dx of [0.12, 0.88]) {
        const px = Math.round(frame.left + col.start + (x + dx) * width);
        const py = Math.round(frame.top + row.start + (y + dy) * height);
        const index = (py * 640 + px) * 4;
        const pixels = frame.pixels.data;
        points.push(pixels[index] * 0.3 + pixels[index + 1] * 0.6 + pixels[index + 2] * 0.1);
      }
      points.sort((a,b) => a-b);
      parity[(x + y) % 2].push((points[1] + points[2]) / 2);
    }
  }
  const medians = parity.map(samples => samples.sort((a,b) => a-b)[16]);
  const contrast = Math.abs(medians[0] - medians[1]);
  if (contrast < 5) return 0;
  const errors = parity.map((samples, index) => samples.reduce((sum, value) => sum +
    Math.min(1.4, Math.abs(value - medians[index]) / contrast), 0));
  return 80 - (errors[0] + errors[1]) * 2;
}

export function screenGrids(frame) {
  const widths = lineCandidates(edgeStrength(frame, "x"));
  const heights = lineCandidates(edgeStrength(frame, "y"));
  const candidates = [];
  for (const row of heights) {
    for (const col of widths) {
      const aspect = (col.end - col.start) / (row.end - row.start);
      if (aspect < 0.77 || aspect > 1.29) continue;
      const pattern = checkerScore(frame, col, row);
      if (pattern < 36) continue;
      const x1 = col.start / frame.width, x2 = col.end / frame.width;
      const y1 = row.start / frame.height, y2 = row.end / frame.height;
      candidates.push({corners: [[x1,y1], [x2,y1], [x2,y2], [x1,y2]],
        score: 2 * pattern + row.score + col.score - Math.abs(Math.log(aspect)) * 35});
    }
  }
  return candidates.sort((a,b) => b.score - a.score).slice(0, 6).map(entry => entry.corners);
}
