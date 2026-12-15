// 공시 데이터 품질 점검 스크립트
//   node scripts/audit-data.js            기본 표본(서울·경기 일부 시군구 × 인기 항목)
//   node scripts/audit-data.js --out play-store/data-quality.md
//
// 뮤즈의 데이터 품질 점검을 돕기 위해, 전화번호·주소·종별·공시 기준년월 누락을 센다.
'use strict';

const fs = require('fs');
const path = require('path');
const { fetchPricePage } = require('../lib/hira');

const ROOT = path.join(__dirname, '..');
const regions = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/regions.json'), 'utf8'));
const items = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/items.json'), 'utf8')).items;

function sidoName(code) {
  return (regions.sido.find((s) => s.c === code) || {}).n || code;
}
function sgguCode(sidoCd, name) {
  const hit = (regions.sggu[sidoCd] || []).find((s) => s.n === name);
  if (!hit) throw new Error('시군구 없음: ' + name);
  return hit.c;
}
function itemName(code) {
  return (items.find((i) => i.c === code) || {}).t || code;
}
function leafCodes(code) {
  const kids = items.filter((i) => i.p === code);
  if (kids.length === 0) return [code];
  return kids.flatMap((k) => leafCodes(k.c));
}

const ITEMS = ['1180Z010', 'MX1220000', 'SZ0840000'];
const CASES = [
  { sidoCd: '11', sggu: '성북구' },
  { sidoCd: '11', sggu: '강남구' },
  { sidoCd: '11', sggu: '노원구' },
  { sidoCd: '31', sggu: '수원시 영통구' },
  { sidoCd: '21', sggu: '해운대구' },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchAll({ sidoCd, sgguCd, codes }) {
  const rows = [];
  let total = 0;
  for (let page = 1; page <= 20; page++) {
    const d = await fetchPricePage({
      sidoCd, sgguCd, npayCds: codes.join(','), schType: 'npay', sortOrd: 'minPrcUp',
      pageRowCount: '100', currentPageIndex: String(page), totalRowCount: '0', viewPageCount: '5',
    });
    const list = d.dsNpayDamtPubList || [];
    total = parseInt((d.dmParam && d.dmParam.totalRowCount) || '0', 10);
    rows.push(...list);
    if (rows.length >= total || list.length === 0) break;
    await sleep(150);
  }
  return { rows, total };
}

function analyze(rows) {
  const uniqHosp = new Set(rows.map((r) => (r.yadmNm || '') + '|' + (r.addr || '')));
  const noTel = rows.filter((r) => !r.yadmGdTelnoTxt);
  const noArea = rows.filter((r) => {
    const d = String(r.yadmGdTelnoTxt || '').replace(/[^0-9]/g, '');
    return d && !d.startsWith('0');
  });
  const noAddr = rows.filter((r) => !r.addr);
  const noCl = rows.filter((r) => !r.clCdNm);
  const noPub = rows.filter((r) => !r.pubYm);
  const ym = {};
  for (const r of rows) if (r.pubYm) ym[r.pubYm] = (ym[r.pubYm] || 0) + 1;
  const ymSorted = Object.entries(ym).sort((a, b) => b[0].localeCompare(a[0]));
  return {
    rows: rows.length, uniqHosp: uniqHosp.size,
    noTel: noTel.length, noArea: noArea.length, noAddr: noAddr.length, noCl: noCl.length, noPub: noPub.length,
    latestYm: ymSorted[0] ? ymSorted[0][0] : null,
    ymSpread: ymSorted.length,
    oldestYm: ymSorted.length ? ymSorted[ymSorted.length - 1][0] : null,
    noAreaExamples: noArea.slice(0, 5).map((r) => r.yadmNm + ' ' + r.yadmGdTelnoTxt),
    noTelExamples: noTel.slice(0, 5).map((r) => r.yadmNm + ' (' + (r.addr || '주소 없음') + ')'),
  };
}

async function main() {
  const outPath = (() => {
    const i = process.argv.indexOf('--out');
    return i > -1 ? process.argv[i + 1] : null;
  })();
  const lines = [];
  const push = (s) => { lines.push(s); console.log(s); };
  push('# 비급여 공시 데이터 품질 점검 (자동 생성)');
  push('');
  push('- 생성: ' + new Date().toISOString().slice(0, 10) + ' · 스크립트: `node scripts/audit-data.js`');
  push('- 출처: 건강보험심사평가원 비급여 진료비용 정보 API');
  push('- 표본: 시군구 5곳 × 인기 항목 3개(치과임플란트·도수치료·체외충격파)');
  push('');
  push('| 지역 | 항목 | 공시 건수 | 병원 수 | 전화 없음 | 지역번호 없음 | 주소 없음 | 종별 없음 | 공시 기준년월(최신~가장 오래) |');
  push('|---|---|---:|---:|---:|---:|---:|---:|---|');

  const detail = [];
  for (const c of CASES) {
    let sgguCd;
    try { sgguCd = sgguCode(c.sidoCd, c.sggu); } catch (e) { push('| ' + c.sggu + ' | (건너뜀) |  |  |  |  |  |  | ' + e.message + ' |'); continue; }
    for (const it of ITEMS) {
      const codes = leafCodes(it);
      try {
        const { rows, total } = await fetchAll({ sidoCd: c.sidoCd, sgguCd, codes });
        const a = analyze(rows);
        push('| ' + sidoName(c.sidoCd) + ' ' + c.sggu + ' | ' + itemName(it) + ' | ' + total + ' | ' + a.uniqHosp +
          ' | ' + a.noTel + ' | ' + a.noArea + ' | ' + a.noAddr + ' | ' + a.noCl + ' | ' + a.latestYm + ' ~ ' + a.oldestYm + ' (' + a.ymSpread + '종) |');
        detail.push({ case: sidoName(c.sidoCd) + ' ' + c.sggu + ' / ' + itemName(it), ...a });
      } catch (e) {
        push('| ' + sidoName(c.sidoCd) + ' ' + c.sggu + ' | ' + itemName(it) + ' | 조회 실패: ' + e.message + ' |');
      }
      await sleep(200);
    }
  }

  push('');
  push('## 눈에 띄는 사례');
  push('');
  for (const d of detail) {
    if (d.noAreaExamples.length) push('- 지역번호 없이 공시된 전화 (' + d.case + '): ' + d.noAreaExamples.join(' / '));
  }
  for (const d of detail) {
    if (d.noTelExamples.length) push('- 전화번호 자체가 없는 기관 (' + d.case + '): ' + d.noTelExamples.join(' / '));
  }
  push('');
  push('## 해석');
  push('');
  push('- 지역번호 없는 전화번호와 전화번호 누락은 **심평원 원본 공시 값**이다. 앱이 임의로 고쳐 쓰면 원본과 달라지므로, 화면에는 원본 그대로 두고 `tel:` 링크만 숫자로 연결한다.');
  push('- 공시 기준년월이 여러 달에 걸쳐 있으면 기관별 갱신 시점이 다르다는 뜻이다. 화면에는 가장 많은 행의 기준년월을 대표값으로 표시한다.');
  push('- 주소가 없는 기관은 지도 검색을 병원명으로 대체한다.');

  const text = lines.join('\n') + '\n';
  if (outPath) {
    fs.mkdirSync(path.dirname(path.resolve(ROOT, outPath)), { recursive: true });
    fs.writeFileSync(path.resolve(ROOT, outPath), text);
    console.log('\n저장:', outPath);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
