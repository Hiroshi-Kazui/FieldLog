/**
 * [api] google.script.run の受け口。入力検証 → service/repository 委譲 → エンベロープ化。
 * 公開関数(クライアントが呼ぶ): getAreas / getAreaDetail / getAreasForEdit / getUnassignedBuildings / submitChange / recordVisit / setVisitRefusal。
 * 戻り値は必ず { ok:true, data } または { ok:false, error:{ code, message } }。
 * 内部ヘルパーは末尾 `_` で非公開にする。
 */

function ok_(data) {
  return { ok: true, data: data };
}

function err_(code, message) {
  return { ok: false, error: { code: code, message: message } };
}

/** repository の建物と部屋を、クライアント表示用の1件に結合する(無効なら null)。 */
function toBuildingView_(building, units) {
  if (!building) return null;
  return joinBuildingsUnits_([building], units)[0] || null;
}

/** service の純粋関数を repository に渡すための束(repository から service を直接呼ばないため)。 */
function serviceHooks_() {
  return {
    isAreaChange: isAreaChange_,
    findArea: findAreaFor_,
    assignAll: assignAllBuildings_,
    checkArea: checkAreaConstraints_,
    needsReassign: needsReassign_,
  };
}

/**
 * 区域の一覧(会衆エリア・大区域・小区域。境界の頂点は含めず、名前・並び順・外接矩形のみ)。
 * data = { areas: [{ id, level, parentId, name, sortOrder, bbox }] }
 */
function getAreas() {
  try {
    return ok_({ areas: summarizeAreas_(readLiveAreas_()) });
  } catch (e) {
    return err_(errorCode_(e), userMessage_(e));
  }
}

/**
 * 大区域1つ分の詳細。input = { areaId }。
 * data = { territory, areas, subareas, buildings }(会衆エリアと全大区域の境界も返す。未割り当て表示のため)
 */
function getAreaDetail(input) {
  try {
    if (!isPlainObject_(input) || !isValidId_(input.areaId)) return err_('INVALID_INPUT', 'areaId が不正です');
    var detail = buildAreaDetail_(input.areaId, readLiveAreas_(), readBuildings_(), readUnits_());
    if (!detail) return err_('AREA_NOT_FOUND', userMessage_(new Error('AREA_NOT_FOUND')));
    return ok_(detail);
  } catch (e) {
    return err_(errorCode_(e), userMessage_(e));
  }
}

/**
 * 区域の編集画面用(管理者のみ): 全区域の境界と、区域ごとの建物の数。
 * data = { areas: [{ id, level, parentId, name, sortOrder, bbox, path, buildingCount }] }
 */
function getAreasForEdit() {
  try {
    if (!isAdmin_(getActiveUserEmail_(), getAdminEmails_())) return err_('FORBIDDEN', userMessage_(new Error('FORBIDDEN')));
    return ok_({ areas: buildAreasForEdit_(readLiveAreas_(), readBuildings_()) });
  } catch (e) {
    return err_(errorCode_(e), userMessage_(e));
  }
}

/**
 * 未所属の建物の一覧(管理者のみ。区域の編集画面で、区域を直すべき建物を示すため)。
 * data = { buildings: [{ id, name, kind, lat, lng, unitCount }] }
 */
function getUnassignedBuildings() {
  try {
    if (!isAdmin_(getActiveUserEmail_(), getAdminEmails_())) return err_('FORBIDDEN', userMessage_(new Error('FORBIDDEN')));
    return ok_({ buildings: listUnassignedBuildings_(readBuildings_(), readUnits_()) });
  } catch (e) {
    return err_(errorCode_(e), userMessage_(e));
  }
}

/**
 * 建物・部屋の作成/修正/削除(変更要求)。
 * input = { type, requestId, payload }。changes に記録してから適用する(architecture.md §3.5)。
 * data = { changeId, status, buildingId, building }。building は適用後の建物(削除なら null)。
 */
function submitChange(input) {
  try {
    var email = getActiveUserEmail_();
    // 区域の変更は管理者のみ。判定は毎回サーバーで行う(クライアントの管理者フラグは画面の出し分け用)。
    // 権限のない要求に重い検証(境界の自己交差判定)をさせないよう、入力検証より先に確認する
    if (isPlainObject_(input) && isAreaChange_(input.type) && !isAdmin_(email, getAdminEmails_())) {
      return err_('FORBIDDEN', userMessage_(new Error('FORBIDDEN')));
    }
    var errors = validateChangeInput_(input);
    if (errors.length) return err_('INVALID_INPUT', errors.join(' / '));
    var change = buildChange_(input);
    var res = submitChange_(change, email, serviceHooks_());
    if (isAreaChange_(input.type)) {
      return ok_({
        changeId: res.changeId,
        status: res.status,
        targetId: res.targetId,
        area: res.area ? toAreaView_(res.area, true) : null, // 削除した場合は null
        reassigned: res.reassigned, // 同じ request_id の再送では null
      });
    }
    return ok_({
      changeId: res.changeId,
      status: res.status,
      buildingId: res.targetId,
      building: toBuildingView_(res.building, res.units),
    });
  } catch (e) {
    return err_(errorCode_(e), userMessage_(e));
  }
}

/** 部屋の訪問記録(会えた / 空き家 / 未訪問に戻す)を保存し、部屋の状態を更新する。 */
function recordVisit(input) {
  try {
    var errors = validateRecordInput_(input);
    if (errors.length) return err_('INVALID_INPUT', errors.join(' / '));
    var rec = buildVisitRecord_(input);
    return ok_(appendVisitAndSetUnitStatus_(rec.unitId, rec.memo, getActiveUserEmail_(), rec.result));
  } catch (e) {
    return err_(errorCode_(e), userMessage_(e));
  }
}

/** 部屋の訪問拒否フラグを設定/解除する。 */
function setVisitRefusal(input) {
  try {
    var errors = validateRefusalInput_(input);
    if (errors.length) return err_('INVALID_INPUT', errors.join(' / '));
    return ok_(setUnitDoNotVisit_(input.unitId, input.flag));
  } catch (e) {
    return err_(errorCode_(e), userMessage_(e));
  }
}

/** entry(doGet)用。APIキーと画面の設定値を返す。非公開(クライアントには doGet が注入する)。 */
function getBootstrap_() {
  var base = {
    map: CONFIG.MAP,
    status: CONFIG.STATUS,
    kind: CONFIG.KIND,
    changeType: CONFIG.CHANGE_TYPE,
    changeStatus: CONFIG.CHANGE_STATUS,
    level: CONFIG.LEVEL,
    isAdmin: false,
    limits: {
      unitMax: CONFIG.UNIT_MAX,
      nameMaxLen: CONFIG.NAME_MAX_LEN,
      labelMaxLen: CONFIG.LABEL_MAX_LEN,
      floorMax: CONFIG.FLOOR_MAX,
      memoMaxLen: CONFIG.MEMO_MAX_LEN,
      duplicateWarnM: CONFIG.DUPLICATE_WARN_M,
      areaNameMaxLen: CONFIG.AREA_NAME_MAX_LEN,
      vertexMax: CONFIG.VERTEX_MAX,
      vertexMin: CONFIG.VERTEX_MIN,
      sortOrderMax: CONFIG.SORT_ORDER_MAX,
      geoEps: CONFIG.GEO_EPS,
      innerOffsetFactor: INNER_OFFSET_FACTOR_,
    },
  };
  try {
    base.isAdmin = isAdmin_(getActiveUserEmail_(), getAdminEmails_());
  } catch (e) {
    base.isAdmin = false;
  }
  try {
    base.apiKey = getMapsApiKey_();
  } catch (e) {
    base.apiKey = '';
  }
  return base;
}

/**
 * 内部エラー(repository が投げる詳細コード)→ クライアントに返すコード。
 * 詳細コードはメッセージの出し分けにだけ使い、返すコードはまとめる。詳細は利用者に漏らさない。
 */
var ERROR_CODE_MAP_ = {
  LOCK_TIMEOUT: 'LOCK_TIMEOUT',
  BUILDING_NOT_FOUND: 'BUILDING_NOT_FOUND',
  UNIT_NOT_FOUND: 'UNIT_NOT_FOUND',
  DUPLICATE_LABEL: 'DUPLICATE_LABEL',
  LIMIT_UNITS_PER_BUILDING: 'LIMIT_EXCEEDED',
  LIMIT_BUILDINGS: 'LIMIT_EXCEEDED',
  LIMIT_TOTAL_UNITS: 'LIMIT_EXCEEDED',
  INVALID_RESULT: 'INVALID_INPUT',
  CONSTRAINT_TO_HOUSE: 'CONSTRAINT',
  CONSTRAINT_NOT_APARTMENT: 'CONSTRAINT',
  CONSTRAINT_HOUSE_UNIT: 'CONSTRAINT',
  REQUEST_ID_REUSED: 'INVALID_INPUT',
  OUT_OF_AREA: 'OUT_OF_AREA',
  AREA_NOT_FOUND: 'AREA_NOT_FOUND',
  LIMIT_AREAS: 'LIMIT_EXCEEDED',
  CONSTRAINT_NO_TERRITORY: 'CONSTRAINT',
  CONSTRAINT_OUTSIDE_PARENT: 'CONSTRAINT',
  CONSTRAINT_OVERLAP: 'CONSTRAINT',
  CONSTRAINT_CHILD_OUTSIDE: 'CONSTRAINT',
  NOT_SUPPORTED: 'NOT_SUPPORTED',
  FORBIDDEN: 'FORBIDDEN',
  SPREADSHEET_ID_MISSING: 'NOT_INITIALIZED',
  SHEET_NOT_FOUND: 'NOT_INITIALIZED',
};

function errorDetail_(e) {
  var m = e && e.message ? e.message : '';
  return Object.prototype.hasOwnProperty.call(ERROR_CODE_MAP_, m) ? m : 'INTERNAL';
}

function errorCode_(e) {
  var d = errorDetail_(e);
  return d === 'INTERNAL' ? 'INTERNAL' : ERROR_CODE_MAP_[d];
}

/** 利用者向けメッセージ。内部情報(スタックトレース/シート構造)は含めない。 */
function userMessage_(e) {
  switch (errorDetail_(e)) {
    case 'LOCK_TIMEOUT':
      return '混み合っています。少し待ってから、もう一度お試しください。';
    case 'BUILDING_NOT_FOUND':
      return '対象の建物が見つかりませんでした(削除された可能性があります)。地図を再読み込みしてください。';
    case 'UNIT_NOT_FOUND':
      return '対象の部屋が見つかりませんでした(削除された可能性があります)。地図を再読み込みしてください。';
    case 'DUPLICATE_LABEL':
      return '同じ建物に同じ部屋番号があります。別の番号にしてください。';
    case 'LIMIT_UNITS_PER_BUILDING':
      return '1棟に登録できる部屋は' + CONFIG.UNIT_MAX + 'までです。';
    case 'LIMIT_BUILDINGS':
      return '登録できる建物の数の上限(' + CONFIG.BUILDING_MAX + ')に達しています。管理者にお問い合わせください。';
    case 'LIMIT_TOTAL_UNITS':
      return '登録できる部屋の総数の上限(' + CONFIG.UNIT_TOTAL_MAX + ')に達しています。管理者にお問い合わせください。';
    case 'CONSTRAINT_TO_HOUSE':
      return '部屋が2つ以上あるため一戸建てにできません。先に部屋を1つ以下に減らしてください。';
    case 'CONSTRAINT_NOT_APARTMENT':
    case 'CONSTRAINT_HOUSE_UNIT':
      return 'この建物は一戸建てのため、部屋の追加・修正・削除はできません。地図を再読み込みしてください。';
    case 'OUT_OF_AREA':
      return '小区域の外(未割り当てのエリアを含む)には建物を置けません。境界の誤りなら管理者に連絡してください。';
    case 'AREA_NOT_FOUND':
      return '対象の区域が見つかりませんでした(削除された可能性があります)。区域を選び直してください。';
    case 'LIMIT_AREAS':
      return '登録できる区域の数の上限に達しています。';
    case 'CONSTRAINT_NO_TERRITORY':
      return '先に会衆エリアの境界を作成してください。';
    case 'CONSTRAINT_OUTSIDE_PARENT':
      return '区域が親の区域(会衆エリアまたは大区域)からはみ出しています。';
    case 'CONSTRAINT_OVERLAP':
      return '他の区域と重なっています。境界を接する形にしてください。';
    case 'CONSTRAINT_CHILD_OUTSIDE':
      return 'この境界では、中の区域がはみ出してしまいます。中の区域を含む形にしてください。';
    case 'REQUEST_ID_REUSED':
      return '送信内容に問題がありました。画面を閉じて、もう一度操作してください。';
    case 'NOT_SUPPORTED':
      return 'この操作は現在受け付けていません。管理者にお問い合わせください。';
    case 'FORBIDDEN':
      return 'この操作を行う権限がありません。';
    case 'INVALID_RESULT':
      return '記録の種類が正しくありません。画面を再読み込みしてください。';
    case 'SPREADSHEET_ID_MISSING':
    case 'SHEET_NOT_FOUND':
      return 'データの初期化が未完了です。管理者にお問い合わせください。';
    default:
      return '処理に失敗しました。時間をおいて、もう一度お試しください。';
  }
}
