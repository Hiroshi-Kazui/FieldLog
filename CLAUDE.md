# FieldLog — 区域訪問記録マップ

GAS Webアプリ + Maps JavaScript API + Google スプレッドシートで、区域内の訪問先を地図表示し、訪問記録をスマホから入力・保存するツール。約70名で利用。

## 正典ドキュメント(実装前に必ず読む)

| ファイル | 役割 |
|---|---|
| `docs/territory-visit-map-plan.md` | 要件の正典。スコープ(§3.1)・非機能要件(§4)・未決定事項(§6) |
| `docs/architecture.md` | アーキテクチャの正典。レイヤー構成・データ設計・セキュリティ既定値 |

計画書と実装が矛盾したら、勝手に解決せずユーザーに報告する。未決定事項(§6)を実装で勝手に確定しない(仮置きする場合は明示的に「仮」と報告する)。

## アーキテクチャ規約(要点)

- レイヤーは `entry → api → service → repository` の一方向依存。詳細は `docs/architecture.md` §2
- `SpreadsheetApp` / `LockService` / `Session` / `PropertiesService` は repository 層(`src/server/repository.js`)のみ
- サーバー関数の戻り値は `{ ok, data | error }` エンベロープ統一
- visits シートへの書き込みは必ず `LockService` 排他
- Maps API キーは Script Properties 管理。コード・リポジトリに書かない

## セキュリティ非交渉事項

1. Webアプリのアクセスは **Googleログイン必須**。「全員(匿名含む)」設定のコード・提案は書かない
2. ユーザー入力を `innerHTML` に流し込まない(`textContent` / エスケープ経由のみ)
3. サーバー側入力検証を省略しない
4. ログに訪問記録の内容・メールアドレスを出力しない

## 開発ワークフロー

1. 実装・変更を行う
2. **`/review-gate` を実行**(コード・セキュリティ・要件・ユーザビリティの4レビュー)。src/ 配下に意味のある変更を加えたら必ず実施
3. Critical / High の指摘をすべて解消してから `clasp push`
4. 動作確認はテストデプロイ + 実機(スマホ)

### 手動操作(Claude は代行不可 — ユーザーに依頼する)

- `clasp login` の OAuth 認証
- GAS デプロイ時の権限承認ダイアログ
- デプロイ設定「アクセスできるユーザー」の確定
- Google Cloud 側の API キー発行・リファラ制限・予算アラート設定

## エージェント

| エージェント | 用途 |
|---|---|
| `gas-architect` | 新機能の設計・構造変更時に事前相談。architecture.md との整合を守る |
| `gas-code-reviewer` | GAS/JS コード品質レビュー |
| `gas-security-reviewer` | アクセス制御・XSS・秘密情報・個人情報のレビュー |
| `requirements-reviewer` | 計画書の要件充足・スコープ逸脱のレビュー |
| `usability-reviewer` | スマホUX最適化のレビュー |

設計判断を伴う実装(新モジュール追加、レイヤー変更、データ構造変更)の前には `gas-architect` に設計させてから着手する。

## ハーネス構成(.claude/)

Anthropic 推奨の3層構成。指針は本 CLAUDE.md と docs、専門判断は agents、機械的強制は hooks が担う。

| 層 | 実体 | 役割 |
|---|---|---|
| 指針 | `CLAUDE.md` / `docs/` | 規約・アーキテクチャ・要件の正典 |
| 専門役割 | `.claude/agents/*` | 設計・4観点レビュー(read-only) |
| 強制 | `.claude/settings.json` + `.claude/hooks/*.js` | セキュリティ非交渉の機械チェック |
| ワークフロー | `.claude/commands/*` + `.claude/skills/*` | 決定論的な多段手順(`/review-gate`, `gas-build`) |

### hooks(Node製・jq非依存、`settings.json` で配線)

- `guard-writes.js` (PreToolUse Write|Edit): **ブロック** — APIキーのコード直書き / `appsscript.json` の匿名アクセス
- `warn-client-xss.js` (PostToolUse Write|Edit): **助言** — `src/client/*.html` の `innerHTML`/`<?!=` 検出
- `remind-clasp-push.js` (PreToolUse Bash|PowerShell): **助言** — `clasp push` 前に `/review-gate` を促す

hooks は permissions モードに依らず発火する。強制チェックの追加・変更はこの層で行う。

### skills

- `gas-build` (`.claude/skills/gas-build/`): 実装反映ワークフロー。src/ 変更を `/review-gate` 通過 → `clasp push` → 手動デプロイ手順(STEP5-7)の引き継ぎまで一手順で流す。「ビルドして」「反映して」等で起動。

実装そのものは Anthropic の simplicity-first に従いメインループが行う(逐次依存の単一ビルドのため、専用の実装エージェントは置かない)。
