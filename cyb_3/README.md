# くるみチャットボット

Webサイト埋め込み用チャットボットをGUIで作成・保存し、設置用ソースを出力するChrome拡張機能（仕様書 `ChattyBotter_spec_v1.0.md` 準拠）。

## 使い方（開発者モード）

1. Chromeで `chrome://extensions` を開き、「デベロッパー モード」をオンにする。
2. 「パッケージ化されていない拡張機能を読み込む」で `extension/` フォルダを選ぶ。
3. ツールバーのくるみチャットボットアイコンから管理画面（専用タブ）を開く。

ビルド工程・外部依存はありません（プレーンJavaScript / ES Modules）。

## 構成

| パス | 役割 |
| --- | --- |
| `extension/manifest.json` | Manifest V3（権限は `storage` のみ） |
| `extension/background.js` | アイコン操作で管理画面を開く |
| `extension/editor.html / .css / .js` | 一覧・ボット編集・出力画面 |
| `extension/preview.html / .js` | プレビュー（設定JSONをpostMessageで受信） |
| `extension/shared/runtime.js` | 会話ランタイム。プレビューと埋め込みソースで共通の原本 |
| `extension/shared/model.js` | データモデル・上限値・インポート検証 |
| `extension/shared/validation.js` | フロー・設定の検証（エラー／警告） |
| `extension/shared/exporter.js` | 編集データ→CONFIG→埋め込みHTML／デモHTML |
| `extension/shared/storage.js` | `chrome.storage.local` 保存・revision検査・編集ロック |
| `tests/` | 自動テスト・ブラウザE2E |

## テスト

```
npm test                         # 単体テスト（Node.js 22）
node tests/e2e.mjs               # Chromeでの画面操作E2E（編集→出力→出力ソースの動作）
node tests/e2e-extension.mjs     # 拡張機能として読み込んだ状態の確認（storage・CSP）
node tests/contrast-audit.mjs    # 管理画面の文字色と背景色のコントラスト比を全画面で計測（4.5未満があれば失敗）
```

E2Eは `C:/Program Files/Google/Chrome/Application/chrome.exe` を使います（環境変数 `CHROME` で変更可）。

## 注意

- 埋め込みソース内の回答文・設定は公開情報です。秘密情報・個人情報・顧客情報は入力しないでください。
- 生成物は人間による確認（実サイトでの全分岐・表示確認）を前提としています。
