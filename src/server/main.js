/**
 * [entry] doGet のみ。テンプレート合成 + APIキー・設定値の注入。
 * 業務ロジック・シートアクセスは持たない。設定は api 層(getBootstrap_)から得る。
 */

function doGet() {
  var boot = getBootstrap_();
  var tmpl = HtmlService.createTemplateFromFile('client/index');
  tmpl.apiKey = boot.apiKey;
  // 以下はサーバー制御値(ユーザー入力ではない)。JSON として埋め込む
  tmpl.mapConfig = JSON.stringify(boot.map);
  tmpl.statusEnum = JSON.stringify(boot.status);
  tmpl.kindEnum = JSON.stringify(boot.kind);
  tmpl.changeType = JSON.stringify(boot.changeType);
  tmpl.changeStatus = JSON.stringify(boot.changeStatus);
  tmpl.levelEnum = JSON.stringify(boot.level);
  tmpl.isAdmin = JSON.stringify(!!boot.isAdmin);
  tmpl.limits = JSON.stringify(boot.limits);
  tmpl.memoMaxLen = boot.limits.memoMaxLen;
  return tmpl
    .evaluate()
    .setTitle('FieldLog')
    .addMetaTag(
      'viewport',
      'width=device-width, initial-scale=1, viewport-fit=cover'
    );
}

/** クライアントHTMLの include ヘルパー(テンプレート合成用)。 */
function include_(path) {
  return HtmlService.createHtmlOutputFromFile(path).getContent();
}
