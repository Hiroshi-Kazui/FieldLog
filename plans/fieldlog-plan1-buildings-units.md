# FieldLog 実装プラン1: 建物と部屋のモデル(集合住宅対応)

## Context

2026-11-29 に要件を見直し、集合住宅に対応する設計を `docs/architecture.md`(正典)と `docs/territory-visit-map-plan.md` に確定した。実装は3つのプランに分ける。本プランはその1つ目で、これが終わると次ができるようになる。

- 一戸建ても集合住宅も「建物の中に部屋がある」形で記録する。記録と訪問拒否は部屋ごとに付ける
- 集合住宅は建物型のマーカーに「会えた部屋数/部屋数」を表示し、フロアごとの部屋一覧から記録する
- 利用者が現場で、建物の追加・修正・削除と、フロア・部屋の追加・修正・削除を行える
- 建物・部屋の変更はすべて changes シートに記録してから反映する(後で承認制に切り替えるための土台)

**このプランに含めないもの**: 区域3階層(プラン2: `fieldlog-plan2-areas.md`)、区域の編集画面と未割り当てエリアの表示(プラン3: `fieldlog-plan3-area-editor.md`)。

## 段階的に進めるための暫定措置(プラン2で解消)

設計書の最終形と食い違う点で、プラン1の間だけ置くもの。

1. **区域による制限をかけない**: 設計上は「建物は小区域の中にだけ置ける」が、区域はまだないので、所属の判定と `OUT_OF_AREA` の拒否は入れない。座標は数値型・有限・緯度経度の範囲内であることだけを検証する。
2. **地図の初期表示**: 今の `CONFIG.MAP.CENTER` と `ZOOM` を使う。
3. **建物の取得**: 設計上は `getAreaDetail` だが、プラン1では暫定の `getBuildings()` で全建物を取得する。プラン2で置き換える。
4. **buildings シートの列**: `area_id` と `subarea_id`(I・J列)は今の段階で作っておき、空のまま使う。プラン2でシートを作り直さずに済むようにするため。
5. **`setup()`**: 足りないシートとヘッダーだけを追加する作りにする。プラン2で areas シートを足すときに、データを壊さず再実行できるようにするため。

## 前提(設計書どおり)

- レイヤーは `entry → api → service → repository` の一方向。GAS の機能(`SpreadsheetApp`・`LockService`・`Session`・`PropertiesService`・`Utilities`)は repository でだけ使う
- 戻り値は `{ ok, data | error }` に統一し、書き込みはすべて `LockService` で排他する
- ユーザー入力(建物名・部屋番号・メモ)は `textContent` / `createElement` でだけ画面に出し、シートに書く前に `neutralizeFormula_` を通す
- 既存のスプレッドシートはテストデータだけなので作り直す(移行はしない)

## 実装手順

### 1. `src/server/config.js`
- シート名を `BUILDINGS` / `UNITS` / `VISITS` / `CHANGES` にする(`MARKERS` は削除)。列定義とヘッダーを architecture.md §3.1〜3.4 のとおりにする。visits のA列は `unit_id`
- enum を追加: `KIND`(house / apartment)、`CHANGE_TYPE`(building.create / update / delete、unit.create / update / delete)、`CHANGE_STATUS`(applied / pending / rejected)
- `CHANGE_MODE: 'immediate'` を追加
- 上限値を追加: `UNIT_MAX` 50、`BUILDING_MAX` 2000、`UNIT_TOTAL_MAX` 10000、`NAME_MAX_LEN` 50、`LABEL_MAX_LEN` 20、`FLOOR_MAX` 99、`DUPLICATE_WARN_M` 15
- ID の形式 `ID_RE` と request_id の形式 `REQUEST_ID_RE` を追加

### 2. `src/server/service.js`(純粋関数)
- 流用: `neutralizeFormula_`、`validateRecordInput_` と `validateRefusalInput_`(markerId を unitId に変え、`ID_RE` で形式も確認する)、`buildVisitRecord_`
- 新規 `validateChangeInput_(input)`:
  - type ごとに許すキーを決め、それ以外のキーがあれば拒否する
  - 次を検査する: 型、文字列の長さ、floor が整数で範囲内か、部屋の数、kind、座標(Number・有限・範囲内)、request_id の形式
- 新規 `buildChangePayload_(input)`: 名前と部屋番号をトリムして長さを詰め、数式を無害化し、座標を小数6桁に丸める
- 新規 `joinBuildingsUnits_(buildings, units)`: 有効な建物に、有効な部屋を入れて組み合わせる

### 3. `src/server/repository.js`
- 流用: `getProps_`、`getMapsApiKey_`、`getActiveUserEmail_`、`getSpreadsheet_`、`getSheet_`、`withLock_`
- `findMarkerRow_` を `findRowById_(sh, idCol, id)` に一般化する
- 新規 `readBuildings_()` / `readUnits_()`: どちらも `getValues` で一括読み込みする
- 新規 `newId_(prefix)`: `Utilities.getUuid()` の先頭8桁を使う
- 新規 `submitChange_(change, email)`: ロック内で次を順に行う
  1. 同じ request_id の変更がすでにあれば、その結果を返す(重複送信の防止)
  2. 整合性を確認する: 対象が存在して有効か、kind の制約、同じ建物内で部屋番号が重複しないか、件数の上限、一戸建ての唯一の部屋は削除できないこと
  3. changes に1行追記する(`status=applied`、`reviewed_by=auto`)
  4. buildings / units に反映する。追加は `setValues` でまとめて書き、修正と削除は該当行だけを更新する。削除は active を FALSE にするだけ
  5. 反映後の建物(部屋込み)を返す
- 部屋の連番は、論理削除済みの部屋も含めた最大値+1 にして、番号を再利用しない
- 変更: `appendVisitAndSetStatus_` を部屋が対象の `appendVisitAndSetUnitStatus_` に、`setDoNotVisit_` を `setUnitDoNotVisit_` に変える
- `setup()`: スプレッドシートがなければ作る。あれば、足りないシートとヘッダーだけを追加する

### 4. `src/server/api.js`
- 公開関数は4つ: `getBuildings()`(暫定)、`submitChange(input)`、`recordVisit(input)`、`setVisitRefusal(input)`。`getMarkers` は削除する
- `errorCode_` / `userMessage_`: `BUILDING_NOT_FOUND`、`UNIT_NOT_FOUND`、`DUPLICATE_LABEL`、`LIMIT_EXCEEDED`、`CONSTRAINT` を追加し、`MARKER_NOT_FOUND` は削除する
- `getBootstrap_()`: 上限値・`KIND`・`DUPLICATE_WARN_M` も返す

### 5. `src/server/main.js`
- `getBootstrap_()` から受け取った設定をテンプレートに注入する(数行の追加)

### 6. クライアント(`src/client/`)
- `index.html`: 次の部品を追加する
  - 「＋ 訪問先を追加」ボタン
  - 画面中央の十字と、位置決め中の案内帯
  - 部屋一覧シート
  - 建物エディタのシート
  - `js_building` の読み込み
- `styles.html`: 十字、建物型マーカーの補助、フロアの見出し、エディタの見た目を追加する
- `js_map.html`:
  - 一戸建ては今の丸のまま(`markerIcon` / `markerLabel` / `hitIcon` を流用)
  - 集合住宅は四角い建物型の SVG にし、中に「会えた部屋数/有効な部屋数」を表示する。全部屋が記録済みなら緑、それ以外はグレー
  - `refreshMarker` を、建物ごとに見た目を作り直す `refreshBuilding(building)` に変える
- `js_modal.html`:
  - 一戸建て: 今の記録シートをそのまま使う
  - 集合住宅: フロアごとの部屋一覧を出し、部屋をタップすると記録シートを開く。保存したら一覧に戻る
  - 「編集」ボタンを置き、押すと建物エディタを開く
  - 初回ヒントの文言を「丸」から「マーカー」に直す
- `js_building.html`(新規):
  - 位置決めモード: 十字を合わせて「ここに決定」を押す。現在地への移動は、位置情報が取れるときだけ表示する
  - 15m 以内に既存の建物があれば警告する(2点間の距離の計算)
  - エディタ: 名称、一戸建て／集合住宅、フロアごとの部屋番号の入力、「このフロアに部屋を追加」「フロアを追加」
  - 編集で行えること: 名称の変更、位置の移動、種別の変更、部屋の修正・削除、建物の削除(`confirm` で確認)
  - request_id は操作を始めたときに作り、再送では同じものを使う

### 7. レビューと反映(gas-build スキルの手順)
- `/review-gate` を実行し、Critical / High の指摘をすべて解消する
- `clasp push`
- **ユーザーの手動操作**:
  1. Script Properties の `SPREADSHEET_ID` を削除する
  2. `setup()` を実行する(新しいスプレッドシートが作られる)
  3. デプロイを新しいバージョンに更新する
  4. 実機で確認する

## 検証(実機・スマホ)

1. 一戸建てを追加 → 丸いマーカーが出る → 「会えた」で緑の◯になる。訪問拒否を切り替えると赤い縁と×になる
2. 集合住宅を追加し、1階に2部屋、「フロアを追加」で2階に2部屋を作る → 建物型マーカーに「0/4」が出る
3. 部屋一覧から1部屋を「会えた」にする → 一覧に戻り、マーカーが「1/4」になる。全部屋を記録すると緑になる
4. 同じ建物で同じ部屋番号を入れる → 重複のエラーが出る。51部屋目を足す → 上限のエラーが出る
5. 建物名を変える、位置を動かす、部屋を削除する、建物を削除する → それぞれ地図に反映される。changes シートに `applied` の行が増える
6. 建物名に `=1+1` を入れる → シートで文字列のまま保存される。`<b>x</b>` を入れる → 画面に文字として表示される
7. 機内モードにして保存し、戻してから再送する → 建物が二重にできない(request_id による重複防止)
8. 2〜3人で同時に記録する → visits の記録が欠けない(排他制御の確認)
