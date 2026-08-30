#!/usr/bin/env node
/**
 * PostToolUse(Write|Edit) 助言 — client/*.html に innerHTML / <?!= を検出したら注意喚起。
 * 非ブロッキング(exit 0, additionalContext のみ)。include() 等の静的合成は正当なので
 * ブロックせず、「ユーザー入力を含むなら textContent/エスケープに」と促すだけにする。
 */
'use strict';

function readStdin() {
  return new Promise((resolve) => {
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => (buf += c));
    process.stdin.on('end', () => resolve(buf));
    setTimeout(() => resolve(buf), 5000);
  });
}

(async () => {
  let data;
  try {
    data = JSON.parse((await readStdin()) || '{}');
  } catch {
    process.exit(0);
  }
  const input = data.tool_input || {};
  const filePath = String(input.file_path || '').replace(/\\/g, '/');
  if (!/\/src\/client\/.*\.html$/i.test(filePath)) process.exit(0);

  const text = String(input.content != null ? input.content : input.new_string || '');
  const hits = [];
  if (/\.innerHTML\s*=/.test(text)) hits.push('innerHTML への代入');
  if (/<\?!=/.test(text)) hits.push('<?!= (エスケープなしテンプレート出力)');
  if (!hits.length) process.exit(0);

  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PostToolUse',
        additionalContext:
          `[XSS 注意] ${filePath} に ${hits.join(' / ')} を検出。` +
          'memo/name 等ユーザー入力を含む場合は textContent / エスケープ経由に直すこと' +
          '(architecture.md §4-4)。include() 等の静的合成なら問題なし。',
      },
    })
  );
  process.exit(0);
})();
