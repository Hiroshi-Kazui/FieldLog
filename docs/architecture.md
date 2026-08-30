# FieldLog アーキテクチャ設計書

対象: `docs/territory-visit-map-plan.md` のフェーズ1(プロトタイプ)
ステータス: ハーネス構築時に策定。実装はこの文書に従う。変更する場合は本文書を先に更新する。

---

## 1. 設計原則

1. **レイヤーの一方向依存**: `entry → api → service → repository` の順にのみ依存する。逆流・飛び越し禁止(entry から repository を直接呼ばない)。
2. **副作用の局所化**: `SpreadsheetApp` / `LockService` / `Session` / `PropertiesService` に触れてよいのは repository 層のみ。service 層は純粋関数(入力→出力のみ)にする。テスト容易性と GAS 依存の分離のため。
3. **秘密情報をコードに書かない**: Maps API キーは `PropertiesService.getScriptProperties()` に格納し、`doGet` のテンプレート評価でクライアントに注入する。リポジトリには一切コミットしない。
4. **統一レスポンスエンベロープ**: サーバー関数は必ず `{ ok: true, data }` または `{ ok: false, error: { code, message } }` を返す。クライアントは `withSuccessHandler` / `withFailureHandler` の両方を常に設定する。
5. **書き込みは必ずロック**: visits への追記は `LockService.getScriptLock()` で排他。ロック取得失敗はエンベロープでエラー返却し、クライアントでリトライ導線を出す。
6. **モバイルファースト**: UI はスマホ縦持ち・片手操作を第一級市民とする。PC は「動けばよい」。

---

## 2. モジュール構成

clasp の `rootDir` は `src/`。ディレクトリはそのままGAS上のファイル名プレフィックスになる。

```
src/
├── appsscript.json          # webapp.access は必ず認証必須設定(§4)
│
│  ── サーバー(V8 / .js) ──
├── server/
│   ├── main.js              # [entry] doGet のみ。テンプレート評価とAPIキー注入
│   ├── api.js               # [api] google.script.run の受け口。入力検証→service委譲→エンベロープ化
│   ├── service.js           # [service] 業務ロジック(訪問状態の遷移、記録の組み立て)。純粋関数
│   ├── repository.js        # [repository] markers/visits シートの読み書き。Lock はここで取る
│   └── config.js            # [config] シート名・列定義・状態enum・地図初期位置などの定数
│
│  ── クライアント(HtmlService include パターン) ──
└── client/
    ├── index.html           # シェル。<?!= include('client/styles') ?> 等で合成
    ├── styles.html          # <style> レスポンシブ/ボトムシート
    ├── js_api.html          # google.script.run ラッパー(Promise化・タイムアウト・共通エラー処理)
    ├── js_map.html          # 地図初期化・マーカー描画・状態別色分け
    └── js_modal.html        # ボトムシート型記録入力モーダル
```

### 各層の責務と禁止事項

| 層 | 責務 | 禁止 |
|---|---|---|
| entry (`main.js`) | doGet、テンプレート合成、APIキー注入 | 業務ロジック、シートアクセス |
| api (`api.js`) | 公開関数の定義、入力検証、例外→エンベロープ変換 | シート直接アクセス、業務判断 |
| service (`service.js`) | 検証済み入力に対する業務ロジック | GASグローバル(SpreadsheetApp等)の使用 |
| repository (`repository.js`) | シートI/O、Lock、`Session.getActiveUser()` | 業務判断、レスポンス整形 |
| config (`config.js`) | 定数・enum の一元管理 | ロジック |

---

## 3. データ設計

### markers シート(訪問先マスタ)

| 列 | 名前 | 型 | 備考 |
|---|---|---|---|
| A | id | string | 一意。手動採番でも可(M001形式) |
| B | name | string | 表示名 |
| C | lat | number | 緯度 |
| D | lng | number | 経度 |
| E | status | enum | `not_visited` / `met`(会えた) / `vacant`(空き家)。config.js の enum と一致 |
| F | do_not_visit | boolean | 訪問拒否フラグ(TRUE/FALSE)。status と独立して管理(会えた家でも別途フラグ可) |

### visits シート(訪問記録・追記専用)

| 列 | 名前 | 型 | 備考 |
|---|---|---|---|
| A | marker_id | string | markers.id への参照 |
| B | timestamp | Date | サーバー側で `new Date()`(クライアント時刻を信用しない) |
| C | recorded_by | string | `Session.getActiveUser().getEmail()`。実行=デプロイ者本人＋個人Gアカウント利用者では空になる(フェーズ1は空を許容・計画書§6) |
| D | result | enum | `met`(会えた) / `vacant`(空き家)。config.js に定義して一元管理 |
| E | memo | string | 自由記述。**クライアント表示時は必ず textContent で扱う(XSS)** |

- visits は追記専用(append-only)。更新・削除はフェーズ1では作らない。
- marker の status 更新（`met`/`vacant` への遷移）は記録の保存に付随して repository 内で同一ロック内に行う。
- `do_not_visit` フラグのトグルは status とは独立した更新。visits への追記は伴わず、markers 行を同一ロック内で更新する。

---

## 4. セキュリティ既定値(非交渉)

1. Webアプリのアクセス設定は **Googleログイン必須**。「全員(匿名含む)」は禁止。実行ユーザーは「自分(デプロイした本人)」とし、シートは開発者アカウントの権限で読み書きする(利用者へのシート直接共有は不要)。マニフェスト値は `ANYONE`(=ログイン必須。匿名の `ANYONE_ANONYMOUS` とは別物)。本設定の帰結として、他ドメイン(個人Gアカウント)利用者の `recorded_by` は空になる(フェーズ1は許容・計画書§6)。
2. Maps API キー: Script Properties 格納 + Google Cloud 側で HTTP リファラ制限(`https://script.google.com/*` と WebアプリURL)。
3. すべての入力(marker_id, result, memo)はサーバー側 `api.js` で検証する。クライアント側検証はUX目的のみ。
4. memo 等ユーザー入力の画面反映は `textContent` / エスケープ経由のみ。`innerHTML` への流し込み禁止。
5. 個人情報(訪問記録)を含むため、ログ(`console.log` / Logger)に記録内容・メールアドレスを出さない。

---

## 5. クライアント設計の要点

- **通信の体感速度**: `google.script.run` は往復1〜3秒かかる。全ての通信に (a) 実行中インジケータ、(b) 失敗時のリトライ導線、(c) 二重送信防止(ボタン disabled)を必ず付ける。
- **ボトムシートモーダル**: 画面下部から出現、下スワイプ/背景タップで閉じる。入力要素は画面下半分に収め、親指で完結させる。
- **マーカー色分け**: 状態→色は config 由来の1箇所で定義。色だけに頼らず形/ラベルでも区別(色覚多様性対応)。
- **初期ロード**: 地図初期化 → `getMarkers` の1回呼び出しで全マーカー取得(マーカー毎のAPI呼び出し禁止。読み込みは `getValues()` 一括)。
- **リトライの冪等性**: `google.script.run` のタイムアウト後に再送すると visits に同一「会えた」が重複追記され得る(冪等キーなし)。フェーズ1は低頻度のため許容。頻発するなら client 生成の request_id 列導入を検討する。

---

## 6. 性能・クォータの前提

- シート読み書きは必ず範囲一括(`getValues` / `appendRow` / `setValues`)。セル単位ループ禁止。
- GAS 実行時間上限(6分)・同時実行数(30)を考慮し、サーバー関数は1呼び出し=1目的の小さな単位に保つ。
- 70名規模ではスプレッドシートで十分。Firestore 移行はフェーズ2以降の判断(計画書§4.2)。

---

## 7. 開発・デプロイフロー

```
ローカル編集 → /review-gate(4レビュー通過) → clasp push → テストデプロイ → 実機確認
```

- 手動操作が必要な箇所(clasp login、デプロイ権限承認、アクセス設定確定)は計画書§5.4 の通り。Claude はこれらを代行できないため、必要になったらユーザーに具体的な手順を提示して依頼する。
