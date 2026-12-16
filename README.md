# Board Lens

Board Lens puts a Stockfish move arrow over a local camera view. Start the camera and keep all four board corners visible. The controls fade away and tapping the view brings them back.

The same view recognizes standard physical boards and the current light and dark Duolingo pieces. No Duolingo account or connection is required. For a tilted or partly cropped board, open Camera settings and mark the four corners. This manual alignment works best with a steady camera.

Board Lens can start from the initial layout or a game already in progress. For a midgame start, it waits for the position to stabilize and uses the side selected under **Set position**. It tracks turns and legal moves after that. If the position requires earlier castling or en passant rights, enter the full FEN.

## Mac engine

Run the helper alongside the existing **Local Next Chess Move** project on a Mac:

```sh
python3 -m pip install --user -r mac-requirements.txt
python3 -B mac_bridge.py --public-url https://trbos.github.io/board-lens/
```

It serves the application at http://127.0.0.1:8785/ and connects to native Stockfish automatically there. Use `--analyzer` to supply a different path to the existing analyzer's `server.py`. The helper listens on loopback.

On the published site in Chrome on the same Mac, use **Connect this Mac** in Camera settings once and allow loopback access if Chrome asks. The browser checks the existing permission on subsequent visits.

For the first visit on an iPad, open http://127.0.0.1:8785/?host=1 on the Mac and choose **Pair an iPad or phone**. Scan the private link with the iPad Camera app. The iPad remembers the Mac and reconnects while the native helper is running. The two devices exchange end-to-end encrypted chess positions and moves through [EMQX](https://www.emqx.com/en/mqtt/public-mqtt5-broker). The camera processes frames on the capturing device. Browser Stockfish is available when the Mac is offline.

## GitHub Pages

Publish the project root from the default branch in the repository's Pages settings. This is a static site and requires no build or server on GitHub Pages.

## Components

- [Chess.js](https://github.com/jhlywa/chess.js) parses positions and generates legal moves.
- [ONNX Runtime Web](https://onnxruntime.ai/docs/get-started/with-javascript/web.html) runs the physical-board models in a browser worker. Those pretrained models are loaded from a pinned [Let-It-Chessify release tree](https://github.com/shivanshbtr/Let-It-Chessify-apk/tree/914d6f83cfaf76c2657965c83b96f3d9572ed65c/android/app/src/main/assets/models).
- [Stockfish.js](https://github.com/nmrugg/stockfish.js) supplies the browser engine under GPL-3.0. The Mac helper reuses the existing native engine.
- [MQTT.js](https://github.com/mqttjs/MQTT.js) and [Eclipse Paho](https://eclipse.dev/paho/) move the encrypted pairing messages. The QR code generator is by [Kazuhiko Arase](https://github.com/kazuhikoarase/qrcode-generator).
