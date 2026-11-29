# FieldLog 実装プラン2: 区域3階層・区域の選択と表示・所属の自動判定

## Context

プラン1で建物と部屋のモデルができた後に、区域(会衆エリア ＞ 大区域 ＞ 小区域)を導入する。設計は `docs/architecture.md` の §3.5・§3.8・§3.9・§4-9・§5 で確定している。これが終わると次ができるようになる。

- アプリを開いたら区域を選び、その区域の境界線と訪問先だけが表示される
- 訪問先を置くと、どの小区域に入るかがサーバーで自動判定される。小区域の外には置けない
- 区域の作成・修正・削除をサーバーが受け付ける(管理者だけ)。はみ出し・重なりの判定、全訪問先の所属の判定し直し、未所属の扱いを含む

**前提**: プラン1(`fieldlog-plan1-buildings-units.md`)が完了していること。
**このプランに含めないもの(プラン3: `fieldlog-plan3-area-editor.md`)**: 管理者が地図上で境界を描く・直す編集画面、未割り当てエリアの塗り表示、未所属の訪問先の管理画面での表示。

## 暫定措置(プラン3で解消)

1. **区域の初期データ**: 編集画面はまだないので、テスト用の区域は管理者がスプレッドシートの areas シートに手で入力する(長方形の4頂点の JSON 程度)。入力の書式は手順7に示す。手入力した行はサーバーの検証を通らないため、形として正しいことは入力する人が責任を持つ。
2. **区域変更の API**: サーバー側(`submitChange` の territory / area / subarea 系)はこのプランで完成させる。ただし呼び出す画面はプラン3で作る。プラン2での動作確認は、GAS エディタから呼ぶテスト用の関数で行い、確認後に削除する(手順7)。

## 実装手順

### 1. `src/server/config.js`
- シート名 `AREAS` と、その列定義・ヘッダーを追加する(§3.8: id, level, parent_id, name, sort_order, path, active, updated_at)
- `LEVEL` enum(territory / area / subarea)を追加する
- `CHANGE_TYPE` に次の7種を追加する: territory.update、area.create / update / delete、subarea.create / update / delete
- 上限値を追加: `AREA_MAX` 100、`SUBAREA_MAX` 500、`AREA_NAME_MAX_LEN` 30、`VERTEX_MAX` 500、`VERTEX_MIN` 3、判定の誤差許容 `GEO_EPS` 1e-9
- Script Properties のキー `ADMIN_EMAILS` を追加する

### 2. `src/server/service.js`(純粋関数)
- 図形の計算:
  - `bbox_(path)`: 外接矩形を求める
  - `pointInPolygon_(lat, lng, path)`: 点が多角形の中にあるか。境界線の上は「内側」とする
  - `segmentsCross_(a, b, c, d)`: 2本の線分が交差するか。端点が接するだけなら交差としない
  - `isSimplePolygon_(path)`: 辺同士が交差していないか(自己交差の判定)
  - `polygonWithin_(child, parent)`: 子が親の中に収まっているか
  - `polygonsOverlap_(a, b)`: 2つの区域が重なっているか。辺や頂点を共有して接するだけなら重なりとしない
  - どれも外接矩形で先に絞り込む
- `findAreaFor_(lat, lng, areas)`: 大区域 → 小区域の順に判定し、`{ areaId, subareaId }` を返す。どの小区域にも入らなければ null
- `validateAreaChangeInput_(input)`: type ごとに許すキーを決め、名前・並び順・path の形(頂点数、数値、自己交差なし)を検査する
- `checkAreaConstraints_(change, areas)`: 子が親からはみ出していないか、同じ親の区域同士が重なっていないか、親を変えても子を含み続けるかを検査する。違反なら理由を返す
- `isAdmin_(email, adminList)`: メールアドレスが空でなく、管理者一覧に含まれるか
- `validateChangeInput_` を、区域系の type なら `validateAreaChangeInput_` に振り分けるよう変える

### 3. `src/server/repository.js`
- 新規 `readAreas_()`: 一括読み込みし、path を JSON から変換する。壊れた行は除外する
- 新規 `getAdminEmails_()`: `ADMIN_EMAILS` を読み、カンマで区切った一覧にする
- `submitChange_(change, email, hooks)` を、区域の変更にも対応させる(hooks は api が `serviceHooks_()` で束ねた service の判定関数)。ロック内で次を順に行う
  1. 同じ request_id の変更があれば、その結果を返す
  2. 現在の区域を読み、`hooks.checkArea` で包含・重なりを判定する
  3. changes に1行追記する(`status=applied`、`reviewed_by=admin`)
  4. areas に反映する。大区域を削除するときは、配下の小区域もまとめて無効にする
  5. 作成・削除・境界の変更なら `hooks.assignAll` で全建物の area_id・subarea_id を判定し直し、I〜J列を `setValues` 1回で書く。どの小区域にも入らなくなった建物は両方を空にする(未所属)
  6. `{ area, reassigned: { moved, unassigned } }` を返す
- 判定関数は、依存方向を守るため api から引数として渡す(§2 の注記どおり)
- 建物の作成と移動では、ロック内で最新の区域を読み `hooks.findArea` で判定した areaId・subareaId を I・J列に書く(外なら OUT_OF_AREA)
- `setup()`: areas シートがなければ追加する(プラン1で作った「足りないシートだけ追加」の仕組みを使う)

### 4. `src/server/api.js`
- 公開関数: `getAreas()` と `getAreaDetail({ areaId })` を追加し、暫定の `getBuildings()` は削除する
  - `getAreas()`: 全区域の名前・並び順・外接矩形を返す(境界の頂点は含めない)
  - `getAreaDetail()`: 次を返す
    - 会衆エリアと全大区域の境界
    - 指定した大区域の小区域の境界
    - その大区域に所属する建物(部屋込み)。未所属の建物は含めない
- `submitChange`:
  - 区域系の type: `isAdmin_` で管理者か確認し、違えば `FORBIDDEN` を返す
  - 建物の作成と座標の変更: `findAreaFor_` で所属を判定し、null なら `OUT_OF_AREA` を返す
- `errorCode_` / `userMessage_` に `OUT_OF_AREA` と `FORBIDDEN` を追加する
- `getBootstrap_()`: 管理者フラグ(画面の出し分け用)と区域の上限値を返す

### 5. `src/server/main.js`
- 管理者フラグをテンプレートに注入する

### 6. クライアント(`src/client/`)
- `js_area.html`(新規):
  - 画面上部の区域チップ(「大区域名 › 小区域名」)
  - 区域選択シート(大区域 → 小区域 または「全体」)。区域名は textContent で表示する
  - 選んだ区域を localStorage に記憶する。記憶した区域が消えていたら、選択シートを出し直す
  - 区域に合わせて地図を寄せる(`fitBounds`)
- `js_map.html`:
  - `initMap` の後は `getAreas` を呼び、続けて `getAreaDetail` を呼ぶ流れにする(`loadMarkers` を置き換える)
  - 境界線を描く。会衆エリアは最も太い線、選択中の大区域は太い実線、小区域は細い線で、選択中の小区域は薄く塗る。すべて `clickable:false`
  - 選んだ小区域(「全体」なら大区域)の建物だけを表示する
  - 大区域を切り替えたときだけ通信し、地図は作り直さない
- `js_building.html`:
  - 「ここに決定」の時点で、読み込み済みの小区域で判定し、外なら警告する
  - `OUT_OF_AREA` のメッセージを表示する
  - 別の区域に入った場合は「〇〇区域に登録されました」と知らせ、今の表示から外す
- `index.html` / `styles.html`: 区域チップと選択シートを追加する

### 7. テスト用の区域と、区域 API の確認
- **areas シートへの手入力の書式**: 1行目に会衆エリア、2〜3行目に大区域、4行目以降に小区域を入れる
  - 会衆エリアの例: `level=territory`、`parent_id` は空、`path=[[34.07,131.80],[34.07,131.83],[34.05,131.83],[34.05,131.80]]`
  - 大区域の `parent_id` は会衆エリアの id、小区域の `parent_id` は大区域の id
  - 座標は今の地図中心(34.0595, 131.8166)の周辺で作る
- **区域 API の確認**: GAS エディタから `submitChange` を呼ぶ一時的な関数 `devTestAreaChanges` で、次を確認する
  - 作成 / 修正 / 削除ができる
  - はみ出しと重なりが拒否される
  - 判定し直しと未所属の件数が合っている
  - 管理者でない場合に拒否される(`ADMIN_EMAILS` から自分を一時的に外して確認する)
  - 確認したら関数を削除し、push 前に存在しないことを確認する(末尾 `_` のない関数はクライアントから呼べてしまうため)

### 8. レビューと反映(gas-build スキルの手順)
- `/review-gate` を実行し、Critical / High の指摘をすべて解消する
- `clasp push`
- **ユーザーの手動操作**:
  1. Script Properties の `ADMIN_EMAILS` に自分のメールアドレスを登録する
  2. `setup()` を再実行する(areas シートが追加される)
  3. テスト用の区域を手入力する
  4. デプロイを新しいバージョンに更新する
  5. 実機で確認する

## 検証(実機・スマホ)

1. 初回起動で区域選択シートが出る → 大区域と小区域を選ぶと、境界線が描かれ、地図がその区域に寄る
2. 再起動すると前回の区域で開く。チップから「全体」に切り替えると、大区域の建物がすべて出る
3. 小区域の中に建物を置く → 保存され、その小区域に表示される。未割り当ての部分や会衆エリアの外に置く → 警告が出て、サーバーも `OUT_OF_AREA` で拒否する
4. 選択中とは別の小区域に置く → 「〇〇区域に登録されました」と出て、今の表示から外れる
5. Google マップ標準の店舗やランドマークが表示されたままになっている
6. 区域 API(テスト用関数で確認): 小区域の削除で建物が未所属になり、一般画面から消える。境界を広げ直すと戻る。はみ出し・重なりは `CONSTRAINT` になる。管理者以外は `FORBIDDEN` になる
7. 区域名に `<b>x</b>` や `=1+1` を入れても、画面では文字のまま表示され、シートでも数式として解釈されない

