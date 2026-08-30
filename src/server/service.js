/**
 * [service] 業務ロジック(検証・整形)。純粋関数のみ。
 * GASグローバル(SpreadsheetApp / LockService / Session / PropertiesService)は使わない。
 */

/** 訪問記録入力の検証。エラーメッセージ配列を返す(空なら妥当)。 */
function validateRecordInput_(input) {
  var errors = [];
  if (!input || typeof input !== 'object') {
    errors.push('入力が不正です');
    return errors;
  }
  if (!input.markerId || typeof input.markerId !== 'string') {
    errors.push('markerId が不正です');
  }
  if (input.result !== CONFIG.RESULT.MET && input.result !== CONFIG.RESULT.VACANT) {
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
  if (!input || typeof input !== 'object') {
    errors.push('入力が不正です');
    return errors;
  }
  if (!input.markerId || typeof input.markerId !== 'string') {
    errors.push('markerId が不正です');
  }
  if (typeof input.flag !== 'boolean') {
    errors.push('flag が不正です');
  }
  return errors;
}

/**
 * スプレッドシート数式インジェクション対策。
 * 先頭が = + - @ タブ CR の文字列はセルで数式解釈されるため、' を前置して文字列固定する。
 */
function neutralizeFormula_(s) {
  s = String(s == null ? '' : s);
  return /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
}

/** 保存用の記録オブジェクトを組み立てる(memo のトリム・上限適用・数式無害化)。 */
function buildVisitRecord_(input) {
  var memo = input.memo == null ? '' : String(input.memo);
  return {
    markerId: String(input.markerId),
    result: input.result,
    // 無害化で先頭 ' が付いても上限を超えないよう再スライス
    memo: neutralizeFormula_(memo.slice(0, CONFIG.MEMO_MAX_LEN)).slice(0, CONFIG.MEMO_MAX_LEN),
  };
}
