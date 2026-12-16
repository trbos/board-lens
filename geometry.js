export const boardCorners = [[0, 0], [8, 0], [8, 8], [0, 8]];

export function orderedCorners(points) {
  if (!points || points.length !== 4 || points.some(point => !point.every(Number.isFinite))) return null;
  const center = points.reduce(([x, y], [px, py]) => [x + px / 4, y + py / 4], [0, 0]);
  const sorted = [...points].sort((a, b) => Math.atan2(a[1] - center[1], a[0] - center[0]) -
    Math.atan2(b[1] - center[1], b[0] - center[0]));
  const area = sorted.reduce((sum, [x, y], index) => {
    const [nextX, nextY] = sorted[(index + 1) % 4];
    return sum + x * nextY - y * nextX;
  }, 0) / 2;
  if (area < 0.025) return null;
  const start = sorted.reduce((best, point, index) => point[0] + point[1] <
    sorted[best][0] + sorted[best][1] ? index : best, 0);
  return sorted.slice(start).concat(sorted.slice(0, start));
}

export function projection(source, destination) {
  const rows = source.flatMap(([x, y], index) => {
    const [u, v] = destination[index];
    return [[x, y, 1, 0, 0, 0, -u * x, -u * y, u],
      [0, 0, 0, x, y, 1, -v * x, -v * y, v]];
  });
  for (let col = 0; col < 8; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < 8; row += 1) {
      if (Math.abs(rows[row][col]) > Math.abs(rows[pivot][col])) pivot = row;
    }
    if (Math.abs(rows[pivot][col]) < 1e-9) return null;
    [rows[pivot], rows[col]] = [rows[col], rows[pivot]];
    const divisor = rows[col][col];
    for (let field = col; field < 9; field += 1) rows[col][field] /= divisor;
    rows.forEach((row, index) => {
      if (index === col) return;
      const factor = row[col];
      for (let field = col; field < 9; field += 1) row[field] -= factor * rows[col][field];
    });
  }
  const [a, b, c, d, e, f, g, h] = rows.map(row => row[8]);
  return (x, y) => {
    const scale = g * x + h * y + 1;
    return [(a * x + b * y + c) / scale, (d * x + e * y + f) / scale];
  };
}

export function rotate(x, y, rotation, extent = 8) {
  for (let turn = 0; turn < rotation; turn += 1) [x, y] = [extent - y, x];
  return [x, y];
}

export function cameraIndex(index, rotation) {
  const [x, y] = rotate(index % 8, Math.floor(index / 8), rotation, 7);
  return y * 8 + x;
}

export function squareOrigin(square, rotation) {
  const col = square.charCodeAt(0) - 97;
  const row = 8 - Number(square[1]);
  return rotate(col, row, rotation, 7);
}
