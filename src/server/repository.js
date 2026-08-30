/**
 * [repository] markers/visits シートのI/O。
 * SpreadsheetApp / LockService / Session / PropertiesService に触れてよいのはこの層だけ。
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

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(CONFIG.LOCK_TIMEOUT_MS)) throw new Error('LOCK_TIMEOUT');
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

/** markers 全行をオブジェクト配列で返す(範囲一括読み込み)。 */
function readMarkers_() {
  var sh = getSheet_(CONFIG.SHEETS.MARKERS);
  var last = sh.getLastRow();
  if (last < 2) return [];
  var c = CONFIG.MARKERS_COL;
  var values = sh.getRange(2, 1, last - 1, CONFIG.MARKERS_HEADER.length).getValues();
  return values
    .filter(function (r) {
      return r[c.ID - 1] !== '' && r[c.ID - 1] != null;
    })
    .map(function (r) {
      var flag = r[c.DO_NOT_VISIT - 1];
      return {
        id: String(r[c.ID - 1]),
        name: String(r[c.NAME - 1]),
        lat: Number(r[c.LAT - 1]),
        lng: Number(r[c.LNG - 1]),
        status: String(r[c.STATUS - 1] || CONFIG.STATUS.NOT_VISITED),
        doNotVisit: flag === true || String(flag).toUpperCase() === 'TRUE',
      };
    });
}

/** markers から marker_id に一致する行番号(1-based)を返す。無ければ -1。 */
function findMarkerRow_(sh, markerId) {
  var last = sh.getLastRow();
  if (last < 2) return -1;
  var ids = sh.getRange(2, CONFIG.MARKERS_COL.ID, last - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) {
    if (String(ids[i][0]) === String(markerId)) return i + 2;
  }
  return -1;
}

/**
 * 「会えた」記録を visits に追記し、markers.status を met に更新する。
 * 追記と status 更新は同一ロック内で行う。
 */
function appendVisitAndSetStatus_(markerId, memo, email, result) {
  return withLock_(function () {
    var ss = getSpreadsheet_();
    var markers = ss.getSheetByName(CONFIG.SHEETS.MARKERS);
    var visits = ss.getSheetByName(CONFIG.SHEETS.VISITS);
    if (!markers || !visits) throw new Error('SHEET_NOT_FOUND');
    var row = findMarkerRow_(markers, markerId);
    if (row < 0) throw new Error('MARKER_NOT_FOUND');
    // recorded_by: 「実行=自分」+個人Gmail 利用者では空になり得る(フェーズ1は空を許容 — 計画書§6)
    // status は result と同値(met / vacant)
    visits.appendRow([
      String(markerId),
      new Date(), // サーバー時刻。クライアント時刻は信用しない
      String(email || ''),
      result,
      String(memo || ''),
    ]);
    markers.getRange(row, CONFIG.MARKERS_COL.STATUS).setValue(result);
    return { markerId: String(markerId), status: result };
  });
}

/** 訪問拒否フラグを更新する(status とは独立、visits への追記は伴わない)。 */
function setDoNotVisit_(markerId, flag) {
  return withLock_(function () {
    var markers = getSheet_(CONFIG.SHEETS.MARKERS);
    var row = findMarkerRow_(markers, markerId);
    if (row < 0) throw new Error('MARKER_NOT_FOUND');
    markers.getRange(row, CONFIG.MARKERS_COL.DO_NOT_VISIT).setValue(!!flag);
    return { markerId: String(markerId), doNotVisit: !!flag };
  });
}

/**
 * 初期セットアップ。markers/visits シート付きスプレッドシートを作成し、
 * その ID を Script Properties に保存する。GAS エディタから1回だけ実行する。
 * 冪等: 既に有効な SPREADSHEET_ID があれば再作成しない。
 * GAS エディタの関数選択に出す必要があるため公開関数のまま(末尾 `_` にすると
 * エディタのドロップダウンに現れず実行できない)。google.script.run 経由の露出は残るが、
 * 冪等・返却は SPREADSHEET_ID のみ・シートは利用者未共有のため実害は軽微。
 */
function setup() {
  var props = getProps_();
  var existing = props.getProperty(CONFIG.PROP_KEYS.SPREADSHEET_ID);
  if (existing) {
    try {
      SpreadsheetApp.openById(existing);
      return existing; // 既存を再利用
    } catch (e) {
      // 開けない場合は作り直す
    }
  }
  var ss = SpreadsheetApp.create('FieldLog Data');
  var markers = ss.getSheets()[0];
  markers.setName(CONFIG.SHEETS.MARKERS);
  markers
    .getRange(1, 1, 1, CONFIG.MARKERS_HEADER.length)
    .setValues([CONFIG.MARKERS_HEADER]);
  var visits = ss.insertSheet(CONFIG.SHEETS.VISITS);
  visits
    .getRange(1, 1, 1, CONFIG.VISITS_HEADER.length)
    .setValues([CONFIG.VISITS_HEADER]);
  props.setProperty(CONFIG.PROP_KEYS.SPREADSHEET_ID, ss.getId());
  return ss.getId();
}
