# 読み取り精度テスト

- `gen_flyers.py`: 架空のチラシ画像（`images/`）と正解（`truth/`）を作る。`python3 tools/eval/gen_flyers.py`（リポジトリ直下で実行、Pillow と Noto CJK フォントが必要）
- `PROMPT_flyer.txt`: アプリと同じ指示文（チラシモード、今日=2026-12-09）。AI Studio で Gemini に貼って使う
- `out/`: 読み取り結果の JSON。現在入っているのは **2026-12-09 に Claude で読んだ結果**（Gemini ではない）
- `score.mjs`: `node tools/eval/score.mjs` で採点（アプリ本体の解析処理を通してから正解と比較）
