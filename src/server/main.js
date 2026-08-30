/**
 * [entry] doGet のみ。テンプレート合成 + APIキー注入。
 * 業務ロジック・シートアクセスは持たない。設定は api 層(getBootstrap_)から得る。
 */

function doGet() {
  var boot = getBootstrap_();
  var tmpl = HtmlService.createTemplateFromFile('client/index');
  tmpl.apiKey = boot.apiKey;
  tmpl.mapConfig = JSON.stringify(boot.map);
  tmpl.statusEnum = JSON.stringify(boot.status);
  tmpl.memoMaxLen = boot.memoMaxLen;
  return tmpl
    .evaluate()
    .setTitle('FieldLog')
    .addMetaTag(
      'viewport',
      'width=device-width, initial-scale=1, viewport-fit=cover'
    );
}

/** クライアントHTMLの include ヘルパー(テンプレート合成用)。 */
function include(path) {
  return HtmlService.createHtmlOutputFromFile(path).getContent();
}
