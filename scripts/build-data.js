// 정적 데이터 생성 스크립트
//   node scripts/build-data.js            시도·시군구 + 항목 카탈로그만 생성
//   node scripts/build-data.js --seo      위 데이터 + SEO 정적 페이지·사이트맵 생성
//
// 심평원 API를 빌드 시점에 한 번 호출해 public/data/*.json 과
// public/r/{지역}/{항목}.html 을 만들어 둔다. 이렇게 하면 앱이 처음 뜰 때
// 심평원·Render 왕복이 없어 바로 그려진다.
'use strict';

const fs = require('fs');
const path = require('path');
const {
  fetchSidoList,
  fetchSgguList,
  fetchItemCatalog,
  fetchPricePage,
} = require('../lib/hira');
const seoContent = require('../lib/seo-content');

const ROOT = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(PUBLIC_DIR, 'data');
const SITE_URL = process.env.SITE_URL || 'https://hira-npay.onrender.com';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj));
  const kb = (fs.statSync(file).size / 1024).toFixed(1);
  console.log('  wrote', path.relative(ROOT, file), kb + 'KB');
}

function leafName(fullName) {
  const parts = String(fullName || '').split('/');
  return parts[parts.length - 1].trim();
}

async function buildRegions() {
  console.log('시도·시군구 수집…');
  const sido = await fetchSidoList();
  const sggu = {};
  for (const s of sido) {
    sggu[s.commCd] = (await fetchSgguList(s.commCd)).map((x) => ({ c: x.commCd, n: x.commCdNm }));
    await sleep(120);
  }
  const out = {
    generatedAt: new Date().toISOString(),
    sido: sido.map((s) => ({ c: s.commCd, n: s.commCdNm })),
    sggu,
  };
  writeJson(path.join(DATA_DIR, 'regions.json'), out);
  return out;
}

async function buildItems() {
  console.log('항목 카탈로그 수집…');
  const rows = await fetchItemCatalog();
  const items = rows
    .filter((r) => r.npayCd && r.npayKorNm)
    .map((r) => ({
      c: r.npayCd,
      n: leafName(r.npayKorNm),
      p: r.hiNpayCd || '',
      t: r.npayKorNm,
      l: Number(r.lvl || 0),
    }));
  const out = { generatedAt: new Date().toISOString(), count: items.length, items };
  writeJson(path.join(DATA_DIR, 'items.json'), out);
  return out;
}

// ---------------- SEO 정적 페이지 ----------------

// 지역 슬러그: 시도 코드 → URL 조각
const SIDO_SLUG = {
  '11': 'seoul', '21': 'busan', '22': 'incheon', '23': 'daegu', '25': 'daejeon',
  '26': 'ulsan', '31': 'gyeonggi', '32': 'gangwon', '33': 'chungbuk', '34': 'chungnam',
  '35': 'jeonbuk', '36': 'gwangju-jeonnam', '37': 'gyeongbuk', '38': 'gyeongnam',
  '39': 'jeju', '41': 'sejong',
};
const SIDO_LABEL = {
  '11': '서울', '21': '부산', '22': '인천', '23': '대구', '25': '대전', '26': '울산',
  '31': '경기', '32': '강원', '33': '충북', '34': '충남', '35': '전북', '36': '광주·전남',
  '37': '경북', '38': '경남', '39': '제주', '41': '세종',
};

// SEO 페이지로 만들 (지역 × 항목) 조합. 항목 코드는 심평원 비급여 코드다.
// 항목 이름·설명 문구는 뮤즈 검수 전 초안이며, config/seo-pages.json 에서 고칠 수 있다.
const SEO_REGIONS = ['11', '31', '22', '21', '23']; // 서울·경기·인천·부산·대구
const SEO_ITEMS = [
  { code: '1180Z010', slug: 'dental-implant' },   // 치과임플란트(1치당)
  { code: 'MX1220000', slug: 'manual-therapy' },  // 도수치료
  { code: '1032A', slug: 'mri' },                 // MRI(기본검사)
  { code: '2Z9610001', slug: 'lasik' },           // 레이저각막절삭성형술(라식)
  { code: 'SZ0840000', slug: 'shockwave' },       // 체외충격파치료
  { code: '1991A', slug: 'hair-transplant' },     // 모발이식술료
];
const DEFAULT_SEO_PAGES = SEO_REGIONS.flatMap((sidoCd) =>
  SEO_ITEMS.map((it) => ({ sidoCd, itemCode: it.code, slug: it.slug }))
);

function loadSeoConfig() {
  const file = path.join(ROOT, 'config', 'seo-pages.json');
  if (fs.existsSync(file)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(cfg.pages) && cfg.pages.length) {
        return { pages: cfg.pages, siteUrl: cfg.siteUrl || SITE_URL };
      }
    } catch (e) {
      console.warn('config/seo-pages.json 파싱 실패, 기본값 사용:', e.message);
    }
  }
  return { pages: DEFAULT_SEO_PAGES, siteUrl: SITE_URL };
}

// 그룹 항목이면 실제 가격이 있는 하위 항목 코드를 모두 모은다.
function priceCodesFor(itemCode, itemIndex) {
  const kids = itemIndex.children.get(itemCode);
  if (!kids || kids.length === 0) return [itemCode];
  const out = [];
  for (const k of kids) out.push(...priceCodesFor(k, itemIndex));
  return out;
}

function buildItemIndex(items) {
  const byCode = new Map(items.map((i) => [i.c, i]));
  const children = new Map();
  for (const it of items) {
    if (it.p && byCode.has(it.p)) {
      if (!children.has(it.p)) children.set(it.p, []);
      children.get(it.p).push(it.c);
    }
  }
  return { byCode, children };
}

const esc = seoContent.esc;

const won = (n) => (n == null || n === '' ? '-' : Number(n).toLocaleString('ko-KR') + '원');

// 최저가순 1페이지(100건)를 받아 전체 건수와 상위 20곳을 만든다.
async function fetchSnapshot({ sidoCd, itemCode, itemIndex }) {
  const codes = priceCodesFor(itemCode, itemIndex);
  const data = await fetchPricePage({
    sidoCd,
    sgguCd: '',
    npayCds: codes.join(','),
    schType: 'npay',
    sortOrd: 'minPrcUp',
    pageRowCount: '100',
    currentPageIndex: '1',
    totalRowCount: '0',
    viewPageCount: '5',
  });
  const rows = data.dsNpayDamtPubList || [];
  const total = parseInt((data.dmParam && data.dmParam.totalRowCount) || '0', 10);
  const pubYm = rows[0] ? rows[0].pubYm : null;
  return { codes, rows, total, pubYm };
}

function renderSeoPage({ page, sidoCd, sidoNm, itemName, snapshot, allPages, siteUrl }) {
  const priceList = snapshot.rows
    .slice(0, 20)
    .map((r) => ({
      yadmNm: r.yadmNm,
      clCdNm: r.clCdNm,
      npayCdNm: r.npayCdNm,
      minPrc: r.minPrc,
      maxPrc: r.maxPrc,
      addr: r.addr,
      tel: r.yadmGdTelnoTxt || '',
    }));
  const title = page.title || sidoNm + ' ' + itemName + ' 비급여 진료비 병원별 비교';
  const desc = page.desc ||
    sidoNm + ' ' + itemName + ' 비급여 공시가격을 최저가순으로 비교합니다. ' +
    '건강보험심사평가원 공시 기준 ' + (snapshot.pubYm ? snapshot.pubYm.slice(0, 4) + '년 ' + Number(snapshot.pubYm.slice(4)) + '월' : '최신') +
    ', ' + snapshot.total.toLocaleString('ko-KR') + '건 중 최저가 상위 20곳.';
  const canonical = siteUrl + '/r/' + SIDO_SLUG[sidoCd] + '/' + page.slug;
  const boot = {
    region: { sidoCd, sidoNm },
    items: [{ code: page.itemCode, name: itemName, priceCodes: snapshot.codes }],
    pubYm: snapshot.pubYm,
  };

  const rowsHtml = priceList
    .map((r, i) => (
      '<tr>' +
      '<td class="rank">' + (i + 1) + '</td>' +
      '<td class="name"><a href="https://map.naver.com/v5/search/' + encodeURIComponent(r.yadmNm || '') + '" target="_blank" rel="noopener">' + esc(r.yadmNm) + '</a></td>' +
      '<td>' + esc(r.clCdNm || '-') + '</td>' +
      '<td>' + esc(r.npayCdNm || '-') + '</td>' +
      '<td class="num price-min">' + won(r.minPrc) + '</td>' +
      '<td class="num">' + won(r.maxPrc) + '</td>' +
      '<td class="addr">' + esc(r.addr || '-') + '</td>' +
      '<td class="tel">' + (r.tel ? '<a href="tel:' + esc(String(r.tel).replace(/[^0-9]/g, '')) + '">' + esc(r.tel) + '</a>' : '-') + '</td>' +
      '</tr>'
    ))
    .join('\n        ');

  const otherLinks = allPages
    .filter((p) => !(p.sidoCd === sidoCd && p.slug === page.slug))
    .slice(0, 12)
    .map((p) => '<li><a href="/r/' + SIDO_SLUG[p.sidoCd] + '/' + p.slug + '">' + esc(SIDO_LABEL[p.sidoCd] + ' ' + p.itemName) + '</a></li>')
    .join('');

  return `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} | 비급여 진료비 조회</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(canonical)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(canonical)}">
<meta property="og:type" content="article">
<meta property="og:image" content="${esc(siteUrl)}/icons/icon-512.png">
<meta name="theme-color" content="#1d6fb8">
${seoContent.headSnippet()}
<link rel="manifest" href="/manifest.webmanifest">
<link rel="icon" href="/icons/icon-192.png" sizes="192x192">
<link rel="apple-touch-icon" href="/icons/icon-192.png">
<link rel="stylesheet" href="/style.css">
${seoContent.faqJsonLd({ sidoNm, itemName, pubYm: snapshot.pubYm, canonical })}
<noscript><style>.no-js-hidden{display:none}</style></noscript>
</head>
<body data-page="seo">
<header>
  <h1>${esc(title)}</h1>
  <p class="subtitle">${esc(sidoNm)} 지역 의료기관이 건강보험심사평가원에 공시한 ${esc(itemName)} 가격을 최저가순으로 보여줍니다.</p>
</header>

<main>
  <section class="card">
    <div class="summary" id="summary">
      공시 <strong>${snapshot.total.toLocaleString('ko-KR')}건</strong>${priceList.length ? ' · 최저 <strong>' + won(priceList[0].minPrc) + '</strong>' : ''} · 공시 기준년월 <strong>${snapshot.pubYm ? snapshot.pubYm.slice(0, 4) + '년 ' + Number(snapshot.pubYm.slice(4)) + '월' : '-'}</strong>
    </div>
    <p class="hint">${esc(sidoNm)} 전체에서 ${esc(itemName)} 항목을 공시한 의료기관 중 최저가 상위 ${priceList.length}곳입니다. 동네 병원까지 좁혀 보려면 아래에서 시군구를 골라 조회하세요.</p>
    <div class="table-wrap">
      <table class="seo-table">
        <thead><tr><th>순위</th><th>병원명</th><th>종별</th><th>항목</th><th class="num">최저가</th><th class="num">최고가</th><th>주소</th><th>전화</th></tr></thead>
        <tbody>
        ${rowsHtml}
        </tbody>
      </table>
    </div>
  </section>

${seoContent.guideSection({ sidoNm, itemName, pubYm: snapshot.pubYm })}

  <section class="card">
    <h2>${esc(sidoNm)} ${esc(itemName)} 내 지역에서 찾기</h2>
    <div class="row">
      <label>시군구 <select id="sggu-select"></select></label>
      <button id="price-search-btn" type="button" class="primary">병원별 가격 조회</button>
      <span id="query-status" class="status"></span>
    </div>
  </section>

  <section class="card hidden" id="result-section">
    <h2>조회 결과</h2>
    <div id="summary" class="summary"></div>
    <div id="stat-card" class="stat-card"></div>
    <div class="row controls">
      <label>정렬
        <select id="sort-select">
          <option value="minPrcUp">최저가 낮은 순</option>
          <option value="minPrcDown">최저가 높은 순</option>
          <option value="maxPrcUp">최고가 낮은 순</option>
          <option value="maxPrcDown">최고가 높은 순</option>
          <option value="yadmNmUp">병원명 가나다 순</option>
          <option value="yadmNmDown">병원명 가나다 역순</option>
        </select>
      </label>
      <label>병원명 좁히기 <input type="search" id="hospital-filter" placeholder="병원명"></label>
    </div>
    <p class="hint" id="list-hint"></p>
    <div id="result-list" class="hospital-list"></div>
    <p id="result-empty" class="hint hidden">조건에 맞는 병원이 없습니다.</p>
  </section>

  <section class="card hidden" id="compare-section">
    <h2>병원 비교 <button type="button" class="link-btn" id="compare-close">닫기</button></h2>
    <div class="table-wrap"><table class="compare-table" id="compare-table"></table></div>
  </section>

  <section class="card notice">
    <h2>꼭 확인하세요</h2>
    <ul>
      <li>이 가격은 건강보험심사평가원에 의료기관이 공시한 금액입니다. 실제 진료비는 달라질 수 있으니 진료 전에 병원에 전화로 꼭 다시 확인하세요.</li>
      <li>자료 출처: 건강보험심사평가원 비급여 진료비용 정보. 공시 기준년월은 위에 표시됩니다.</li>
      <li>이 페이지는 가격 비교 정보이며, 특정 병원을 추천하거나 환자를 유인·알선하지 않습니다.</li>
    </ul>
  </section>

  <section class="card">
    <h2>다른 지역·항목</h2>
    <ul class="link-list">${otherLinks}</ul>
    <p><a href="/">전체 항목 검색으로 돌아가기</a></p>
  </section>
</main>

<footer>
  <a href="/">비급여 진료비 조회</a> · <a href="/about.html">서비스 소개</a> · <a href="/privacy.html">개인정보처리방침</a> · <button type="button" class="link-btn" id="report-open-footer">정보 오류 신고</button>
</footer>

<div id="compare-bar" class="compare-bar hidden">
  <span id="compare-count">0곳 선택</span>
  <button type="button" id="compare-show" class="primary">비교표 보기</button>
  <button type="button" id="compare-clear" class="link-btn">초기화</button>
</div>

<div id="source-bar" class="source-bar">
  <span>출처 <a href="https://www.hira.or.kr/npay" target="_blank" rel="noopener">건강보험심사평가원</a> · <span id="source-date">공시 기준 ${snapshot.pubYm ? snapshot.pubYm.slice(0, 4) + '년 ' + Number(snapshot.pubYm.slice(4)) + '월' : '최신'}</span> · 실제 청구액과 다를 수 있음</span>
  <button type="button" id="report-open" class="link-btn">정보 오류 신고</button>
</div>

<dialog id="report-dialog">
  <form method="dialog" id="report-form">
    <h2>정보 오류 신고</h2>
    <p class="hint">전화번호·주소·가격이 공시 자료와 다르면 알려 주세요.</p>
    <label>어떤 정보인가요?
      <select id="report-kind"><option>전화번호</option><option>주소</option><option>가격</option><option>병원 이름</option><option>기타</option></select>
    </label>
    <label>병원·항목 (선택) <input type="text" id="report-target"></label>
    <label>내용 <textarea id="report-message" rows="4"></textarea></label>
    <p id="report-status" class="status" role="status"></p>
    <div class="row dialog-actions">
      <button type="submit" class="primary" id="report-send">신고 보내기</button>
      <button type="button" class="link-btn" id="report-cancel">닫기</button>
    </div>
  </form>
</dialog>

<dialog id="share-dialog">
  <form method="dialog">
    <h2>가격표 공유</h2>
    <div id="share-preview" class="share-preview"></div>
    <div class="row dialog-actions">
      <button type="button" class="primary" id="share-native">공유하기</button>
      <button type="button" id="share-image">이미지 저장</button>
      <button type="button" id="share-copy">문구 복사</button>
      <button type="button" class="link-btn" id="share-close">닫기</button>
    </div>
  </form>
</dialog>

<script>window.__BOOT__ = ${JSON.stringify(boot).replace(/</g, '\\u003c')};</script>
<script src="/view-toggle.js"></script>
<script src="/app.js"></script>
</body>
</html>
`;
}

async function buildSeo(items) {
  const { pages, siteUrl } = loadSeoConfig();
  const itemIndex = buildItemIndex(items);
  const prepared = [];
  for (const p of pages) {
    const item = itemIndex.byCode.get(p.itemCode);
    if (!item) {
      console.warn('  ! 항목 코드 없음, 건너뜀:', p.itemCode, p.slug);
      continue;
    }
    prepared.push({ ...p, itemName: p.itemName || leafName(item.t), sidoNm: p.sidoNm || SIDO_LABEL[p.sidoCd] });
  }

  console.log('SEO 페이지 생성:', prepared.length, '개');
  const done = [];
  for (const p of prepared) {
    try {
      const snapshot = await fetchSnapshot({ sidoCd: p.sidoCd, itemCode: p.itemCode, itemIndex });
      done.push({ ...p, snapshot });
      console.log('  ', SIDO_LABEL[p.sidoCd], p.itemName, '→', snapshot.total, '건', snapshot.rows.length, '행');
    } catch (e) {
      console.warn('  ! 조회 실패, 건너뜀:', p.itemCode, e.message);
      continue;
    }
    await sleep(250);
  }

  const allPages = done.map((p) => ({ sidoCd: p.sidoCd, slug: p.slug, itemName: p.itemName }));
  for (const p of done) {
    const html = renderSeoPage({
      page: p,
      sidoCd: p.sidoCd,
      sidoNm: SIDO_LABEL[p.sidoCd],
      itemName: p.itemName,
      snapshot: p.snapshot,
      allPages,
      siteUrl,
    });
    const rel = path.join('r', SIDO_SLUG[p.sidoCd], p.slug + '.html');
    const file = path.join(PUBLIC_DIR, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, html);
    console.log('  wrote', path.relative(ROOT, file), (html.length / 1024).toFixed(1) + 'KB');
  }

  // 사이트맵
  const today = new Date().toISOString().slice(0, 10);
  const urls = [
    { loc: siteUrl + '/', pri: '1.0', freq: 'weekly' },
    { loc: siteUrl + '/about.html', pri: '0.4', freq: 'yearly' },
    { loc: siteUrl + '/privacy.html', pri: '0.3', freq: 'yearly' },
    ...done.map((p) => ({ loc: siteUrl + '/r/' + SIDO_SLUG[p.sidoCd] + '/' + p.slug, pri: '0.8', freq: 'weekly' })),
  ];
  const xml = '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    urls.map((u) => `  <url><loc>${esc(u.loc)}</loc><lastmod>${today}</lastmod><changefreq>${u.freq}</changefreq><priority>${u.pri}</priority></url>`).join('\n') +
    '\n</urlset>\n';
  fs.writeFileSync(path.join(PUBLIC_DIR, 'sitemap.xml'), xml);
  console.log('  wrote public/sitemap.xml', urls.length, 'URL');

  // 홈 화면에도 SEO 페이지 링크 목록을 심어 둔다 (검색 로봇이 따라갈 수 있게)
  const homeFile = path.join(PUBLIC_DIR, 'index.html');
  if (fs.existsSync(homeFile)) {
    const listHtml =
      '<ul class="link-list">' +
      done.map((p) => '<li><a href="/r/' + SIDO_SLUG[p.sidoCd] + '/' + p.slug + '">' + esc(SIDO_LABEL[p.sidoCd] + ' ' + p.itemName) + '</a></li>').join('') +
      '</ul>';
    const home = fs.readFileSync(homeFile, 'utf8');
    const updated = home.replace(/<!-- SEO_LINKS_START -->[\s\S]*?<!-- SEO_LINKS_END -->/,
      '<!-- SEO_LINKS_START -->' + listHtml + '<!-- SEO_LINKS_END -->');
    if (updated !== home) {
      fs.writeFileSync(homeFile, updated);
      console.log('  wrote public/index.html (SEO 링크', done.length, '개)');
    }
  }

  writeJson(path.join(DATA_DIR, 'seo-pages.json'), {
    generatedAt: new Date().toISOString(),
    pages: done.map((p) => ({
      path: '/r/' + SIDO_SLUG[p.sidoCd] + '/' + p.slug,
      sidoCd: p.sidoCd,
      sidoNm: SIDO_LABEL[p.sidoCd],
      itemCode: p.itemCode,
      itemName: p.itemName,
      total: p.snapshot.total,
      pubYm: p.snapshot.pubYm,
    })),
  });
}

async function main() {
  const withSeo = process.argv.includes('--seo');
  fs.mkdirSync(DATA_DIR, { recursive: true });

  await buildRegions();
  const items = await buildItems();
  writeJson(path.join(DATA_DIR, 'meta.json'), {
    generatedAt: new Date().toISOString(),
    source: '건강보험심사평가원 비급여 진료비용 정보 (https://www.hira.or.kr/npay)',
    itemCount: items.count,
    pubYm: null,
  });

  if (withSeo) {
    await buildSeo(items.items);
    // SEO 표본에서 가장 많은 공시 기준년월을 대표값으로 남긴다 (화면 하단 출처 바에 표시)
    const seoPages = (() => {
      try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'seo-pages.json'), 'utf8')).pages || []; } catch (e) { return []; }
    })();
    const ymCount = {};
    for (const p of seoPages) if (p.pubYm) ymCount[p.pubYm] = (ymCount[p.pubYm] || 0) + 1;
    const pubYm = Object.entries(ymCount).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
    if (pubYm) {
      const metaFile = path.join(DATA_DIR, 'meta.json');
      const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
      meta.pubYm = pubYm;
      writeJson(metaFile, meta);
    }
  }
  console.log('완료');
}

main().catch((e) => {
  console.error('실패:', e.message);
  process.exit(1);
});
