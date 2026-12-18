// 심평원 비급여 가격 대량 조회 공통 로직 (server.js · scripts/build-static-cache.js 가 함께 사용)
//
// 2026-12-18 속도 개선 1·2단계:
//  - 1단계: PAGE_SIZE 100 → 2000 (실측: 2,000행 1회 8.2초, pageRowCount 상한 사실상 없음).
//    첫 페이지로 전체 건수를 확인하고, 2,000건이 넘을 때만 추가 페이지를 받는다.
//  - 2단계: 하위코드가 많은 항목(MRI 78개 등)은 코드를 3~4그룹으로 균등 분할해 동시 호출한다.
//    (연결 풀 maxSockets 5 이내)
//
// 안전 원칙:
//  - 어느 그룹·페이지든 재시도 후에도 실패하면 예외를 던진다. 일부만 받은 결과를 전체인 것처럼
//    반환하거나 캐시하지 않는다. (server.js 의 getPrices 가 실패 시 완결된 이전 캐시만 돌려주거나 오류)
//  - 페이지 경계에서 겹칠 수 있는 행은 중복 키로 제거하고, 합계(total)는 그룹별 심평원 총건수 합으로 낸다.
//  - 모든 페이지를 받은 뒤에만 요약(최저·중앙·평균·최고)을 계산한다.
'use strict';

const hira = require('./hira');

const PAGE_SIZE = 2000;
// 한 그룹에서 추가 페이지를 동시에 받는 수 (agent maxSockets 5 이내)
const PAGE_BATCH = 3;
// 한 조회에서 받을 수 있는 전체 페이지 안전 상한 (24,000행). 넘으면 부분 결과 대신 오류.
const MAX_PAGES_TOTAL = 12;
// 이 수 이상의 하위코드는 그룹으로 나눠 병렬 호출한다 (MRI 78 → 4그룹, 독감백신 14 → 3그룹).
const SPLIT_MIN_CODES = 12;
const SPLIT_GROUPS_SMALL = 3;
const SPLIT_GROUPS_LARGE = 4;

// 화면·정렬·요약에 쓰는 필드만 남긴 경량 행 순서 (정적 JSON 배열 행과 같은 순서)
const LIGHT_COLUMNS = ['yadmNm', 'clCdNm', 'npayCdNm', 'minPrc', 'maxPrc', 'addr', 'yadmGdTelnoTxt'];

function splitCodes(codes) {
  if (!codes || codes.length === 0) return [];
  if (codes.length < SPLIT_MIN_CODES) return [codes.slice()];
  const n = codes.length >= 40 ? SPLIT_GROUPS_LARGE : SPLIT_GROUPS_SMALL;
  const groups = Array.from({ length: n }, () => []);
  codes.forEach((c, i) => groups[i % n].push(c));
  return groups;
}

// 같은 행 판별 키: 병원 종별 코드·항목 코드·병원명·주소·전화·가격이 모두 같으면 같은 행으로 본다.
function rowKey(r) {
  return [
    r.ykiho || '',
    r.npayCd || '',
    r.yadmNm || '',
    r.addr || '',
    r.yadmGdTelnoTxt || '',
    r.minPrc == null ? '' : String(r.minPrc),
    r.maxPrc == null ? '' : String(r.maxPrc),
  ].join('|');
}

function dedupeRows(rows) {
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    const k = rowKey(r);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(r);
  }
  return out;
}

function toNumber(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function sortRows(rows, sortOrd) {
  const arr = rows.slice();
  const byName = (a, b) => String(a.yadmNm || '').localeCompare(String(b.yadmNm || ''), 'ko');
  const asc = (field) => (a, b) => {
    const x = toNumber(a[field]);
    const y = toNumber(b[field]);
    return (x == null ? Infinity : x) - (y == null ? Infinity : y) || byName(a, b);
  };
  const desc = (field) => (a, b) => {
    const x = toNumber(a[field]);
    const y = toNumber(b[field]);
    return (y == null ? -Infinity : y) - (x == null ? -Infinity : x) || byName(a, b);
  };
  switch (sortOrd) {
    case 'minPrcDown': return arr.sort(desc('minPrc'));
    case 'maxPrcUp': return arr.sort(asc('maxPrc'));
    case 'maxPrcDown': return arr.sort(desc('maxPrc'));
    case 'yadmNmUp': return arr.sort(byName);
    case 'yadmNmDown': return arr.sort((a, b) => byName(b, a));
    case 'minPrcUp':
    default: return arr.sort(asc('minPrc'));
  }
}

function median(nums) {
  if (!nums.length) return null;
  const a = nums.slice().sort((x, y) => x - y);
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : Math.round((a[mid - 1] + a[mid]) / 2);
}

function mean(nums) {
  if (!nums.length) return null;
  return Math.round(nums.reduce((s, n) => s + n, 0) / nums.length);
}

// 화면 요약 카드와 같은 기준(최저가의 최저·중앙·평균, 최고가의 최고)으로 계산한다.
function summarize(rows) {
  const mins = [];
  const maxs = [];
  for (const r of rows) {
    const mn = toNumber(r.minPrc);
    if (mn != null) mins.push(mn);
    const mx = toNumber(r.maxPrc);
    if (mx != null) maxs.push(mx);
  }
  let max = null;
  for (const m of maxs) if (max == null || m > max) max = m;
  return {
    count: rows.length,
    min: mins.length ? Math.min(...mins) : null,
    median: median(mins),
    mean: mean(mins),
    max,
  };
}

function toLightRow(r, fallbackPubYm) {
  return {
    yadmNm: r.yadmNm || '',
    clCdNm: r.clCdNm || '',
    npayCdNm: r.npayCdNm || '',
    minPrc: toNumber(r.minPrc),
    maxPrc: toNumber(r.maxPrc),
    addr: r.addr || '',
    yadmGdTelnoTxt: r.yadmGdTelnoTxt || '',
    pubYm: r.pubYm || fallbackPubYm || null,
  };
}

function lightRowToArray(r) {
  return LIGHT_COLUMNS.map((c) => (r[c] == null ? '' : r[c]));
}

function arrayToLightRow(arr, columns, pubYm) {
  const o = {};
  const cols = columns || LIGHT_COLUMNS;
  for (let i = 0; i < cols.length; i++) {
    const v = arr[i];
    o[cols[i]] = v == null ? '' : v;
  }
  o.pubYm = pubYm || null;
  return o;
}

function dominantPubYm(rows) {
  const count = {};
  for (const r of rows) if (r.pubYm) count[r.pubYm] = (count[r.pubYm] || 0) + 1;
  return Object.entries(count).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
}

async function fetchGroup({ sidoCd, sgguCd, codes, sortOrd, maxPages }) {
  const fetchPage = (page) =>
    hira.fetchPricePage({
      sidoCd,
      sgguCd,
      npayCds: codes.join(','),
      schType: 'npay',
      sortOrd,
      pageRowCount: String(PAGE_SIZE),
      currentPageIndex: String(page),
      totalRowCount: '0',
      viewPageCount: '5',
    });

  const first = await fetchPage(1);
  const total = parseInt((first.dmParam && first.dmParam.totalRowCount) || '0', 10) || 0;
  const rows = [...(first.dsNpayDamtPubList || [])];
  const pagesNeeded = Math.ceil(total / PAGE_SIZE);
  if (pagesNeeded > maxPages) {
    const err = new Error('조회 결과가 너무 많아 한 번에 받을 수 없습니다.');
    err.code = 'RESULT_TOO_LARGE';
    err.retryable = false;
    throw err;
  }
  let pagesFetched = 1;
  // 나머지 페이지는 2,000건이 넘을 때만, PAGE_BATCH 개씩 병렬로 받는다.
  for (let start = 2; start <= pagesNeeded; start += PAGE_BATCH) {
    const batch = [];
    const end = Math.min(start + PAGE_BATCH, pagesNeeded + 1);
    for (let p = start; p < end; p++) batch.push(fetchPage(p));
    const results = await Promise.all(batch);
    for (const d of results) rows.push(...(d.dsNpayDamtPubList || []));
    pagesFetched += results.length;
  }
  return { total, rows, pagesNeeded: pagesFetched };
}

// 가격 조회 본체. 모든 그룹·페이지가 성공해야만 결과를 돌려준다.
async function collectPrices({ sidoCd, sgguCd, npayCds, sortOrd = 'minPrcUp' }) {
  const codes = String(npayCds || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (codes.length === 0) {
    const err = new Error('조회할 항목이 없습니다.');
    err.code = 'NO_CODES';
    throw err;
  }
  const groups = splitCodes(codes);
  const maxPagesPerGroup = Math.max(1, Math.floor(MAX_PAGES_TOTAL / groups.length));
  const startedAt = Date.now();

  let groupResults;
  try {
    groupResults = await Promise.all(
      groups.map((g) => fetchGroup({ sidoCd, sgguCd, codes: g, sortOrd, maxPages: maxPagesPerGroup }))
    );
  } catch (err) {
    // 일부 그룹이라도 실패하면 전체를 실패로 처리한다 (부분 결과 반환·캐시 금지).
    if (err && !err.groupPartialLogged) {
      console.warn(
        '[수집] 그룹 조회 실패 — 전체 실패 처리:',
        sidoCd,
        sgguCd || '전체',
        String(err.code || '') + ' ' + String(err.message || err)
      );
    }
    throw err;
  }

  const reportedTotal = groupResults.reduce((s, r) => s + r.total, 0);
  const pages = groupResults.reduce((s, r) => s + r.pagesNeeded, 0);
  const rawRows = groupResults.flatMap((r) => r.rows);
  const uniqueRows = dedupeRows(rawRows);
  const pubYm = dominantPubYm(uniqueRows);
  const lightRows = sortRows(uniqueRows.map((r) => toLightRow(r, pubYm)), sortOrd);

  if (uniqueRows.length !== reportedTotal) {
    console.warn(
      '[수집] 건수 차이: 심평원 합계 ' + reportedTotal + ' vs 중복 제거 후 행 ' + uniqueRows.length +
        ' (중복 ' + (rawRows.length - uniqueRows.length) + '건, ' + sidoCd + ' ' + codes.length + '개 코드)'
    );
  }

  return {
    total: reportedTotal,
    rows: lightRows,
    pubYm,
    summary: summarize(lightRows),
    fetchedAt: new Date().toISOString(),
    meta: {
      codes: codes.length,
      groups: groups.length,
      pages,
      fetchedMs: Date.now() - startedAt,
      rawRows: rawRows.length,
      duplicatesRemoved: rawRows.length - uniqueRows.length,
    },
  };
}

module.exports = {
  PAGE_SIZE,
  PAGE_BATCH,
  MAX_PAGES_TOTAL,
  SPLIT_MIN_CODES,
  LIGHT_COLUMNS,
  splitCodes,
  dedupeRows,
  sortRows,
  summarize,
  toLightRow,
  lightRowToArray,
  arrayToLightRow,
  collectPrices,
};
