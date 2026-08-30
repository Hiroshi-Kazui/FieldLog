#!/usr/bin/env node
/**
 * PreToolUse(Write|Edit) ガード — FieldLog セキュリティ非交渉事項の機械的強制。
 * ブロック条件(exit 2):
 *   1. Maps API キー等の秘密情報をコードに直書き (architecture.md §1-3)
 *   2. appsscript.json に匿名アクセス設定 (セキュリティ非交渉 §1 / architecture.md §4-1)
 * それ以外は素通し(exit 0)。誤検知を避けるため、実キー形式など高信頼パターンのみ判定する。
 */
'use strict';

function readStdin() {
  return new Promise((resolve) => {
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => (buf += c));
    process.stdin.on('end', () => resolve(buf));
    // stdin が来ない環境でもハングしないよう保険
    setTimeout(() => resolve(buf), 5000);
  });
}

function deny(reason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    })
  );
  process.exit(2);
}

(async () => {
  let data;
  try {
    data = JSON.parse((await readStdin()) || '{}');
  } catch {
    process.exit(0); // 解析不能なら介入しない
  }
  const input = data.tool_input || {};
  const filePath = String(input.file_path || '');
  // Write は content、Edit は new_string に本文が入る
  const text = String(input.content != null ? input.content : input.new_string || '');
  if (!text) process.exit(0);

  // 1. Google API キーの実形式(AIza + 35文字)。通常のコードには出現しない
  if (/AIza[0-9A-Za-z_-]{35}/.test(text)) {
    deny(
      'Maps API キーをコードに直書きしています。architecture.md §1-3 に従い ' +
        'Script Properties(MAPS_API_KEY)経由にしてください。リポジトリに秘密情報をコミットしない。'
    );
  }

  // 2. appsscript.json への匿名アクセス設定
  if (/appsscript\.json$/i.test(filePath) && /ANYONE_ANONYMOUS/.test(text)) {
    deny(
      'appsscript.json に匿名アクセス(ANYONE_ANONYMOUS)を設定しています。' +
        'FieldLog は Google ログイン必須(セキュリティ非交渉 §1)。この設定は禁止です。'
    );
  }

  process.exit(0);
})();
