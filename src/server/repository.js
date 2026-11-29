/**
 * [repository] buildings / units / visits / changes シートのI/O。
 * SpreadsheetApp / LockService / Session / PropertiesService / Utilities に触れてよいのはこの層だけ。
 * ロック内でしか正しく判定できない整合性制約(存在・有効性・部屋番号の一意・件数上限・request_id 重複)もここで判定する
 * (データベースの一意制約・外部キー制約と同じ扱い。architecture.md §2)。
 * クライアントからの直接呼び出しを防ぐため、内部関数は名前末尾 `_` を付ける
 * (setup は GAS エディタから実行するため公開のまま)。
 */

function getProps_() {
  return PropertiesService.getScriptProperties();
}

function getMapsApiKey_() {
  return getProps_().getProperty(CONFIG.PROP_KEYS.MAPS_API_KEY) || '';
}

function getActiveUserEmail_() {
  return Session.getActiveUser().getEmail();
}

function getSpreadsheet_() {
  var id = getProps_().getProperty(CONFIG.PROP_KEYS.SPREADSHEET_ID);
  if (!id) throw new Error('SPREADSHEET_ID_MISSING');
  return SpreadsheetApp.openById(id);
}

function getSheet_(name) {
  var sh = getSpreadsheet_().getSheetByName(name);
  if (!sh) throw new Error('SHEET_NOT_FOUND');
  return sh;
}

function getSheetFrom_(ss, name) {
  var sh = ss.getSheetByName(name);
  if (!sh) throw new Error('SHEET_NOT_FOUND');
  return sh;
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(CONFIG.LOCK_TIMEOUT_MS)) throw new Error('LOCK_TIMEOUT');
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

// ---------- 行の読み書きヘルパー ----------

function toBool_(v) {
  return v === true || String(v).toUpperCase() === 'TRUE';
}

/** データ行(2行目以降)を範囲一括で読む。 */
function readRows_(sh, width) {
  var last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, width).getValues();
}

/**
 * 末尾にまとめて追記する(行ごとの appendRow ループを避ける)。
 * getRange はシートの最大行数を超える範囲を指定できないため、足りなければ先に行を足す。
 * 足した行には、文字列として扱う列のテキスト書式をかけ直す(書式が引き継がれるかに依存しない)。
 */
function appendRows_(sh, rows) {
  if (!rows.length) return;
  var start = sh.getLastRow() + 1;
  var max = sh.getMaxRows();
  var need = start + rows.length - 1 - max;
  if (need > 0) {
    sh.insertRowsAfter(max, need);
    (CONFIG.TEXT_COLS[sh.getName()] || []).forEach(function (col) {
      sh.getRange(max + 1, col, need, 1).setNumberFormat('@');
    });
  }
  sh.getRange(start, 1, rows.length, rows[0].length).setValues(rows);
}

/**
 * 表示・比較用に、無害化で付けた先頭の ' を外す(テキスト書式の列では ' が値に残る場合があるため)。
 * 画面には textContent でしか出さないので、外しても数式としては解釈されない。
 */
function unneutralize_(v) {
  return String(v == null ? '' : v).replace(/^'(?=[=+\-@\t\r])/, '');
}

function rowToBuilding_(r, idx) {
  var c = CONFIG.BUILDINGS_COL;
  return {
    row: idx + 2,
    raw: r,
    id: String(r[c.ID - 1]),
    name: unneutralize_(r[c.NAME - 1]),
    kind: String(r[c.KIND - 1] || CONFIG.KIND.HOUSE),
    lat: Number(r[c.LAT - 1]),
    lng: Number(r[c.LNG - 1]),
    active: toBool_(r[c.ACTIVE - 1]),
    areaId: String(r[c.AREA_ID - 1] || ''),
    subareaId: String(r[c.SUBAREA_ID - 1] || ''),
  };
}

function rowToUnit_(r, idx) {
  var c = CONFIG.UNITS_COL;
  return {
    row: idx + 2,
    id: String(r[c.ID - 1]),
    buildingId: String(r[c.BUILDING_ID - 1]),
    floor: Number(r[c.FLOOR - 1]) || 1,
    label: unneutralize_(r[c.LABEL - 1]),
    status: String(r[c.STATUS - 1] || CONFIG.STATUS.NOT_VISITED),
    doNotVisit: toBool_(r[c.DO_NOT_VISIT - 1]),
    active: toBool_(r[c.ACTIVE - 1]),
  };
}

function hasId_(o) {
  return o.id !== '' && o.id !== 'undefined' && o.id !== 'null';
}

function loadBuildings_(sh) {
  return readRows_(sh, CONFIG.BUILDINGS_HEADER.length).map(rowToBuilding_).filter(hasId_);
}

function loadUnits_(sh) {
  return readRows_(sh, CONFIG.UNITS_HEADER.length).map(rowToUnit_).filter(hasId_);
}

function rowToArea_(r, idx) {
  var c = CONFIG.AREAS_COL;
  var path = null;
  try {
    path = JSON.parse(String(r[c.PATH - 1] || ''));
  } catch (e) {
    path = null; // 壊れた境界は無視する(有効な区域として扱わない)
  }
  var okPath = Array.isArray(path) && path.length >= CONFIG.VERTEX_MIN && path.every(function (q) {
    return Array.isArray(q) && typeof q[0] === 'number' && typeof q[1] === 'number' && isFinite(q[0]) && isFinite(q[1]);
  });
  return {
    row: idx + 2,
    id: String(r[c.ID - 1]),
    level: String(r[c.LEVEL - 1] || ''),
    parentId: String(r[c.PARENT_ID - 1] || ''),
    name: unneutralize_(r[c.NAME - 1]),
    sortOrder: Number(r[c.SORT_ORDER - 1]) || 0,
    path: okPath ? path : null,
    active: toBool_(r[c.ACTIVE - 1]),
  };
}

function loadAreas_(sh) {
  return readRows_(sh, CONFIG.AREAS_HEADER.length).map(rowToArea_).filter(hasId_);
}

/** 有効で境界が正しい区域だけ。 */
function liveAreas_(areas) {
  return areas.filter(function (a) { return a.active && a.path; });
}

/** 有効な区域(境界つき)を読む。 */
function readLiveAreas_() {
  return liveAreas_(readAreas_());
}

/** areas 全行(無効を含む)。 */
function readAreas_() {
  return loadAreas_(getSheet_(CONFIG.SHEETS.AREAS));
}

/** Script Properties の管理者メールアドレス一覧(カンマ区切り)。 */
function getAdminEmails_() {
  var v = getProps_().getProperty(CONFIG.PROP_KEYS.ADMIN_EMAILS) || '';
  return v.split(',').map(function (s) { return s.trim(); }).filter(function (s) { return s; });
}

/** buildings 全行(無効を含む)。 */
function readBuildings_() {
  return loadBuildings_(getSheet_(CONFIG.SHEETS.BUILDINGS));
}

/** units 全行(無効を含む)。 */
function readUnits_() {
  return loadUnits_(getSheet_(CONFIG.SHEETS.UNITS));
}

/** prefix + UUID 先頭8桁。既存 id と衝突しないものを返す。 */
function newId_(prefix, usedIds) {
  for (var i = 0; i < 10; i++) {
    var id = prefix + Utilities.getUuid().replace(/-/g, '').slice(0, 8);
    if (!usedIds[id]) return id;
  }
  throw new Error('ID_GENERATION_FAILED');
}

/** 配列から id で探す(repository 内用。service の関数は呼ばない)。 */
function findIn_(list, id) {
  for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
  return null;
}

function idSet_(list) {
  var s = {};
  list.forEach(function (o) { s[o.id] = true; });
  return s;
}

function findActiveBuilding_(buildings, id) {
  for (var i = 0; i < buildings.length; i++) {
    if (buildings[i].id === id && buildings[i].active) return buildings[i];
  }
  return null;
}

function activeUnitsOf_(units, buildingId) {
  return units.filter(function (u) { return u.buildingId === buildingId && u.active; });
}

function countActive_(list) {
  var n = 0;
  list.forEach(function (o) { if (o.active) n++; });
  return n;
}

/** その建物の部屋の連番の最大値(論理削除済みも含め、番号を再利用しない)。 */
function maxUnitSeq_(units, buildingId) {
  var max = 0;
  var prefix = buildingId + '-';
  units.forEach(function (u) {
    if (u.buildingId !== buildingId || u.id.indexOf(prefix) !== 0) return;
    var n = parseInt(u.id.slice(prefix.length), 10);
    if (n > max) max = n;
  });
  return max;
}

function newUnitRow_(id, buildingId, floor, label) {
  return [id, buildingId, floor, label, CONFIG.STATUS.NOT_VISITED, false, true];
}

/**
 * 部屋番号の比較キー。保存時に無害化で付けた先頭の ' は、シートから読み戻すと外れるため、
 * 新しい値(' 付き)と読み戻した値(' なし)をそろえてから比べる。
 */
function labelKey_(label) {
  return unneutralize_(String(label).trim());
}

/** 同じ建物の有効な部屋の部屋番号(比較キー)の集合。exceptUnitId は除外する。 */
function labelSet_(bUnits, exceptUnitId) {
  var s = {};
  bUnits.forEach(function (u) {
    if (u.id === exceptUnitId) return;
    var k = labelKey_(u.label);
    if (k) s[k] = true;
  });
  return s;
}

/**
 * changes から同じ request_id の行を探す(再送の重複防止)。
 * 検索は request_id 列だけを読み、見つかった行だけを読む(changes は追記で増え続けるため)。
 */
function findChangeByRequestId_(shC, requestId) {
  var c = CONFIG.CHANGES_COL;
  var last = shC.getLastRow();
  if (last < 2) return null;
  var ids = shC.getRange(2, c.REQUEST_ID, last - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) {
    if (String(ids[i][0]) !== requestId) continue;
    var r = shC.getRange(i + 2, 1, 1, CONFIG.CHANGES_HEADER.length).getValues()[0];
    return {
      id: String(r[c.ID - 1]),
      type: String(r[c.TYPE - 1]),
      targetId: String(r[c.TARGET_ID - 1]),
      payloadJson: String(r[c.PAYLOAD - 1]),
      status: String(r[c.STATUS - 1]),
    };
  }
  return null;
}

/** 書き込み後の対象建物と、その有効な部屋を読み直す。建物が無効なら building は null。 */
function snapshotBuilding_(shB, shU, buildingId) {
  var b = findActiveBuilding_(loadBuildings_(shB), buildingId);
  return { building: b, units: b ? activeUnitsOf_(loadUnits_(shU), buildingId) : [] };
}

// ---------- 変更要求(建物・部屋)の記録と適用 ----------

/**
 * 変更要求を changes に記録し、buildings / units / areas に適用する。すべて同一ロック内。
 * change = service の buildChange_ の戻り値({ type, requestId, payload, payloadJson })。
 * hooks = service の純粋関数(api から渡す。repository から service を直接呼ばないため):
 *   { isAreaChange, findArea, assignAll, checkArea }
 * 建物の変更は CHANGE_MODE=immediate のため即時適用、区域の変更は管理者のみで常に即時適用(api で権限確認済み)。
 * 建物の所属区域はロック内の最新の区域で判定する(区域の変更と同時に起きても古い境界で判定しない)。
 * 戻り値: { changeId, status, targetId, building, units, reassigned, duplicate }
 */
function submitChange_(change, email, hooks) {
  var isArea = hooks.isAreaChange(change.type);
  // 承認制(approval)はフェーズ2。設定が変わったまま黙って即時適用しないよう止める
  if (!isArea && CONFIG.CHANGE_MODE !== CONFIG.CHANGE_MODES.IMMEDIATE) throw new Error('NOT_SUPPORTED');
  return withLock_(function () {
    var ss = getSpreadsheet_();
    var shB = getSheetFrom_(ss, CONFIG.SHEETS.BUILDINGS);
    var shU = getSheetFrom_(ss, CONFIG.SHEETS.UNITS);
    var shC = getSheetFrom_(ss, CONFIG.SHEETS.CHANGES);
    var shA = getSheetFrom_(ss, CONFIG.SHEETS.AREAS);

    // 1. 同じ request_id は既存の結果を返す(タイムアウト後の再送で二重に作らない)
    var prev = findChangeByRequestId_(shC, change.requestId);
    if (prev) {
      // 同じ request_id で内容が違うものは再送ではない(使い回し)
      if (prev.type !== change.type || prev.payloadJson !== change.payloadJson.replace(/^'/, '')) {
        throw new Error('REQUEST_ID_REUSED');
      }
      var snap0 = isArea ? { building: null, units: [] } : snapshotBuilding_(shB, shU, prev.targetId);
      var area0 = isArea ? liveAreas_(loadAreas_(shA)).filter(function (a) { return a.id === prev.targetId; })[0] || null : null;
      return {
        changeId: prev.id, status: prev.status, targetId: prev.targetId,
        building: snap0.building, units: snap0.units, area: area0, reassigned: null, duplicate: true,
      };
    }

    // 2. 整合性の確認と、書き込み内容の組み立て(検査が全て通るまで書かない)
    var buildings = loadBuildings_(shB);
    var units = loadUnits_(shU);
    var areasAll = loadAreas_(shA);
    var now = new Date();
    var plan = isArea
      ? planAreaChange_(change, areasAll, now, hooks)
      : planChange_(change, buildings, units, now, { areas: liveAreas_(areasAll), hooks: hooks });

    // 3. 変更要求を記録
    var changeId = newId_(CONFIG.ID_PREFIX.CHANGE, {});
    appendRows_(shC, [[
      changeId, change.requestId, change.type, plan.targetId, change.payloadJson,
      CONFIG.CHANGE_STATUS.APPLIED, now, String(email || ''), now,
      isArea ? CONFIG.REVIEWED_BY.ADMIN : CONFIG.REVIEWED_BY.AUTO,
    ]]);

    // 4. 適用
    plan.writes.forEach(function (w) { w(shB, shU, shA); });

    // 5. 区域を作成・削除・境界変更したら、全建物の所属を判定し直す(どの小区域にも入らない建物は未所属=空)
    var reassigned = null;
    if (isArea) {
      reassigned = hooks.needsReassign(change)
        ? reassignAllBuildings_(shB, buildings, liveAreas_(plan.nextAreas), hooks)
        : { moved: 0, unassigned: 0 };
    }

    // 6. 適用後の建物を返す(区域の変更では返さない。クライアントが区域ごと読み直す)
    var snap = isArea ? { building: null, units: [] } : snapshotBuilding_(shB, shU, plan.targetId);
    var area = isArea ? liveAreas_(plan.nextAreas).filter(function (a) { return a.id === plan.targetId; })[0] || null : null;
    return {
      changeId: changeId, status: CONFIG.CHANGE_STATUS.APPLIED, targetId: plan.targetId,
      building: snap.building, units: snap.units, area: area, reassigned: reassigned, duplicate: false,
    };
  });
}

/**
 * 全建物の area_id / subarea_id を判定し直し、I〜J列を1回の setValues で書く。
 * 戻り値: { moved, unassigned }(有効な建物のうち、所属が変わった数・未所属になった数)
 */
function reassignAllBuildings_(shB, buildings, areas, hooks) {
  var BC = CONFIG.BUILDINGS_COL;
  var last = shB.getLastRow();
  if (last < 2) return { moved: 0, unassigned: 0 };
  var live = buildings.filter(function (b) { return b.active; });
  var result = hooks.assignAll(live, areas);
  // 2行目から最終行までの I〜J 列の今の値を下地にし、有効な建物の行だけ差し替えて1回で書く
  var values = shB.getRange(2, BC.AREA_ID, last - 1, 2).getValues();
  var moved = 0, unassigned = 0;
  live.forEach(function (b, i) {
    var r = result[i];
    if (r.areaId !== b.areaId || r.subareaId !== b.subareaId) moved++;
    if (!r.subareaId && b.subareaId) unassigned++;
    values[b.row - 2] = [r.areaId, r.subareaId];
  });
  shB.getRange(2, BC.AREA_ID, values.length, 2).setValues(values);
  return { moved: moved, unassigned: unassigned };
}

/**
 * 区域の変更要求の整合性検査と書き込み手順の組み立て。
 * 戻り値: { targetId, writes: [function(shB, shU, shA)], nextAreas }(nextAreas は適用後の全区域)
 */
function planAreaChange_(change, areasAll, now, hooks) {
  var T = CONFIG.CHANGE_TYPE;
  var L = CONFIG.LEVEL;
  var AC = CONFIG.AREAS_COL;
  var p = change.payload;
  var live = liveAreas_(areasAll);
  var err = hooks.checkArea(change, live);
  if (err) throw new Error(err);

  var writes = [];
  var next = areasAll.map(function (a) { return Object.assign({}, a); });
  var targetId;
  var pathJson = p.path !== undefined ? JSON.stringify(p.path) : null;
  var findLive = function (id, level) {
    return live.filter(function (a) { return a.id === id && a.level === level; })[0] || null;
  };
  var setCells = function (a) {
    writes.push(function (shB, shU, shA) {
      if (p.name !== undefined) shA.getRange(a.row, AC.NAME).setValue(p.name);
      if (p.sortOrder !== undefined) shA.getRange(a.row, AC.SORT_ORDER).setValue(p.sortOrder);
      if (pathJson !== null) shA.getRange(a.row, AC.PATH).setValue(pathJson);
      shA.getRange(a.row, AC.UPDATED_AT).setValue(now);
    });
    var n = findIn_(next, a.id);
    if (p.name !== undefined) n.name = p.name;
    if (p.sortOrder !== undefined) n.sortOrder = p.sortOrder;
    if (p.path !== undefined) n.path = p.path;
  };
  var appendArea = function (level, parentId) {
    var id = newId_(CONFIG.ID_PREFIX.AREA, idSet_(areasAll));
    var row = [id, level, parentId, p.name || '', p.sortOrder || 0, pathJson, true, now];
    writes.push(function (shB, shU, shA) { appendRows_(shA, [row]); });
    next.push({ id: id, level: level, parentId: parentId, name: p.name || '', sortOrder: p.sortOrder || 0, path: p.path, active: true });
    return id;
  };
  var deactivate = function (ids) {
    ids.forEach(function (id) {
      var a = findIn_(next, id);
      a.active = false;
      writes.push(function (shB, shU, shA) {
        shA.getRange(a.row, AC.ACTIVE).setValue(false);
        shA.getRange(a.row, AC.UPDATED_AT).setValue(now);
      });
    });
  };
  var countLive = function (level) { return live.filter(function (a) { return a.level === level; }).length; };

  switch (change.type) {
    case T.TERRITORY_UPDATE:
      var terr = live.filter(function (a) { return a.level === L.TERRITORY; })[0];
      if (terr) {
        setCells(terr);
        targetId = terr.id;
      } else {
        if (p.name === undefined) p = Object.assign({}, p, { name: CONFIG.TERRITORY_DEFAULT_NAME });
        targetId = appendArea(L.TERRITORY, '');
      }
      break;
    case T.AREA_CREATE:
      if (countLive(L.AREA) >= CONFIG.AREA_MAX) throw new Error('LIMIT_AREAS');
      targetId = appendArea(L.AREA, live.filter(function (a) { return a.level === L.TERRITORY; })[0].id);
      break;
    case T.AREA_UPDATE:
      setCells(findLive(p.areaId, L.AREA));
      targetId = p.areaId;
      break;
    case T.AREA_DELETE:
      // 大区域と配下の小区域をまとめて無効にする(中の建物は未所属になる)
      deactivate([p.areaId].concat(live.filter(function (a) {
        return a.level === L.SUBAREA && a.parentId === p.areaId;
      }).map(function (a) { return a.id; })));
      targetId = p.areaId;
      break;
    case T.SUBAREA_CREATE:
      if (countLive(L.SUBAREA) >= CONFIG.SUBAREA_MAX) throw new Error('LIMIT_AREAS');
      targetId = appendArea(L.SUBAREA, p.areaId);
      break;
    case T.SUBAREA_UPDATE:
      setCells(findLive(p.subareaId, L.SUBAREA));
      targetId = p.subareaId;
      break;
    case T.SUBAREA_DELETE:
      deactivate([p.subareaId]);
      targetId = p.subareaId;
      break;
    default:
      throw new Error('INVALID_CHANGE');
  }
  return { targetId: targetId, writes: writes, nextAreas: next };
}

/**
 * 変更要求ごとの整合性検査と書き込み手順の組み立て。違反は Error(コード) を投げる。
 * ctx = { areas: 有効な区域, hooks }。建物の座標は、どこかの小区域の中でなければ OUT_OF_AREA。
 * 戻り値: { targetId, writes: [function(shB, shU)] }
 */
function planChange_(change, buildings, units, now, ctx) {
  var T = CONFIG.CHANGE_TYPE;
  var BC = CONFIG.BUILDINGS_COL;
  var UC = CONFIG.UNITS_COL;
  var p = change.payload;
  var writes = [];
  var targetId;
  // 部屋の総数は「有効な建物に属する有効な部屋」だけを数える(削除した建物の部屋で上限が埋まらないように)
  var liveBuildingIds = idSet_(buildings.filter(function (x) { return x.active; }));
  var activeUnitTotal = units.filter(function (u) { return u.active && liveBuildingIds[u.buildingId]; }).length;
  var b, bUnits, u;

  switch (change.type) {
    case T.BUILDING_CREATE:
      if (countActive_(buildings) >= CONFIG.BUILDING_MAX) throw new Error('LIMIT_BUILDINGS');
      if (activeUnitTotal + p.units.length > CONFIG.UNIT_TOTAL_MAX) throw new Error('LIMIT_TOTAL_UNITS');
      var place = ctx.hooks.findArea(p.lat, p.lng, ctx.areas);
      if (!place) throw new Error('OUT_OF_AREA');
      targetId = newId_(CONFIG.ID_PREFIX.BUILDING, idSet_(buildings));
      var bRow = [targetId, p.name, p.kind, p.lat, p.lng, true, now, now, place.areaId, place.subareaId];
      var uRows = p.units.map(function (x, i) {
        return newUnitRow_(targetId + '-' + (i + 1), targetId, x.floor, x.label);
      });
      writes.push(function (shB, shU) {
        appendRows_(shB, [bRow]);
        appendRows_(shU, uRows);
      });
      break;

    case T.BUILDING_UPDATE:
      b = findActiveBuilding_(buildings, p.buildingId);
      if (!b) throw new Error('BUILDING_NOT_FOUND');
      targetId = b.id;
      bUnits = activeUnitsOf_(units, b.id);
      // 変わった列だけを書く。読み戻した値を書き戻すと、無害化の ' が外れた文字列が数式として再解釈されるため
      if (p.name !== undefined) {
        writes.push(function (shB) { shB.getRange(b.row, BC.NAME).setValue(p.name); });
      }
      if (p.lat !== undefined) {
        var moved = ctx.hooks.findArea(p.lat, p.lng, ctx.areas);
        if (!moved) throw new Error('OUT_OF_AREA');
        writes.push(function (shB) {
          shB.getRange(b.row, BC.LAT, 1, 2).setValues([[p.lat, p.lng]]);
          shB.getRange(b.row, BC.AREA_ID, 1, 2).setValues([[moved.areaId, moved.subareaId]]);
        });
      }
      if (p.kind !== undefined && p.kind !== b.kind) {
        writes.push(function (shB) { shB.getRange(b.row, BC.KIND).setValue(p.kind); });
        if (p.kind === CONFIG.KIND.HOUSE) {
          // 集合住宅 → 一戸建て: 有効な部屋が1以下のときだけ。一戸建ての部屋は「1階・番号なし」の1つ
          if (bUnits.length > 1) throw new Error('CONSTRAINT_TO_HOUSE');
          if (bUnits.length === 1) {
            var only = bUnits[0];
            writes.push(function (shB, shU) {
              shU.getRange(only.row, UC.FLOOR, 1, 2).setValues([[1, '']]);
            });
          } else {
            if (activeUnitTotal + 1 > CONFIG.UNIT_TOTAL_MAX) throw new Error('LIMIT_TOTAL_UNITS');
            var seq = maxUnitSeq_(units, b.id) + 1;
            var houseUnit = newUnitRow_(b.id + '-' + seq, b.id, 1, '');
            writes.push(function (shB, shU) { appendRows_(shU, [houseUnit]); });
          }
        }
        // 一戸建て → 集合住宅: 既存の部屋は 1階・番号なしのまま残す(後から番号を付けられる)
      }
      writes.push(function (shB) { shB.getRange(b.row, BC.UPDATED_AT).setValue(now); });
      break;

    case T.BUILDING_DELETE:
      b = findActiveBuilding_(buildings, p.buildingId);
      if (!b) throw new Error('BUILDING_NOT_FOUND');
      targetId = b.id;
      writes.push(function (shB) {
        shB.getRange(b.row, BC.ACTIVE).setValue(false);
        shB.getRange(b.row, BC.UPDATED_AT).setValue(now);
      });
      break;

    case T.UNIT_CREATE:
      b = findActiveBuilding_(buildings, p.buildingId);
      if (!b) throw new Error('BUILDING_NOT_FOUND');
      if (b.kind !== CONFIG.KIND.APARTMENT) throw new Error('CONSTRAINT_NOT_APARTMENT');
      targetId = b.id;
      bUnits = activeUnitsOf_(units, b.id);
      if (bUnits.length + p.units.length > CONFIG.UNIT_MAX) throw new Error('LIMIT_UNITS_PER_BUILDING');
      if (activeUnitTotal + p.units.length > CONFIG.UNIT_TOTAL_MAX) throw new Error('LIMIT_TOTAL_UNITS');
      var labels = labelSet_(bUnits, null);
      p.units.forEach(function (x) {
        if (labels[labelKey_(x.label)]) throw new Error('DUPLICATE_LABEL');
      });
      var start = maxUnitSeq_(units, b.id) + 1;
      var newRows = p.units.map(function (x, i) {
        return newUnitRow_(b.id + '-' + (start + i), b.id, x.floor, x.label);
      });
      writes.push(function (shB, shU) {
        appendRows_(shU, newRows);
        shB.getRange(b.row, BC.UPDATED_AT).setValue(now);
      });
      break;

    case T.UNIT_UPDATE:
      b = findActiveBuilding_(buildings, p.buildingId);
      if (!b) throw new Error('BUILDING_NOT_FOUND');
      if (b.kind !== CONFIG.KIND.APARTMENT) throw new Error('CONSTRAINT_NOT_APARTMENT');
      targetId = b.id;
      bUnits = activeUnitsOf_(units, b.id);
      u = bUnits.filter(function (x) { return x.id === p.unitId; })[0];
      if (!u) throw new Error('UNIT_NOT_FOUND');
      if (p.label !== undefined && labelSet_(bUnits, u.id)[labelKey_(p.label)]) throw new Error('DUPLICATE_LABEL');
      writes.push(function (shB, shU) {
        if (p.floor !== undefined) shU.getRange(u.row, UC.FLOOR).setValue(p.floor);
        if (p.label !== undefined) shU.getRange(u.row, UC.LABEL).setValue(p.label);
        shB.getRange(b.row, BC.UPDATED_AT).setValue(now);
      });
      break;

    case T.UNIT_DELETE:
      b = findActiveBuilding_(buildings, p.buildingId);
      if (!b) throw new Error('BUILDING_NOT_FOUND');
      // 一戸建ての唯一の部屋は削除できない(建物ごと削除する)
      if (b.kind !== CONFIG.KIND.APARTMENT) throw new Error('CONSTRAINT_HOUSE_UNIT');
      targetId = b.id;
      u = activeUnitsOf_(units, b.id).filter(function (x) { return x.id === p.unitId; })[0];
      if (!u) throw new Error('UNIT_NOT_FOUND');
      writes.push(function (shB, shU) {
        shU.getRange(u.row, UC.ACTIVE).setValue(false);
        shB.getRange(b.row, BC.UPDATED_AT).setValue(now);
      });
      break;

    default:
      throw new Error('INVALID_CHANGE');
  }
  return { targetId: targetId, now: now, writes: writes };
}

// ---------- 訪問記録・訪問拒否(部屋単位) ----------

/** 有効な建物に属する有効な部屋を探す。無ければ UNIT_NOT_FOUND。 */
function findLiveUnit_(shB, shU, unitId) {
  var u = loadUnits_(shU).filter(function (x) { return x.id === unitId && x.active; })[0];
  if (!u || !findActiveBuilding_(loadBuildings_(shB), u.buildingId)) throw new Error('UNIT_NOT_FOUND');
  return u;
}

/**
 * 訪問記録を visits に追記し、units.status を result(met / vacant / not_visited)に応じて更新する。
 * 追記と status 更新は同一ロック内で行う。
 */
function appendVisitAndSetUnitStatus_(unitId, memo, email, result) {
  return withLock_(function () {
    var ss = getSpreadsheet_();
    var shB = getSheetFrom_(ss, CONFIG.SHEETS.BUILDINGS);
    var shU = getSheetFrom_(ss, CONFIG.SHEETS.UNITS);
    var shV = getSheetFrom_(ss, CONFIG.SHEETS.VISITS);
    var u = findLiveUnit_(shB, shU, unitId);
    var map = CONFIG.RESULT_TO_STATUS;
    var status = Object.prototype.hasOwnProperty.call(map, result) ? map[result] : null;
    if (!status) throw new Error('INVALID_RESULT'); // 対応表の更新漏れで、書き込む前に止める
    // recorded_by: 「実行=自分」+個人Gmail 利用者では空になり得る(フェーズ1は空を許容 — 計画書§6)
    appendRows_(shV, [[
      u.id,
      new Date(), // サーバー時刻。クライアント時刻は信用しない
      String(email || ''),
      result,
      String(memo || ''),
    ]]);
    shU.getRange(u.row, CONFIG.UNITS_COL.STATUS).setValue(status);
    return { unitId: u.id, buildingId: u.buildingId, status: status };
  });
}

/** 部屋の訪問拒否フラグを更新する(status とは独立、visits への追記は伴わない)。 */
function setUnitDoNotVisit_(unitId, flag) {
  return withLock_(function () {
    var ss = getSpreadsheet_();
    var shB = getSheetFrom_(ss, CONFIG.SHEETS.BUILDINGS);
    var shU = getSheetFrom_(ss, CONFIG.SHEETS.UNITS);
    var u = findLiveUnit_(shB, shU, unitId);
    shU.getRange(u.row, CONFIG.UNITS_COL.DO_NOT_VISIT).setValue(!!flag);
    return { unitId: u.id, buildingId: u.buildingId, doNotVisit: !!flag };
  });
}

// ---------- 初期セットアップ ----------

/**
 * シートが無ければ作り、空ならヘッダー行を書く。既存のデータ行には触れない。
 * textCols(1-based)は書式を「テキスト」にする(部屋番号 0101 が数値に、1-2 が日付に変わるのを防ぐ)。
 */
function ensureSheet_(ss, name, header, textCols) {
  var sh = ss.getSheetByName(name) || ss.insertSheet(name);
  if (sh.getLastRow() === 0) sh.getRange(1, 1, 1, header.length).setValues([header]);
  (textCols || []).forEach(function (col) {
    sh.getRange(1, col, sh.getMaxRows(), 1).setNumberFormat('@');
  });
  return sh;
}

/**
 * 初期セットアップ。GAS エディタから実行する。
 * - SPREADSHEET_ID が無い場合: スプレッドシートを新規作成し、その ID を Script Properties に保存する
 * - ある場合: 足りないシートとヘッダーだけを追加する(既存データは壊さない。プラン2以降で再実行できる)
 *   開けない場合は例外にする(一時的な障害で勝手に作り直し、記録が別シートに分かれるのを防ぐ)
 * 旧構成(markers シート)からの移行は行わない(2026-11-29 決定。旧 SPREADSHEET_ID を削除してから実行する)。
 * GAS エディタの関数選択に出す必要があるため公開関数のまま(末尾 `_` にすると
 * エディタのドロップダウンに現れず実行できない)。google.script.run 経由でも呼べてしまうため、
 * デプロイした本人(実行ユーザー)以外からの呼び出しは拒否する。
 */
function setup() {
  var owner = Session.getEffectiveUser().getEmail();
  if (!owner || Session.getActiveUser().getEmail() !== owner) throw new Error('FORBIDDEN');
  var props = getProps_();
  var id = props.getProperty(CONFIG.PROP_KEYS.SPREADSHEET_ID);
  var ss = id ? SpreadsheetApp.openById(id) : null;
  if (!ss) {
    ss = SpreadsheetApp.create('FieldLog Data');
    ss.getSheets()[0].setName(CONFIG.SHEETS.BUILDINGS);
    props.setProperty(CONFIG.PROP_KEYS.SPREADSHEET_ID, ss.getId());
  }
  var t = CONFIG.TEXT_COLS;
  ensureSheet_(ss, CONFIG.SHEETS.BUILDINGS, CONFIG.BUILDINGS_HEADER, t[CONFIG.SHEETS.BUILDINGS]);
  ensureSheet_(ss, CONFIG.SHEETS.UNITS, CONFIG.UNITS_HEADER, t[CONFIG.SHEETS.UNITS]);
  ensureSheet_(ss, CONFIG.SHEETS.VISITS, CONFIG.VISITS_HEADER, t[CONFIG.SHEETS.VISITS]);
  ensureSheet_(ss, CONFIG.SHEETS.CHANGES, CONFIG.CHANGES_HEADER, t[CONFIG.SHEETS.CHANGES]);
  ensureSheet_(ss, CONFIG.SHEETS.AREAS, CONFIG.AREAS_HEADER, t[CONFIG.SHEETS.AREAS]);
  return ss.getId();
}
