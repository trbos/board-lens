# Board Lens

Board Lens puts a Stockfish move arrow over a local camera view. Start the camera and keep all four board corners visible. The controls fade away and tapping the view brings them back.

The same view recognizes standard physical boards and the current light and dark Duolingo pieces. No Duolingo account or connection is required. For a tilted or partly cropped board, open Camera settings and mark the four corners. This manual alignment works best with a steady camera.

Starting from the initial layout tracks turns, castling, promotions, and captures through observed legal moves. A camera cannot tell whose turn it is or recover earlier moves from a single frame. Midgame detection assumes the selected side is to move and omits castling and en passant rights. Use **Set position** to review or enter the full FEN and choose the correct turn.

## Mac engine

Run the helper alongside the existing **Local Next Chess Move** project on a Mac:

```sh
python3 -B mac_bridge.py --public-url https://trbos.github.io/board-lens/
```

It serves the application at http://127.0.0.1:8785/ and connects to native Stockfish automatically there. Use `--analyzer` to supply a different path to the existing analyzer's `server.py`. The helper listens on loopback.

On the published site in Chrome on the same Mac, use **Connect this Mac** in Camera settings once and allow loopback access if Chrome asks. The browser checks the existing permission on subsequent visits.

To use the phone camera with the Mac engine, open http://127.0.0.1:8785/?host=1 on the Mac and choose **Pair a phone**. Open the private pairing link on your phone and leave the Mac tab open. The phone remembers the pairing. This uses PeerJS for signaling and WebRTC for positions and moves. Camera frames stay on the capturing device. The browser has its own Stockfish Worker when the Mac is unavailable.

## GitHub Pages

Publish the project root from the default branch in the repository's Pages settings. This is a static site and requires no build or server on GitHub Pages.

## Components

- [Chess.js](https://github.com/jhlywa/chess.js) parses positions and generates legal moves.
- [ONNX Runtime Web](https://onnxruntime.ai/docs/get-started/with-javascript/web.html) runs the physical-board models in a browser worker. Those pretrained models are loaded from a pinned [Let-It-Chessify release tree](https://github.com/shivanshbtr/Let-It-Chessify-apk/tree/914d6f83cfaf76c2657965c83b96f3d9572ed65c/android/app/src/main/assets/models).
- [Stockfish.js](https://github.com/nmrugg/stockfish.js) supplies the browser engine under GPL-3.0. The Mac helper reuses the existing native engine.
- [PeerJS](https://github.com/peers/peerjs) provides WebRTC signaling for optional phone pairing.
