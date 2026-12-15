// 웹(public/)과 안드로이드 앱(app/www/)이 같은 화면을 쓰도록 앱 자산을 맞춰 준다.
//   node scripts/sync-app.js
// public/ 의 HTML·JS·CSS·데이터를 app/www/ 로 복사하면서,
// Capacitor(https://localhost) 번들 안에서도 열리도록 절대 경로를 상대 경로로 바꾼다.
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PUB = path.join(ROOT, 'public');
const APP = path.join(ROOT, 'app', 'www');

const COPY = ['app.js', 'style.css', 'privacy.html', 'about.html', 'sw.js', 'manifest.webmanifest'];

function rewriteHtml(html) {
  return html
    // 앱 번들 안에서는 "/" 가 capacitor://localhost 루트이므로 상대 경로가 안전하다.
    .replace(/(href|src)="\/(style\.css|app\.js|privacy\.html|about\.html|icons\/[^"]+)"/g, '$1="$2"')
    .replace(/\n<link rel="manifest" href="[^"]+">/, '')
    .replace(/\n<link rel="canonical" href="[^"]+">/, '')
    .replace(/\n<meta property="og:[^>]+>/g, '')
    // 앱 번들에는 SEO 정적 페이지(/r/...)가 없으므로 그 안내 카드도 뺀다.
    .replace(/\n\s*<section class="card" id="guide-section">[\s\S]*?<\/section>/, '');
}

function main() {
  fs.mkdirSync(APP, { recursive: true });
  fs.mkdirSync(path.join(APP, 'data'), { recursive: true });
  fs.mkdirSync(path.join(APP, 'icons'), { recursive: true });

  const html = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
  fs.writeFileSync(path.join(APP, 'index.html'), rewriteHtml(html));

  for (const f of COPY) {
    if (f === 'manifest.webmanifest') continue;
    fs.copyFileSync(path.join(PUB, f), path.join(APP, f));
  }
  for (const f of fs.readdirSync(path.join(PUB, 'icons'))) {
    fs.copyFileSync(path.join(PUB, 'icons', f), path.join(APP, 'icons', f));
  }
  // 앱은 지역·항목 데이터를 번들에 넣어 오프라인에서도 검색·선택이 되게 한다.
  for (const f of ['regions.json', 'items.json', 'meta.json']) {
    fs.copyFileSync(path.join(PUB, 'data', f), path.join(APP, 'data', f));
  }
  console.log('app/www 동기화 완료');
}

main();
