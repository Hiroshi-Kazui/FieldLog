/**
 * [config] 定数・enum の一元管理。ロジックは持たない。
 * シート名・列定義・状態enum・上限値・地図初期位置・Script Property キー名をここに集約する。
 * データ設計の正典は docs/architecture.md §3。
 */
var CONFIG = {
  SHEETS: {
    BUILDINGS: 'buildings',
    UNITS: 'units',
    VISITS: 'visits',
    CHANGES: 'changes',
    AREAS: 'areas',
  },

  // areas 列(1-based)。区域3階層(会衆エリア > 大区域 > 小区域)。architecture.md §3.8
  AREAS_COL: { ID: 1, LEVEL: 2, PARENT_ID: 3, NAME: 4, SORT_ORDER: 5, PATH: 6, ACTIVE: 7, UPDATED_AT: 8 },
  AREAS_HEADER: ['id', 'level', 'parent_id', 'name', 'sort_order', 'path', 'active', 'updated_at'],
  LEVEL: { TERRITORY: 'territory', AREA: 'area', SUBAREA: 'subarea' },

  // buildings 列(1-based: A=1)。area_id / subarea_id はプラン2で使う(プラン1では空)
  BUILDINGS_COL: {
    ID: 1, NAME: 2, KIND: 3, LAT: 4, LNG: 5, ACTIVE: 6,
    CREATED_AT: 7, UPDATED_AT: 8, AREA_ID: 9, SUBAREA_ID: 10,
  },
  BUILDINGS_HEADER: ['id', 'name', 'kind', 'lat', 'lng', 'active', 'created_at', 'updated_at', 'area_id', 'subarea_id'],

  // units 列(1-based)
  UNITS_COL: { ID: 1, BUILDING_ID: 2, FLOOR: 3, LABEL: 4, STATUS: 5, DO_NOT_VISIT: 6, ACTIVE: 7 },
  UNITS_HEADER: ['id', 'building_id', 'floor', 'label', 'status', 'do_not_visit', 'active'],

  // visits 列(1-based)。追記専用
  VISITS_COL: { UNIT_ID: 1, TIMESTAMP: 2, RECORDED_BY: 3, RESULT: 4, MEMO: 5 },
  VISITS_HEADER: ['unit_id', 'timestamp', 'recorded_by', 'result', 'memo'],

  // changes 列(1-based)。建物・部屋の変更要求ログ(追記専用)
  CHANGES_COL: {
    ID: 1, REQUEST_ID: 2, TYPE: 3, TARGET_ID: 4, PAYLOAD: 5, STATUS: 6,
    REQUESTED_AT: 7, REQUESTED_BY: 8, REVIEWED_AT: 9, REVIEWED_BY: 10,
  },
  CHANGES_HEADER: ['id', 'request_id', 'type', 'target_id', 'payload', 'status', 'requested_at', 'requested_by', 'reviewed_at', 'reviewed_by'],

  // 部屋の状態 enum(units.status)。未訪問/会えた/空き家 の3値
  STATUS: { NOT_VISITED: 'not_visited', MET: 'met', VACANT: 'vacant' },
  // 訪問結果 enum(visits.result)
  // not_visited は「未訪問に戻す」(押し間違いの訂正)。履歴には残し、部屋の状態を未訪問にする
  RESULT: { MET: 'met', VACANT: 'vacant', NOT_VISITED: 'not_visited' },
  // 建物の種別
  KIND: { HOUSE: 'house', APARTMENT: 'apartment' },

  // 変更要求の型(architecture.md §3.5)
  CHANGE_TYPE: {
    BUILDING_CREATE: 'building.create',
    BUILDING_UPDATE: 'building.update',
    BUILDING_DELETE: 'building.delete',
    UNIT_CREATE: 'unit.create',
    UNIT_UPDATE: 'unit.update',
    UNIT_DELETE: 'unit.delete',
    TERRITORY_UPDATE: 'territory.update',
    AREA_CREATE: 'area.create',
    AREA_UPDATE: 'area.update',
    AREA_DELETE: 'area.delete',
    SUBAREA_CREATE: 'subarea.create',
    SUBAREA_UPDATE: 'subarea.update',
    SUBAREA_DELETE: 'subarea.delete',
  },
  CHANGE_STATUS: { APPLIED: 'applied', PENDING: 'pending', REJECTED: 'rejected' },
  // immediate = 即時適用(フェーズ1)。approval = 管理者承認制(将来。現状は NOT_SUPPORTED で止まる)
  CHANGE_MODES: { IMMEDIATE: 'immediate', APPROVAL: 'approval' },
  CHANGE_MODE: 'immediate',
  // changes.reviewed_by に入れる値
  REVIEWED_BY: { AUTO: 'auto', ADMIN: 'admin' },
  // id の接頭辞
  ID_PREFIX: { BUILDING: 'B', CHANGE: 'C', AREA: 'A' },

  // 上限値(architecture.md §3.6)
  UNIT_MAX: 50,
  BUILDING_MAX: 2000,
  UNIT_TOTAL_MAX: 10000,
  NAME_MAX_LEN: 50,
  LABEL_MAX_LEN: 20,
  FLOOR_MAX: 99,
  MEMO_MAX_LEN: 1000,
  DUPLICATE_WARN_M: 15,
  AREA_MAX: 100,          // 有効な大区域の数(仮)
  SUBAREA_MAX: 500,       // 有効な小区域の総数(仮)
  AREA_NAME_MAX_LEN: 30,  // 区域名(仮)
  VERTEX_MAX: 500,        // 区域1つの頂点数(仮)
  VERTEX_MIN: 3,
  SORT_ORDER_MAX: 9999,
  GEO_EPS: 1e-6,          // 図形判定の誤差許容(度。約0.1m)。座標は小数6桁に丸めて保存するため、その誤差を許す
  TERRITORY_DEFAULT_NAME: '会衆エリア',

  ID_RE: /^[A-Za-z0-9-]{1,40}$/,
  REQUEST_ID_RE: /^[A-Za-z0-9-]{8,64}$/,

  // Script Properties キー名
  PROP_KEYS: { MAPS_API_KEY: 'MAPS_API_KEY', SPREADSHEET_ID: 'SPREADSHEET_ID', ADMIN_EMAILS: 'ADMIN_EMAILS' },

  // 地図初期表示。ユーザー提供座標(2026-08-30)。区域が1つも無い状態(初期化直後)の初期表示にだけ使う
  MAP: {
    CENTER: { lat: 34.05948672728006, lng: 131.8165551989135 },
    ZOOM: 15,
  },

  // 文字列として扱う列(書式「テキスト」)。部屋番号 0101 が数値に、1-2 が日付に変わるのを防ぐ
  TEXT_COLS: { buildings: [2], units: [4], visits: [5], changes: [5], areas: [4, 6] },

  LOCK_TIMEOUT_MS: 10000,
};

// 記録の結果 → 部屋の状態。値が同じ文字列であることに暗黙に頼らず、enum から組み立てる
CONFIG.RESULT_TO_STATUS = {};
CONFIG.RESULT_TO_STATUS[CONFIG.RESULT.MET] = CONFIG.STATUS.MET;
CONFIG.RESULT_TO_STATUS[CONFIG.RESULT.VACANT] = CONFIG.STATUS.VACANT;
CONFIG.RESULT_TO_STATUS[CONFIG.RESULT.NOT_VISITED] = CONFIG.STATUS.NOT_VISITED;
