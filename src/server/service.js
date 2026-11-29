/**
 * [service] 業務ロジック(検証・整形・結合)。純粋関数のみ。
 * GASグローバル(SpreadsheetApp / LockService / Session / PropertiesService / Utilities)は使わない。
 * 形式検証(型・長さ・範囲・enum)はここ、ロック内でしか判定できない整合性制約は repository(architecture.md §2)。
 */

// ---------- 共通ヘルパー ----------

function isPlainObject_(v) {
  return v != null && typeof v === 'object' && !Array.isArray(v);
}

function isValidId_(v) {
  return typeof v === 'string' && CONFIG.ID_RE.test(v);
}

function isFiniteNumber_(v) {
  return typeof v === 'number' && isFinite(v);
}

/** 許可されたキー以外を含んでいればそのキー名を返す(なければ null)。 */
function findUnknownKey_(obj, allowed) {
  var keys = Object.keys(obj);
  for (var i = 0; i < keys.length; i++) {
    if (allowed.indexOf(keys[i]) < 0) return keys[i];
  }
  return null;
}

/**
 * スプレッドシート数式インジェクション対策。
 * 先頭が = + - @ タブ CR の文字列はセルで数式解釈されるため、' を前置して文字列固定する。
 */
function neutralizeFormula_(s) {
  s = String(s == null ? '' : s);
  return /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
}

/** トリム → 上限で切り詰め → 数式無害化(無害化で ' が付いても上限内に収める)。 */
function cleanText_(s, maxLen) {
  var t = String(s == null ? '' : s).trim().slice(0, maxLen);
  return neutralizeFormula_(t).slice(0, maxLen);
}

function round6_(n) {
  return Math.round(n * 1e6) / 1e6;
}

// ---------- 訪問記録・訪問拒否 ----------

/** 訪問記録入力の検証。エラーメッセージ配列を返す(空なら妥当)。 */
function validateRecordInput_(input) {
  var errors = [];
  if (!isPlainObject_(input)) return ['入力が不正です'];
  if (!isValidId_(input.unitId)) errors.push('unitId が不正です');
  if (input.result !== CONFIG.RESULT.MET && input.result !== CONFIG.RESULT.VACANT &&
      input.result !== CONFIG.RESULT.NOT_VISITED) {
    errors.push('result が不正です');
  }
  if (input.memo != null && typeof input.memo !== 'string') {
    errors.push('memo の形式が不正です');
  }
  if (typeof input.memo === 'string' && input.memo.length > CONFIG.MEMO_MAX_LEN) {
    errors.push('memo が長すぎます(最大' + CONFIG.MEMO_MAX_LEN + '文字)');
  }
  return errors;
}

/** 訪問拒否トグル入力の検証。 */
function validateRefusalInput_(input) {
  var errors = [];
  if (!isPlainObject_(input)) return ['入力が不正です'];
  if (!isValidId_(input.unitId)) errors.push('unitId が不正です');
  if (typeof input.flag !== 'boolean') errors.push('flag が不正です');
  return errors;
}

/** 保存用の訪問記録を組み立てる(memo の上限適用・数式無害化)。 */
function buildVisitRecord_(input) {
  var memo = input.memo == null ? '' : String(input.memo);
  return {
    unitId: String(input.unitId),
    result: input.result,
    memo: neutralizeFormula_(memo.slice(0, CONFIG.MEMO_MAX_LEN)).slice(0, CONFIG.MEMO_MAX_LEN),
  };
}

// ---------- 変更要求(建物・部屋) ----------

/**
 * 変更要求の type ごとに許す payload のキー。
 * GAS ではファイルの評価順が保証されないため、CONFIG はトップレベルで読まず、初回呼び出し時に組み立てる。
 */
function changePayloadKeys_(type) {
  var t = CONFIG.CHANGE_TYPE;
  var m = {};
  m[t.BUILDING_CREATE] = ['name', 'kind', 'lat', 'lng', 'units'];
  m[t.BUILDING_UPDATE] = ['buildingId', 'name', 'lat', 'lng', 'kind'];
  m[t.BUILDING_DELETE] = ['buildingId'];
  m[t.UNIT_CREATE] = ['buildingId', 'units'];
  m[t.UNIT_UPDATE] = ['buildingId', 'unitId', 'floor', 'label'];
  m[t.UNIT_DELETE] = ['buildingId', 'unitId'];
  m[t.TERRITORY_UPDATE] = ['name', 'path'];
  m[t.AREA_CREATE] = ['name', 'sortOrder', 'path'];
  m[t.AREA_UPDATE] = ['areaId', 'name', 'sortOrder', 'path'];
  m[t.AREA_DELETE] = ['areaId'];
  m[t.SUBAREA_CREATE] = ['areaId', 'name', 'sortOrder', 'path'];
  m[t.SUBAREA_UPDATE] = ['subareaId', 'name', 'sortOrder', 'path'];
  m[t.SUBAREA_DELETE] = ['subareaId'];
  return Object.prototype.hasOwnProperty.call(m, type) ? m[type] : null;
}

/** 区域(会衆エリア・大区域・小区域)の変更か。区域の変更は管理者のみ・常に即時適用。 */
function isAreaChange_(type) {
  var t = CONFIG.CHANGE_TYPE;
  return [t.TERRITORY_UPDATE, t.AREA_CREATE, t.AREA_UPDATE, t.AREA_DELETE,
    t.SUBAREA_CREATE, t.SUBAREA_UPDATE, t.SUBAREA_DELETE].indexOf(type) >= 0;
}

/** 名称。作成時は省略可(null/undefined)、修正時は指定するなら文字列のみ。 */
function validateName_(v, errors, allowNull) {
  if (v === undefined) return;
  if (v === null && allowNull) return;
  if (typeof v !== 'string') { errors.push('名称の形式が不正です'); return; }
  if (v.trim().length > CONFIG.NAME_MAX_LEN) errors.push('名称は' + CONFIG.NAME_MAX_LEN + '文字以内にしてください');
}

function validateKind_(v, errors) {
  if (v !== CONFIG.KIND.HOUSE && v !== CONFIG.KIND.APARTMENT) errors.push('種別が不正です');
}

function validateLatLng_(lat, lng, errors) {
  if (!isFiniteNumber_(lat) || !isFiniteNumber_(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    errors.push('位置が不正です');
  }
}

function validateFloor_(v, errors) {
  if (typeof v !== 'number' || v % 1 !== 0 || v < 1 || v > CONFIG.FLOOR_MAX) {
    errors.push('フロアは1〜' + CONFIG.FLOOR_MAX + 'の整数にしてください');
  }
}

/** 部屋番号。required=false なら空文字を許す(一戸建て用)。 */
function validateLabel_(v, required, errors) {
  if (typeof v !== 'string') { errors.push('部屋番号の形式が不正です'); return; }
  var t = v.trim();
  if (required && t.length === 0) errors.push('部屋番号を入力してください');
  if (t.length > CONFIG.LABEL_MAX_LEN) errors.push('部屋番号は' + CONFIG.LABEL_MAX_LEN + '文字以内にしてください');
}

/** 部屋の配列 [{floor,label}]。min〜UNIT_MAX 件。 */
function validateUnitList_(units, min, errors) {
  if (!Array.isArray(units)) { errors.push('部屋の指定が不正です'); return; }
  if (units.length < min || units.length > CONFIG.UNIT_MAX) {
    errors.push('部屋の数は' + min + '〜' + CONFIG.UNIT_MAX + 'にしてください');
    return;
  }
  var seen = {};
  for (var i = 0; i < units.length; i++) {
    var u = units[i];
    if (!isPlainObject_(u) || findUnknownKey_(u, ['floor', 'label'])) { errors.push('部屋の指定が不正です'); return; }
    validateFloor_(u.floor, errors);
    validateLabel_(u.label, true, errors);
    if (typeof u.label === 'string') {
      // 保存後に同じ番号になるもの(=1 と '=1)も重複とみなす
      var key = u.label.trim().replace(/^'(?=[=+\-@\t\r])/, '');
      if (seen[key]) { errors.push('部屋番号「' + key + '」が重複しています'); }
      seen[key] = true;
    }
    if (errors.length) return;
  }
}

/**
 * 変更要求の形式検証。input = { type, requestId, payload }。
 * エラーメッセージ配列を返す(空なら妥当)。
 */
function validateChangeInput_(input) {
  var errors = [];
  if (!isPlainObject_(input)) return ['入力が不正です'];
  var allowed = changePayloadKeys_(input.type);
  if (!allowed) return ['変更の種類が不正です'];
  if (typeof input.requestId !== 'string' || !CONFIG.REQUEST_ID_RE.test(input.requestId)) {
    return ['requestId が不正です'];
  }
  var p = input.payload;
  if (!isPlainObject_(p)) return ['入力が不正です'];
  var unknown = findUnknownKey_(p, allowed);
  if (unknown) return ['想定外の項目があります'];

  if (isAreaChange_(input.type)) return validateAreaChangeInput_(input.type, p);

  var t = CONFIG.CHANGE_TYPE;
  switch (input.type) {
    case t.BUILDING_CREATE:
      validateName_(p.name, errors, true);
      validateKind_(p.kind, errors);
      validateLatLng_(p.lat, p.lng, errors);
      if (p.kind === CONFIG.KIND.APARTMENT) {
        validateUnitList_(p.units == null ? [] : p.units, 0, errors);
      } else if (p.units != null && !Array.isArray(p.units)) {
        errors.push('部屋の指定が不正です');
      }
      break;
    case t.BUILDING_UPDATE:
      if (!isValidId_(p.buildingId)) errors.push('buildingId が不正です');
      if (p.name === undefined && p.lat === undefined && p.lng === undefined && p.kind === undefined) {
        errors.push('変更する項目がありません');
      }
      validateName_(p.name, errors, false);
      if (p.kind !== undefined) validateKind_(p.kind, errors);
      if (p.lat !== undefined || p.lng !== undefined) validateLatLng_(p.lat, p.lng, errors);
      break;
    case t.BUILDING_DELETE:
      if (!isValidId_(p.buildingId)) errors.push('buildingId が不正です');
      break;
    case t.UNIT_CREATE:
      if (!isValidId_(p.buildingId)) errors.push('buildingId が不正です');
      validateUnitList_(p.units, 1, errors);
      break;
    case t.UNIT_UPDATE:
      if (!isValidId_(p.buildingId)) errors.push('buildingId が不正です');
      if (!isValidId_(p.unitId)) errors.push('unitId が不正です');
      if (p.floor === undefined && p.label === undefined) errors.push('変更する項目がありません');
      if (p.floor !== undefined) validateFloor_(p.floor, errors);
      if (p.label !== undefined) validateLabel_(p.label, true, errors);
      break;
    case t.UNIT_DELETE:
      if (!isValidId_(p.buildingId)) errors.push('buildingId が不正です');
      if (!isValidId_(p.unitId)) errors.push('unitId が不正です');
      break;
  }
  return errors;
}

function cleanUnitList_(units) {
  return (units || []).map(function (u) {
    return { floor: u.floor, label: cleanText_(u.label, CONFIG.LABEL_MAX_LEN) };
  });
}

/**
 * 検証済みの変更要求を保存用に正規化する。
 * 名称・部屋番号はトリム・切り詰め・数式無害化、座標は小数6桁に丸める。
 * 一戸建ての作成では部屋を [{floor:1,label:''}] に強制する。
 * 戻り値: { type, requestId, payload, payloadJson }
 */
function buildChange_(input) {
  var t = CONFIG.CHANGE_TYPE;
  var p = input.payload;
  var out = {};
  if (isAreaChange_(input.type)) out = buildAreaPayload_(input.type, p);
  switch (input.type) {
    case t.BUILDING_CREATE:
      out.name = cleanText_(p.name, CONFIG.NAME_MAX_LEN);
      out.kind = p.kind;
      out.lat = round6_(p.lat);
      out.lng = round6_(p.lng);
      out.units = p.kind === CONFIG.KIND.HOUSE ? [{ floor: 1, label: '' }] : cleanUnitList_(p.units);
      break;
    case t.BUILDING_UPDATE:
      out.buildingId = p.buildingId;
      if (p.name !== undefined) out.name = cleanText_(p.name, CONFIG.NAME_MAX_LEN);
      if (p.kind !== undefined) out.kind = p.kind;
      if (p.lat !== undefined) { out.lat = round6_(p.lat); out.lng = round6_(p.lng); }
      break;
    case t.BUILDING_DELETE:
      out.buildingId = p.buildingId;
      break;
    case t.UNIT_CREATE:
      out.buildingId = p.buildingId;
      out.units = cleanUnitList_(p.units);
      break;
    case t.UNIT_UPDATE:
      out.buildingId = p.buildingId;
      out.unitId = p.unitId;
      if (p.floor !== undefined) out.floor = p.floor;
      if (p.label !== undefined) out.label = cleanText_(p.label, CONFIG.LABEL_MAX_LEN);
      break;
    case t.UNIT_DELETE:
      out.buildingId = p.buildingId;
      out.unitId = p.unitId;
      break;
  }
  // payload はセルに書くため無害化を通す(JSON は '{' 始まりなので通常は変化しない)
  return { type: input.type, requestId: input.requestId, payload: out, payloadJson: neutralizeFormula_(JSON.stringify(out)) };
}

// ---------- 読み出しデータの結合 ----------

function toUnitView_(u) {
  return { id: u.id, floor: u.floor, label: u.label, status: u.status, doNotVisit: u.doNotVisit };
}

/** 有効な建物に有効な部屋を入れて返す。表示用の並べ替えはクライアントで行う。 */
function joinBuildingsUnits_(buildings, units) {
  var byBuilding = {};
  units.forEach(function (u) {
    if (!u.active) return;
    (byBuilding[u.buildingId] = byBuilding[u.buildingId] || []).push(toUnitView_(u));
  });
  return buildings
    .filter(function (b) { return b.active; })
    .map(function (b) {
      return {
        id: b.id, name: b.name, kind: b.kind, lat: b.lat, lng: b.lng,
        areaId: b.areaId, subareaId: b.subareaId,
        units: byBuilding[b.id] || [],
      };
    });
}

// ---------- 区域の幾何計算(純粋関数) ----------
// 座標は [lat, lng]。緯度経度をそのまま平面座標(x=lng, y=lat)として扱う(区域程度の広さでは十分な精度)。
// 判定の誤差許容は CONFIG.GEO_EPS。境界線の上の点は「内側」とみなす。

/** 外接矩形 { minLat, maxLat, minLng, maxLng }。 */
function bbox_(path) {
  var b = { minLat: Infinity, maxLat: -Infinity, minLng: Infinity, maxLng: -Infinity };
  path.forEach(function (p) {
    if (p[0] < b.minLat) b.minLat = p[0];
    if (p[0] > b.maxLat) b.maxLat = p[0];
    if (p[1] < b.minLng) b.minLng = p[1];
    if (p[1] > b.maxLng) b.maxLng = p[1];
  });
  return b;
}

function bboxOverlap_(a, b) {
  var e = CONFIG.GEO_EPS;
  return a.minLat <= b.maxLat + e && b.minLat <= a.maxLat + e && a.minLng <= b.maxLng + e && b.minLng <= a.maxLng + e;
}

function bboxContainsPoint_(b, lat, lng) {
  var e = CONFIG.GEO_EPS;
  return lat >= b.minLat - e && lat <= b.maxLat + e && lng >= b.minLng - e && lng <= b.maxLng + e;
}

/** 3点の向き(外積)。正=反時計回り、負=時計回り、0付近=一直線。 */
function orient_(a, b, c) {
  return (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]);
}

/** 点 p が直線 ab のどちら側か(1 / -1)、または直線から GEO_EPS 以内(0)。距離で比べる。 */
function sideOf_(a, b, p) {
  var len = Math.sqrt((b[0] - a[0]) * (b[0] - a[0]) + (b[1] - a[1]) * (b[1] - a[1]));
  if (len === 0) return 0;
  var d = orient_(a, b, p) / len;
  return d > CONFIG.GEO_EPS ? 1 : d < -CONFIG.GEO_EPS ? -1 : 0;
}

/** 点 p が線分 ab の上(GEO_EPS 以内)にあるか。 */
function onSegment_(p, a, b) {
  var e = CONFIG.GEO_EPS;
  if (sideOf_(a, b, p) !== 0) return false;
  return p[0] >= Math.min(a[0], b[0]) - e && p[0] <= Math.max(a[0], b[0]) + e &&
    p[1] >= Math.min(a[1], b[1]) - e && p[1] <= Math.max(a[1], b[1]) + e;
}

function pointOnBoundary_(p, path) {
  for (var i = 0; i < path.length; i++) {
    if (onSegment_(p, path[i], path[(i + 1) % path.length])) return true;
  }
  return false;
}

/** 点が多角形の中にあるか(レイキャスティング法)。境界線の上は内側とみなす。 */
function pointInPolygon_(lat, lng, path) {
  var p = [lat, lng];
  if (pointOnBoundary_(p, path)) return true;
  var inside = false;
  for (var i = 0, j = path.length - 1; i < path.length; j = i++) {
    var yi = path[i][0], xi = path[i][1], yj = path[j][0], xj = path[j][1];
    if ((yi > lat) !== (yj > lat)) {
      var x = (xj - xi) * (lat - yi) / (yj - yi) + xi;
      if (lng < x) inside = !inside;
    }
  }
  return inside;
}

/** 点が多角形の内部(境界線を除く)にあるか。 */
function pointStrictlyInside_(p, path) {
  return !pointOnBoundary_(p, path) && pointInPolygon_(p[0], p[1], path);
}

/** 2本の線分が交差して横切るか。端点で接する・一直線に重なるだけなら false。 */
function segmentsCross_(a, b, c, d) {
  return sideOf_(a, b, c) * sideOf_(a, b, d) < 0 && sideOf_(c, d, a) * sideOf_(c, d, b) < 0;
}

/** 2本の線分が少しでも触れるか(接する・重なるを含む)。 */
function segmentsTouch_(a, b, c, d) {
  if (segmentsCross_(a, b, c, d)) return true;
  return onSegment_(c, a, b) || onSegment_(d, a, b) || onSegment_(a, c, d) || onSegment_(b, c, d);
}

/** 符号付き面積(正=反時計回り)。 */
function signedArea_(path) {
  var s = 0;
  for (var i = 0; i < path.length; i++) {
    var a = path[i], b = path[(i + 1) % path.length];
    s += a[1] * b[0] - b[1] * a[0];
  }
  return s / 2;
}

/** 辺同士が交差しない単純な多角形か(隣り合わない辺は触れてもいけない)。 */
function isSimplePolygon_(path) {
  var n = path.length;
  if (n < 3) return false;
  for (var i = 0; i < n; i++) {
    var a = path[i], b = path[(i + 1) % n];
    if (Math.abs(a[0] - b[0]) <= CONFIG.GEO_EPS && Math.abs(a[1] - b[1]) <= CONFIG.GEO_EPS) return false; // 同じ点が連続
    for (var j = i + 1; j < n; j++) {
      var adjacent = j === i + 1 || (i === 0 && j === n - 1);
      if (adjacent) continue;
      if (segmentsTouch_(a, b, path[j], path[(j + 1) % n])) return false;
    }
  }
  return Math.abs(signedArea_(path)) > CONFIG.GEO_EPS * CONFIG.GEO_EPS;
}

/**
 * 内部の代表点を辺から内側へずらす量の倍率(許容幅 × この値。ただし辺の長さの 1/4 まで)。
 * クライアント(js_area_admin.html)は getBootstrap_ の limits.innerOffsetFactor で同じ値を使う。
 */
var INNER_OFFSET_FACTOR_ = 20;

/** 各辺の中点を多角形の内側へ少しずらした点(内部の代表点)。同じ形・辺を共有した重なりの検出に使う。 */
function innerSamplePoints_(path) {
  var ccw = signedArea_(path) > 0;
  var pts = [];
  for (var i = 0; i < path.length; i++) {
    var a = path[i], b = path[(i + 1) % path.length];
    var dy = b[0] - a[0], dx = b[1] - a[1];
    var len = Math.sqrt(dx * dx + dy * dy) || 1;
    var d = Math.min(CONFIG.GEO_EPS * INNER_OFFSET_FACTOR_, len * 0.25);
    // 反時計回りなら進行方向の左(-dy, dx)が内側
    var nx = (ccw ? -dy : dy) / len, ny = (ccw ? dx : -dx) / len;
    var p = [(a[0] + b[0]) / 2 + ny * d, (a[1] + b[1]) / 2 + nx * d];
    // 細い部分・鋭い角で自分の外に出た点は使わない(接しているだけの隣を重なりと誤判定しないため)
    if (pointStrictlyInside_(p, path)) pts.push(p);
  }
  return pts;
}

/** 子が親の中に収まっているか(境界を共有するのは可)。 */
function polygonWithin_(child, parent) {
  if (!bboxOverlap_(bbox_(child), bbox_(parent))) return false;
  var i, j;
  for (i = 0; i < child.length; i++) {
    if (!pointInPolygon_(child[i][0], child[i][1], parent)) return false;
  }
  for (i = 0; i < child.length; i++) {
    var c1 = child[i], c2 = child[(i + 1) % child.length];
    for (j = 0; j < parent.length; j++) {
      if (segmentsCross_(c1, c2, parent[j], parent[(j + 1) % parent.length])) return false;
    }
    // 頂点がすべて内側でも、辺が親の凹みを通って外へ出る場合がある
    if (!pointInPolygon_((c1[0] + c2[0]) / 2, (c1[1] + c2[1]) / 2, parent)) return false;
  }
  return true;
}

/** 2つの区域が重なっているか(辺や頂点を共有して接するだけなら重なりではない)。 */
function polygonsOverlap_(a, b) {
  if (!bboxOverlap_(bbox_(a), bbox_(b))) return false;
  var i, j;
  for (i = 0; i < a.length; i++) {
    for (j = 0; j < b.length; j++) {
      if (segmentsCross_(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length])) return true;
    }
  }
  for (i = 0; i < a.length; i++) if (pointStrictlyInside_(a[i], b)) return true;
  for (j = 0; j < b.length; j++) if (pointStrictlyInside_(b[j], a)) return true;
  var sa = innerSamplePoints_(a), sb = innerSamplePoints_(b);
  for (i = 0; i < sa.length; i++) if (pointStrictlyInside_(sa[i], b)) return true;
  for (j = 0; j < sb.length; j++) if (pointStrictlyInside_(sb[j], a)) return true;
  return false;
}

// ---------- 区域の変更要求 ----------

function validateAreaName_(v, required, errors) {
  if (v === undefined && !required) return;
  if (typeof v !== 'string' || !v.trim()) { errors.push('区域名を入力してください'); return; }
  if (v.trim().length > CONFIG.AREA_NAME_MAX_LEN) errors.push('区域名は' + CONFIG.AREA_NAME_MAX_LEN + '文字以内にしてください');
}

function validateSortOrder_(v, errors) {
  if (v === undefined) return;
  if (typeof v !== 'number' || v % 1 !== 0 || v < 0 || v > CONFIG.SORT_ORDER_MAX) {
    errors.push('並び順は0〜' + CONFIG.SORT_ORDER_MAX + 'の整数にしてください');
  }
}

/** 境界: [[lat,lng],...]。頂点数・数値・範囲・自己交差なし。 */
function validatePath_(path, required, errors) {
  if (path === undefined && !required) return;
  if (!Array.isArray(path) || path.length < CONFIG.VERTEX_MIN || path.length > CONFIG.VERTEX_MAX) {
    errors.push('境界の頂点は' + CONFIG.VERTEX_MIN + '〜' + CONFIG.VERTEX_MAX + '個にしてください');
    return;
  }
  for (var i = 0; i < path.length; i++) {
    var p = path[i];
    if (!Array.isArray(p) || p.length !== 2 || !isFiniteNumber_(p[0]) || !isFiniteNumber_(p[1]) ||
        p[0] < -90 || p[0] > 90 || p[1] < -180 || p[1] > 180) {
      errors.push('境界の座標が不正です');
      return;
    }
  }
  if (!isSimplePolygon_(roundPath_(path))) errors.push('境界の線が交差しています。形を直してください');
}

function validateAreaChangeInput_(type, p) {
  var t = CONFIG.CHANGE_TYPE;
  var errors = [];
  switch (type) {
    case t.TERRITORY_UPDATE:
      validateAreaName_(p.name, false, errors);
      validatePath_(p.path, true, errors);
      break;
    case t.AREA_CREATE:
    case t.SUBAREA_CREATE:
      if (type === t.SUBAREA_CREATE && !isValidId_(p.areaId)) errors.push('areaId が不正です');
      validateAreaName_(p.name, true, errors);
      validateSortOrder_(p.sortOrder, errors);
      validatePath_(p.path, true, errors);
      break;
    case t.AREA_UPDATE:
    case t.SUBAREA_UPDATE:
      if (!isValidId_(type === t.AREA_UPDATE ? p.areaId : p.subareaId)) errors.push('区域の id が不正です');
      if (p.name === undefined && p.sortOrder === undefined && p.path === undefined) errors.push('変更する項目がありません');
      validateAreaName_(p.name, false, errors);
      validateSortOrder_(p.sortOrder, errors);
      validatePath_(p.path, false, errors);
      break;
    case t.AREA_DELETE:
      if (!isValidId_(p.areaId)) errors.push('areaId が不正です');
      break;
    case t.SUBAREA_DELETE:
      if (!isValidId_(p.subareaId)) errors.push('subareaId が不正です');
      break;
  }
  return errors;
}

function roundPath_(path) {
  return path.map(function (q) { return [round6_(q[0]), round6_(q[1])]; });
}

/** 区域の変更要求を保存用に正規化する(区域名の無害化、座標の丸め)。 */
function buildAreaPayload_(type, p) {
  var out = {};
  ['areaId', 'subareaId'].forEach(function (k) { if (p[k] !== undefined) out[k] = p[k]; });
  if (p.name !== undefined) out.name = cleanText_(p.name, CONFIG.AREA_NAME_MAX_LEN);
  if (p.sortOrder !== undefined) out.sortOrder = p.sortOrder;
  if (p.path !== undefined) out.path = roundPath_(p.path);
  return out;
}

function findById_(list, id) {
  for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
  return null;
}

/**
 * 区域の包含・重なりの制約(architecture.md §3.8)。areas は有効な区域 [{id, level, parentId, path}]。
 * 違反があればエラーコード、なければ null を返す。存在しない対象は *_NOT_FOUND。
 */
function checkAreaConstraints_(change, areas) {
  var t = CONFIG.CHANGE_TYPE;
  var L = CONFIG.LEVEL;
  var p = change.payload;
  var territory = areas.filter(function (a) { return a.level === L.TERRITORY; })[0] || null;
  var topAreas = areas.filter(function (a) { return a.level === L.AREA; });
  var subsOf = function (areaId) { return areas.filter(function (a) { return a.level === L.SUBAREA && a.parentId === areaId; }); };
  var overlapsAny = function (path, others, exceptId) {
    return others.some(function (o) { return o.id !== exceptId && polygonsOverlap_(path, o.path); });
  };
  var target, parent;

  switch (change.type) {
    case t.TERRITORY_UPDATE:
      if (topAreas.some(function (a) { return !polygonWithin_(a.path, p.path); })) return 'CONSTRAINT_CHILD_OUTSIDE';
      return null;
    case t.AREA_CREATE:
      if (!territory) return 'CONSTRAINT_NO_TERRITORY';
      if (!polygonWithin_(p.path, territory.path)) return 'CONSTRAINT_OUTSIDE_PARENT';
      if (overlapsAny(p.path, topAreas, null)) return 'CONSTRAINT_OVERLAP';
      return null;
    case t.AREA_UPDATE:
      target = findById_(topAreas, p.areaId);
      if (!target) return 'AREA_NOT_FOUND';
      if (p.path === undefined) return null;
      if (territory && !polygonWithin_(p.path, territory.path)) return 'CONSTRAINT_OUTSIDE_PARENT';
      if (overlapsAny(p.path, topAreas, target.id)) return 'CONSTRAINT_OVERLAP';
      if (subsOf(target.id).some(function (s) { return !polygonWithin_(s.path, p.path); })) return 'CONSTRAINT_CHILD_OUTSIDE';
      return null;
    case t.AREA_DELETE:
      return findById_(topAreas, p.areaId) ? null : 'AREA_NOT_FOUND';
    case t.SUBAREA_CREATE:
      parent = findById_(topAreas, p.areaId);
      if (!parent) return 'AREA_NOT_FOUND';
      if (!polygonWithin_(p.path, parent.path)) return 'CONSTRAINT_OUTSIDE_PARENT';
      if (overlapsAny(p.path, subsOf(parent.id), null)) return 'CONSTRAINT_OVERLAP';
      return null;
    case t.SUBAREA_UPDATE:
      target = areas.filter(function (a) { return a.level === L.SUBAREA && a.id === p.subareaId; })[0];
      if (!target) return 'AREA_NOT_FOUND';
      if (p.path === undefined) return null;
      parent = findById_(topAreas, target.parentId);
      if (!parent) return 'AREA_NOT_FOUND';
      if (!polygonWithin_(p.path, parent.path)) return 'CONSTRAINT_OUTSIDE_PARENT';
      if (overlapsAny(p.path, subsOf(parent.id), target.id)) return 'CONSTRAINT_OVERLAP';
      return null;
    case t.SUBAREA_DELETE:
      return areas.some(function (a) { return a.level === L.SUBAREA && a.id === p.subareaId; }) ? null : 'AREA_NOT_FOUND';
  }
  return null;
}

/** 区域の並び順(sort_order → 名前 → id)。 */
function compareAreas_(a, b) {
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * 点がどの小区域に入るか。{ areaId, subareaId } または null(どの小区域にも入らない)。
 * areas は有効な区域。小区域同士は重ならない制約だが、境界線上の点は並び順で先の小区域に決める。
 */
function findAreaFor_(lat, lng, areas) {
  return findInSubareas_(lat, lng, liveSubareasSorted_(areas));
}

/** 親の大区域が有効な小区域だけを、並び順でそろえて返す(外接矩形つき)。 */
function liveSubareasSorted_(areas) {
  var liveParents = {};
  areas.forEach(function (a) { if (a.level === CONFIG.LEVEL.AREA) liveParents[a.id] = true; });
  return areas.filter(function (a) { return a.level === CONFIG.LEVEL.SUBAREA && liveParents[a.parentId]; })
    .sort(compareAreas_)
    .map(function (s) { return Object.assign({}, s, { bbox: s.bbox || bbox_(s.path) }); });
}

function findInSubareas_(lat, lng, subs) {
  for (var i = 0; i < subs.length; i++) {
    var s = subs[i];
    var bb = s.bbox || bbox_(s.path);
    if (bboxContainsPoint_(bb, lat, lng) && pointInPolygon_(lat, lng, s.path)) {
      return { areaId: s.parentId, subareaId: s.id };
    }
  }
  return null;
}

/** 全建物の所属を判定し直す(区域を変えたとき用)。戻り値は buildings と同じ順の { areaId, subareaId }。 */
function assignAllBuildings_(buildings, areas) {
  var subs = liveSubareasSorted_(areas); // 並べ替えは1回だけ
  return buildings.map(function (b) {
    var r = findInSubareas_(b.lat, b.lng, subs);
    return r || { areaId: '', subareaId: '' };
  });
}

/** 区域の変更で、全建物の所属を判定し直す必要があるか(作成・削除・境界の変更のとき)。 */
function needsReassign_(change) {
  var t = CONFIG.CHANGE_TYPE;
  if ([t.AREA_CREATE, t.AREA_DELETE, t.SUBAREA_CREATE, t.SUBAREA_DELETE].indexOf(change.type) >= 0) return true;
  return change.payload.path !== undefined && change.type !== t.TERRITORY_UPDATE;
}

/** 管理者か(メールアドレスが空でなく、管理者一覧に含まれる)。大文字小文字は区別しない。 */
function isAdmin_(email, adminList) {
  var e = String(email || '').trim().toLowerCase();
  if (!e) return false;
  return adminList.some(function (a) { return String(a).trim().toLowerCase() === e; });
}

function toAreaView_(a, withPath) {
  var v = { id: a.id, level: a.level, parentId: a.parentId, name: a.name, sortOrder: a.sortOrder, bbox: bbox_(a.path) };
  if (withPath) v.path = a.path;
  return v;
}

/** getAreas 用: 全区域の一覧(境界の頂点は含めない)。 */
function summarizeAreas_(areas) {
  return areas.slice().sort(compareAreas_).map(function (a) { return toAreaView_(a, false); });
}

/**
 * getAreaDetail 用: 会衆エリアと全大区域の境界、指定した大区域の小区域の境界、その大区域の建物。
 * 未所属(area_id が空)の建物は含めない。
 */
function buildAreaDetail_(areaId, areas, buildings, units) {
  var L = CONFIG.LEVEL;
  var target = areas.filter(function (a) { return a.level === L.AREA && a.id === areaId; })[0];
  if (!target) return null;
  var sorted = areas.slice().sort(compareAreas_);
  return {
    territory: sorted.filter(function (a) { return a.level === L.TERRITORY; }).map(function (a) { return toAreaView_(a, true); })[0] || null,
    areas: sorted.filter(function (a) { return a.level === L.AREA; }).map(function (a) { return toAreaView_(a, true); }),
    subareas: sorted.filter(function (a) { return a.level === L.SUBAREA && a.parentId === areaId; }).map(function (a) { return toAreaView_(a, true); }),
    buildings: joinBuildingsUnits_(buildings.filter(function (b) { return b.areaId === areaId && b.subareaId; }), units),
  };
}

/** 未所属(どの小区域にも入っていない)の有効な建物の一覧(管理者の区域編集画面用)。 */
function listUnassignedBuildings_(buildings, units) {
  var counts = {};
  units.forEach(function (u) { if (u.active) counts[u.buildingId] = (counts[u.buildingId] || 0) + 1; });
  return buildings
    .filter(function (b) { return b.active && !b.subareaId; })
    .map(function (b) {
      return { id: b.id, name: b.name, kind: b.kind, lat: b.lat, lng: b.lng, unitCount: counts[b.id] || 0 };
    });
}

/**
 * 区域の編集画面用: 全区域(境界つき)と、区域ごとの有効な建物の数。
 * buildingCount は大区域なら配下の全建物、小区域ならその小区域の建物、会衆エリアは全建物(所属あり)。
 */
function buildAreasForEdit_(areas, buildings) {
  var byArea = {}, bySub = {}, total = 0;
  buildings.forEach(function (b) {
    if (!b.active || !b.subareaId) return;
    total++;
    byArea[b.areaId] = (byArea[b.areaId] || 0) + 1;
    bySub[b.subareaId] = (bySub[b.subareaId] || 0) + 1;
  });
  var L = CONFIG.LEVEL;
  return areas.slice().sort(compareAreas_).map(function (a) {
    var v = toAreaView_(a, true);
    v.buildingCount = a.level === L.TERRITORY ? total : a.level === L.AREA ? (byArea[a.id] || 0) : (bySub[a.id] || 0);
    return v;
  });
}
