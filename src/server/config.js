/**
 * [config] 定数・enum の一元管理。ロジックは持たない。
 * シート名・列定義・状態enum・地図初期位置・Script Property キー名をここに集約する。
 */
var CONFIG = {
  SHEETS: {
    MARKERS: 'markers',
    VISITS: 'visits',
  },

  // markers 列(1-based: A=1)
  MARKERS_COL: { ID: 1, NAME: 2, LAT: 3, LNG: 4, STATUS: 5, DO_NOT_VISIT: 6 },
  MARKERS_HEADER: ['id', 'name', 'lat', 'lng', 'status', 'do_not_visit'],

  // visits 列(1-based)
  VISITS_COL: { MARKER_ID: 1, TIMESTAMP: 2, RECORDED_BY: 3, RESULT: 4, MEMO: 5 },
  VISITS_HEADER: ['marker_id', 'timestamp', 'recorded_by', 'result', 'memo'],

  // 状態 enum(markers.status)。フェーズ1は未訪問/会えた の2値
  STATUS: { NOT_VISITED: 'not_visited', MET: 'met', VACANT: 'vacant' },
  // 訪問結果 enum(visits.result)。会えた(met) / 空き家(vacant)
  RESULT: { MET: 'met', VACANT: 'vacant' },

  // Script Properties キー名
  PROP_KEYS: { MAPS_API_KEY: 'MAPS_API_KEY', SPREADSHEET_ID: 'SPREADSHEET_ID' },

  // 地図初期表示(区域中心)。ユーザー提供座標(2026-08-30)
  MAP: {
    CENTER: { lat: 34.05948672728006, lng: 131.8165551989135 },
    ZOOM: 15,
  },

  MEMO_MAX_LEN: 1000,
  LOCK_TIMEOUT_MS: 10000,
};
