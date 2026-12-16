import {Chess, validateFen} from "https://cdn.jsdelivr.net/npm/chess.js@1.4.0/dist/esm/chess.js";
import {cameraIndex} from "./geometry.js";

export {Chess, validateFen};

// Background followed by the physical classifier's label order.
export const labels = ".KQRBNPkqrbnp";
const rotations = [0, 1, 2, 3];

export function placement(fen) {
  return fen.split(" ")[0].replaceAll("/", "").replace(/[1-8]/g, size => ".".repeat(Number(size)));
}

const probability = (squares, piece, index, rotation) =>
  squares[cameraIndex(index, rotation)][labels.indexOf(piece)];

function compare(squares, pieces, rotation) {
  let evidence = 0;
  let matches = 0;
  for (let index = 0; index < 64; index += 1) {
    const square = squares[cameraIndex(index, rotation)];
    const expected = square[labels.indexOf(pieces[index])];
    evidence += Math.log(0.025 + expected);
    if (expected >= Math.max(...square) - 0.001) matches += 1;
  }
  return {evidence, matches, rotation};
}

export function interpret(chess, squares, preferredRotation) {
  const currentFen = chess.fen();
  const current = placement(currentFen);
  const orientations = (preferredRotation === null ? rotations : [preferredRotation])
    .map(rotation => compare(squares, current, rotation)).sort((a, b) => b.evidence - a.evidence);
  const baseline = orientations[0];
  if (baseline.matches < 49) return {kind: "unmatched", rotation: baseline.rotation};
  const rotation = baseline.rotation;
  const moves = chess.moves({verbose: true}).map(move => {
    const after = placement(move.after);
    let improvement = 0;
    let visible = true;
    for (let index = 0; index < 64; index += 1) {
      if (after[index] === current[index]) continue;
      const proposed = probability(squares, after[index], index, rotation);
      const previous = probability(squares, current[index], index, rotation);
      improvement += Math.log((0.025 + proposed) / (0.025 + previous));
      if (proposed < 0.29 || proposed < previous * 1.35) visible = false;
    }
    return {move, improvement, visible};
  }).filter(candidate => candidate.visible).sort((a, b) => b.improvement - a.improvement);
  const top = moves[0];
  if (top?.improvement >= 3.2 && top.improvement - (moves[1]?.improvement ?? 0) >= 1.1 &&
      compare(squares, placement(top.move.after), rotation).matches >= 54) {
    return {kind: "move", move: top.move, rotation};
  }
  if (baseline.matches >= 56 && (!top || top.improvement < 1.6)) return {kind: "same", rotation};
  return {kind: "unmatched", rotation};
}

export function cameraFen(squares, rotation, turn) {
  const ranks = Array.from({length: 8}, (_, rank) => {
    const pieces = Array.from({length: 8}, (_, file) => {
      const square = squares[cameraIndex(rank * 8 + file, rotation)];
      return labels[square.indexOf(Math.max(...square))];
    }).join("");
    return pieces.replace(/\.+/g, space => String(space.length));
  });
  return ranks.join("/") + " " + turn + " - - 0 1";
}

const startFen = new Chess().fen();

export function openingPosition(squares, turn, rotation, fixedOrientation = false) {
  if (squares.filter(square => Math.max(...square) < 0.55).length > 4) return null;
  const orientations = fixedOrientation ? [rotation] : [rotation, ...rotations.filter(item => item !== rotation)];
  for (const candidate of orientations) {
    const fen = cameraFen(squares, candidate, turn);
    if (placement(fen) === placement(startFen)) return {fen: startFen, rotation: candidate};
    if (!validateFen(fen).ok) continue;
    const game = new Chess(fen);
    const pieces = game.board().flat().filter(Boolean);
    if (pieces.length > 32 || ["w", "b"].some(color =>
      pieces.filter(piece => piece.color === color && piece.type === "p").length > 8)) continue;
    const oppositeKing = pieces.find(piece => piece.color !== turn && piece.type === "k");
    if (!oppositeKing || game.isAttacked(oppositeKing.square, turn)) continue;
    return {fen, rotation: candidate};
  }
  return null;
}
