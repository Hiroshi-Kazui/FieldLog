/**
 * [api] google.script.run の受け口。入力検証 → service/repository 委譲 → エンベロープ化。
 * 公開関数(クライアントが呼ぶ): getMarkers / recordVisit / setVisitRefusal。
 * 戻り値は必ず { ok:true, data } または { ok:false, error:{ code, message } }。
 * 内部ヘルパーは末尾 `_` で非公開にする。
 */

function ok_(data) {
  return { ok: true, data: data };
}

function err_(code, message) {
  return { ok: false, error: { code: code, message: message } };
}

/** マーカー一覧と地図設定を返す。 */
function getMarkers() {
  try {
    return ok_({ markers: readMarkers_() });
  } catch (e) {
    return err_(errorCode_(e), userMessage_(e));
  }
}

/** 「会えた」記録を保存し、status を met に更新する。 */
function recordVisit(input) {
  try {
    var errors = validateRecordInput_(input);
    if (errors.length) return err_('INVALID_INPUT', errors.join(' / '));
    var rec = buildVisitRecord_(input);
    var email = getActiveUserEmail_();
    return ok_(appendVisitAndSetStatus_(rec.markerId, rec.memo, email, rec.result));
  } catch (e) {
    return err_(errorCode_(e), userMessage_(e));
  }
}

/** 訪問拒否フラグを設定/解除する。 */
function setVisitRefusal(input) {
  try {
    var errors = validateRefusalInput_(input);
    if (errors.length) return err_('INVALID_INPUT', errors.join(' / '));
    return ok_(setDoNotVisit_(input.markerId, input.flag));
  } catch (e) {
    return err_(errorCode_(e), userMessage_(e));
  }
}

/** entry(doGet)用。APIキーと地図設定を返す。非公開(クライアントには doGet が注入する)。 */
function getBootstrap_() {
  try {
    return { apiKey: getMapsApiKey_(), map: CONFIG.MAP, status: CONFIG.STATUS, memoMaxLen: CONFIG.MEMO_MAX_LEN };
  } catch (e) {
    return { apiKey: '', map: CONFIG.MAP, status: CONFIG.STATUS, memoMaxLen: CONFIG.MEMO_MAX_LEN };
  }
}

/** 内部エラー → エラーコード。詳細は利用者に漏らさない。 */
function errorCode_(e) {
  var m = e && e.message ? e.message : '';
  if (m === 'LOCK_TIMEOUT') return 'LOCK_TIMEOUT';
  if (m === 'MARKER_NOT_FOUND') return 'MARKER_NOT_FOUND';
  if (m === 'SPREADSHEET_ID_MISSING' || m === 'SHEET_NOT_FOUND') return 'NOT_INITIALIZED';
  return 'INTERNAL';
}

/** 利用者向けメッセージ。内部情報(スタックトレース/シート構造)は含めない。 */
function userMessage_(e) {
  switch (errorCode_(e)) {
    case 'LOCK_TIMEOUT':
      return '混み合っています。少し待ってから、もう一度お試しください。';
    case 'MARKER_NOT_FOUND':
      return '対象の訪問先が見つかりませんでした。';
    case 'NOT_INITIALIZED':
      return 'データの初期化が未完了です。管理者にお問い合わせください。';
    default:
      return '処理に失敗しました。時間をおいて、もう一度お試しください。';
  }
}
