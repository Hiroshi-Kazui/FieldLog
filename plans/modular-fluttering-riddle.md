# FieldLog フェーズ1 実装プラン

## Context

区域訪問記録マップ（GAS Webアプリ）のフェーズ1プロトタイプを実装する。設計は
`docs/architecture.md`（正典）で確定済み、要件は `docs/territory-visit-map-plan.md`
§3.1・§6（2026-08-30 確定）で確定済み。本プランはその忠実な実行手順であり、新規の
設計判断は含まない。手動セットアップ（Google Cloud・clasp login・予算アラート）は完了済み。

**ゴール**: スマホから、区域内の訪問先を地図で見て、「会えた」記録＋メモを保存でき、
「訪問拒否」の家をフラグで区別できる、実際に動くアプリ（初期データは手入力5〜10件）。

**スコープ外**（フェーズ2）: 履歴一覧、エリア切替、アプリ上でのマーカー追加/ジオコーディング、集計ビュー。

## 前提・確定事項

- レイヤー一方向依存 `entry → api → service → repository`（architecture.md §1）
- `SpreadsheetApp`/`LockService`/`Session`/`PropertiesService` は repository 層のみ
- サーバー戻り値は `{ ok, data | error }` エンベロープ統一
- visits 書き込みは `LockService` 排他、追記専用
- Maps API キーは Script Properties（`MAPS_API_KEY`）管理、コードに書かない
- アクセスは Google ログイン必須（デプロイ設定は手動、STEP6）
- **要ユーザー入力**: 地図初期中心 `MAP_CENTER`(lat,lng) と `MAP_ZOOM` — 実装開始時に受領

## データモデル（architecture.md §3）

- **markers**: `id, name, lat, lng, status(not_visited|met), do_not_visit(boolean)`
- **visits**（追記専用）: `marker_id, timestamp(サーバーnew Date()), recorded_by(email), result(met), memo`
- `status` の `met` 遷移は「会えた記録保存」に付随（同一ロック内）
- `do_not_visit` トグルは status と独立、markers 行更新のみ（visits 追記なし）

## 実装手順

### 0. GASプロジェクト作成（手動操作は伴わない）
- `clasp create --type standalone --title FieldLog --rootDir src`
- 生成される `.clasp.json` は gitignore 済みで問題なし。`src/appsscript.json` は下記で上書き。

### 1. サーバー層（`src/server/`）— config → repository → service → api → main の順

- **`config.js`**: シート名（`markers`/`visits`）、列インデックス定義、
  `STATUS`(`not_visited`/`met`)・`RESULT`(`met`) enum、`MAP_CENTER`/`MAP_ZOOM`、
  Script Property キー名（`MAPS_API_KEY`/`SPREADSHEET_ID`）、マーカー色/アイコン定義。
- **`repository.js`**: `SPREADSHEET_ID` を Script Properties から解決してシートを開く。
  - `readMarkers()`: markers 全行を `getValues()` 一括取得 → オブジェクト配列
  - `appendVisitAndMarkStatus(markerId, memo, email)`: `LockService.getScriptLock()`
    取得 → visits に appendRow → markers 該当行 status を `met` に setValue → ロック解放
  - `setDoNotVisit(markerId, flag)`: ロック取得 → markers 該当行 `do_not_visit` 更新 → 解放
  - `setup()`: `SpreadsheetApp.create('FieldLog Data')` → markers/visits シートと
    ヘッダー行を作成 → 生成 ID を Script Properties `SPREADSHEET_ID` に保存（STEP5-3 で実行）
- **`service.js`**（純粋関数）: 入力→保存用オブジェクト整形、status 遷移判定。GASグローバル不使用。
- **`api.js`**: 公開関数 `getMarkers()` / `recordVisit({markerId, memo})` /
  `setVisitRefusal({markerId, flag})`。各関数で入力検証（markerId 存在・型、memo 長さ上限、
  flag は boolean）→ service/repository 委譲 → try/catch でエンベロープ化。
- **`main.js`**: `doGet()` のみ。`HtmlService.createTemplateFromFile('client/index')`、
  `MAPS_API_KEY` を Script Properties から読みテンプレートに注入、
  `addMetaTag('viewport', ...)`。業務ロジック・シートアクセスなし。
- **`appsscript.json`**: ログイン必須設定、`executeAs = "USER_DEPLOYING"`、
  `runtimeVersion V8`、`oauthScopes` は最小限。
  ※アクセス設定の最終確定はデプロイ時の手動選択（STEP6）。

### 2. クライアント層（`src/client/`）— HtmlService include パターン

- **`index.html`**: シェル。`<?!= include('client/styles') ?>` 等で styles/js_api/js_map/js_modal
  を合成。Maps JS API の `<script>` は注入された `<?= apiKey ?>` を使う。地図コンテナ + モーダル雛形。
- **`styles.html`**: レスポンシブ、ボトムシート（下部出現・下スワイプ/背景タップで閉じる）、
  ローディングインジケータ、色覚多様性対応（色＋形/ラベル）。
- **`js_api.html`**: `google.script.run` の Promise ラッパー（success/failure 両ハンドラ必須、
  タイムアウト、共通エラー整形）。
- **`js_map.html`**: 地図初期化（`MAP_CENTER`/`MAP_ZOOM`）→ `getMarkers()` 1回で全マーカー描画。
  status×do_not_visit の組み合わせでアイコン決定（未訪問/会えた の色分け＋訪問拒否はアイコン重ね/記号）。
  マーカータップ → モーダル起動。
- **`js_modal.html`**: ボトムシート。「会えた」記録ボタン＋メモ入力、「訪問拒否」トグル。
  送信中はボタン disabled（二重送信防止）、失敗時リトライ導線。保存成功で該当マーカー再描画。
  **memo 等の表示は `textContent` のみ（innerHTML 禁止）**。

### 3. レビュー（プロジェクト必須ワークフロー）
- `/review-gate` を実行（コード・セキュリティ・要件・ユーザビリティの4レビュー並列）
- Critical / High をすべて解消してから push

### 4. 反映
- `clasp push` で GAS に反映（この後は STEP5〜7 の手動操作へ引き継ぎ）

## セキュリティ・チェックリスト（実装中に必ず満たす）

- [ ] アクセス Google ログイン必須（匿名設定コードを書かない）
- [ ] ユーザー入力は `textContent`/エスケープのみ、`innerHTML` 禁止
- [ ] `api.js` で全入力をサーバー側検証
- [ ] visits 書き込みは `LockService` 排他
- [ ] APIキー・スプレッドシートIDは Script Properties、コード/リポジトリに書かない
- [ ] ログに訪問記録内容・メールアドレスを出さない

## 検証（エンドツーエンド）

Claude 側で完結できない手動手順は setup-guide STEP5〜7。Claude 実装後の確認フロー:

1. `clasp push` 成功（ローカル→GAS 反映）
2. **ユーザー手動**（STEP5）: `clasp open` → Script Properties に `MAPS_API_KEY` 登録 →
   `setup` 関数実行（スプレッドシート自動生成＋`SPREADSHEET_ID` 保存）→ markers に5〜10件入力
3. **ユーザー手動**（STEP6）: ウェブアプリ デプロイ（実行=自分、アクセス=Googleアカウント全員）
4. **ユーザー手動**（STEP7）: スマホでURLを開き、地図表示／マーカータップ／「会えた」保存で
   色変化／「訪問拒否」トグルでアイコン変化／2〜3名同時保存で欠落なし（Lock検証）を確認
5. 不具合はスクショで報告 → 修正 → `clasp push`

## 補足

- `setup()` は初回のみ実行の初期化関数。冪等化（既存シートがあれば作らない）を実装。
- clasp v3 系（3.3.0）を使用。`--type standalone` 等のフラグ差異があれば実行時に吸収する。
- プロジェクト側 `plans/` にも本プランを同期する（CLAUDE.md の /plan 規約、プロジェクト側を正）。
