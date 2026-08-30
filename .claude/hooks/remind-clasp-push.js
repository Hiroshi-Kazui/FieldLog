#!/usr/bin/env node
/**
 * PreToolUse(Bash|PowerShell) 助言 — `clasp push` 実行前に /review-gate を促す。
 * 非ブロッキング(exit 0, additionalContext のみ)。ワークフロー(CLAUDE.md)の
 * 「Critical/High 解消 → clasp push」を思い出させるためのリマインド。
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
  const command = String(input.command || '');
  if (!/clasp\s+push/.test(command)) process.exit(0);

  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        additionalContext:
          '[ワークフロー確認] clasp push の前に /review-gate を実行し、' +
          'Critical/High の指摘をすべて解消済みか確認してください(CLAUDE.md 開発ワークフロー §3)。',
      },
    })
  );
  process.exit(0);
})();
