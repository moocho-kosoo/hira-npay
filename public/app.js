'use strict';

// 앱(안드로이드 Capacitor)에서는 공개 서버를 직접 호출하고, 웹에서는 같은 출처를 쓴다.
const API_BASE = window.Capacitor ? 'https://hira-npay.onrender.com' : '';
// 지역·항목 정적 데이터: 웹은 서버의 /data, 앱은 번들 안의 data/ 에서 읽는다.
const DATA_BASE = window.Capacitor ? 'data' : '/data';
const BOOT = window.__BOOT__ || null;      // SEO 정적 페이지가 심어 둔 초기 데이터
const SEO_MODE = !!BOOT;
const PAGE = document.body.dataset.page || 'home';

const $ = (id) => document.getElementById(id);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

const FAV_KEY = 'hira-favorites-v2';
const RECENT_KEY = 'hira-recent-v2';
const REGION_KEY = 'hira-region-v1';
const PRICE_CACHE_KEY = 'hira-price-cache-v3';
const PRICE_CACHE_TTL = 12 * 60 * 60 * 1000; // 12시간
const PRICE_CACHE_MAX = 4;

const POPULAR = [
  { label: '도수치료', code: 'MX1220000' },
  { label: '치과임플란트', code: '1180Z010' },
  { label: 'MRI', code: '1032A' },
  { label: '체외충격파', code: 'SZ0840000' },
  { label: '라식', code: '2Z9610001' },
  { label: '모발이식', code: '1991A' },
];

const state = {
  regions: null,
  catalog: { items: [], byCode: new Map(), children: new Map() },
  selected: new Map(),      // code → { code, name, priceCodes }
  results: null,            // { rows, total, pubYm, cached, savedAt }
  compare: new Set(),       // row id
  query: { sidoCd: '', sidoNm: '', sgguCd: '', sgguNm: '', itemNames: [] },
  median: null,
  loading: false,
};

// ---------------- 공통 ----------------
function fmtWon(n) {
  if (n == null || n === '' || Number.isNaN(Number(n))) return '-';
  return Number(n).toLocaleString('ko-KR') + '원';
}
function fmtPubYm(pubYm) {
  if (!pubYm || String(pubYm).length !== 6) return pubYm || '-';
  return pubYm.slice(0, 4) + '년 ' + Number(pubYm.slice(4)) + '월';
}
function fmtDate(ts) {
  const d = new Date(ts);
  return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}
function naverMapUrl(text) {
  return 'https://map.naver.com/v5/search/' + encodeURIComponent(text || '');
}
function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
// ---------------- 이용 통계(GA4) ----------------
// 측정 스니펫(gtag)이 없으면 아무 일도 하지 않고, 통계 전송 실패가 화면 동작을 막지도 않는다.
function track(name, params) {
  try {
    if (typeof window.gtag !== 'function') return;
    const clean = {};
    for (const [k, v] of Object.entries(params || {})) {
      if (v === undefined || v === null || v === '') continue;
      clean[k] = typeof v === 'number' ? v : String(v).slice(0, 100);
    }
    window.gtag('event', name, clean);
  } catch (e) { /* 통계 실패는 무시 */ }
}

function currentItemName() {
  return (state.query.itemNames || []).join(', ');
}

// 병원 카드·비교표의 전화·길찾기 링크는 화면이 바뀌어도 계속 생기므로 문서에서 한 번만 받는다.
function initActionTracking() {
  document.addEventListener('click', (e) => {
    const el = e.target && e.target.closest ? e.target.closest('[data-track]') : null;
    if (!el) return;
    const params = { hospital_name: el.dataset.hospital || '', item_name: el.dataset.item || '' };
    if (el.dataset.track === 'call') track('hospital_call', params);
    else if (el.dataset.track === 'directions') track('hospital_directions', params);
  }, true);
}

function norm(s) {
  return String(s || '').toLowerCase().replace(/\s+/g, '');
}
function median(nums) {
  if (!nums.length) return null;
  const a = [...nums].sort((x, y) => x - y);
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : Math.round((a[mid - 1] + a[mid]) / 2);
}
function mean(nums) {
  if (!nums.length) return null;
  return Math.round(nums.reduce((s, n) => s + n, 0) / nums.length);
}
function pctDiff(value, base) {
  if (!base || value == null) return null;
  return Math.round(((value - base) / base) * 1000) / 10;
}
function telHref(tel) {
  return 'tel:' + String(tel || '').replace(/[^0-9+]/g, '');
}
function loadList(key) {
  try {
    const v = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(v) ? v : [];
  } catch (e) { return []; }
}
function saveList(key, list) {
  try { localStorage.setItem(key, JSON.stringify(list)); } catch (e) { /* 저장 공간 부족 등 무시 */ }
}

// ---------------- 데이터 ----------------
let metaInfo = null;

async function loadMeta() {
  if (metaInfo) return metaInfo;
  try {
    const res = await fetch(DATA_BASE + '/meta.json');
    if (res.ok) metaInfo = await res.json();
  } catch (e) { /* 없으면 기준년월은 조회 결과에서 채운다 */ }
  return metaInfo;
}

async function loadRegions() {
  if (state.regions) return state.regions;
  const res = await fetch(DATA_BASE + '/regions.json');
  if (!res.ok) throw new Error('지역 데이터를 불러오지 못했습니다');
  state.regions = await res.json();
  return state.regions;
}

async function loadCatalog() {
  if (state.catalog.items.length) return state.catalog;
  const res = await fetch(DATA_BASE + '/items.json');
  if (!res.ok) throw new Error('항목 데이터를 불러오지 못했습니다');
  const data = await res.json();
  const items = data.items || [];
  const byCode = new Map(items.map((i) => [i.c, i]));
  const children = new Map();
  for (const it of items) {
    if (it.p && byCode.has(it.p)) {
      if (!children.has(it.p)) children.set(it.p, []);
      children.get(it.p).push(it.c);
    }
  }
  state.catalog = { items, byCode, children, priceCodeCache: new Map() };
  return state.catalog;
}

// 항목 코드 → 실제 가격이 있는 하위 코드들
function priceCodesFor(code) {
  const { children, priceCodeCache } = state.catalog;
  if (priceCodeCache && priceCodeCache.has(code)) return priceCodeCache.get(code);
  const kids = children.get(code);
  let out;
  if (!kids || kids.length === 0) out = [code];
  else out = kids.flatMap((k) => priceCodesFor(k));
  if (priceCodeCache) priceCodeCache.set(code, out);
  return out;
}

function selectedPriceCodes() {
  const set = new Set();
  for (const entry of state.selected.values()) {
    for (const c of entry.priceCodes) set.add(c);
  }
  return [...set];
}

// ---------------- 지역 선택 ----------------
function fillSidoOptions(regions, selectedCd) {
  const sel = $('sido-select');
  if (!sel) return;
  sel.innerHTML = '';
  for (const s of regions.sido) {
    const opt = document.createElement('option');
    opt.value = s.c;
    opt.textContent = s.n;
    sel.appendChild(opt);
  }
  sel.value = selectedCd || (regions.sido[0] && regions.sido[0].c) || '';
}

function fillSgguOptions(regions, sidoCd, selectedCd) {
  const sel = $('sggu-select');
  if (!sel) return;
  sel.innerHTML = '<option value="">전체</option>';
  for (const s of (regions.sggu[sidoCd] || [])) {
    const opt = document.createElement('option');
    opt.value = s.c;
    opt.textContent = s.n;
    sel.appendChild(opt);
  }
  sel.value = selectedCd || '';
}

async function initRegionUI() {
  const regions = await loadRegions();
  const saved = (() => { try { return JSON.parse(localStorage.getItem(REGION_KEY) || 'null'); } catch (e) { return null; } })();
  const sidoCd = SEO_MODE ? BOOT.region.sidoCd : (saved && saved.sidoCd) || '11';
  const sgguCd = SEO_MODE ? '' : (saved && saved.sgguCd) || '';
  fillSidoOptions(regions, sidoCd);
  fillSgguOptions(regions, sidoCd, sgguCd);
  const sidoSel = $('sido-select');
  if (sidoSel) {
    sidoSel.addEventListener('change', () => {
      fillSgguOptions(regions, sidoSel.value, '');
      rememberRegion();
      updateQuerySummary();
    });
  }
  const sgguSel = $('sggu-select');
  if (sgguSel) sgguSel.addEventListener('change', () => { rememberRegion(); updateQuerySummary(); });
  rememberRegion();
}

function currentRegion() {
  const regions = state.regions;
  const sidoSel = $('sido-select');
  const sgguSel = $('sggu-select');
  let sidoCd = sidoSel ? sidoSel.value : SEO_MODE ? BOOT.region.sidoCd : '';
  const sgguCd = sgguSel ? sgguSel.value : '';
  const sido = regions && regions.sido.find((s) => s.c === sidoCd);
  const sggu = regions && sgguCd ? (regions.sggu[sidoCd] || []).find((s) => s.c === sgguCd) : null;
  return {
    sidoCd,
    sidoNm: sido ? sido.n : sidoCd === '11' ? '서울' : '',
    sgguCd,
    sgguNm: sggu ? sggu.n : '',
  };
}

function rememberRegion() {
  if (SEO_MODE) return;
  const r = currentRegion();
  try { localStorage.setItem(REGION_KEY, JSON.stringify({ sidoCd: r.sidoCd, sgguCd: r.sgguCd })); } catch (e) {}
}

// ---------------- 항목 검색 ----------------
function searchCatalog(query) {
  const n = norm(query);
  if (!n) return [];
  const scored = [];
  for (const it of state.catalog.items) {
    const path = norm(it.t);
    if (!path.includes(n)) continue;
    const leaf = norm(it.n);
    let score = 4;
    if (leaf === n) score = 0;
    else if (leaf.startsWith(n)) score = 1;
    else if (leaf.includes(n)) score = 2;
    else score = 3;
    scored.push({ it, score, depth: (it.t || '').length });
  }
  scored.sort((a, b) => a.score - b.score || a.depth - b.depth);
  return scored.slice(0, 60).map((x) => x.it);
}

function renderPopularChips() {
  const box = $('popular-chips');
  if (!box) return;
  box.innerHTML = '';
  const label = document.createElement('span');
  label.className = 'chip-label';
  label.textContent = '인기:';
  box.appendChild(label);
  for (const p of POPULAR) {
    if (!state.catalog.byCode.has(p.code)) continue;
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip quick';
    chip.dataset.code = p.code;
    chip.textContent = p.label;
    chip.addEventListener('click', () => {
      if (state.selected.has(p.code)) state.selected.delete(p.code);
      else selectItem(p.code);
      renderSelected();
      renderTree(searchCatalog($('item-query') ? $('item-query').value : ''));
    });
    box.appendChild(chip);
  }
}

function selectItem(code) {
  const it = state.catalog.byCode.get(code);
  if (!it) return;
  const priceCodes = priceCodesFor(code);
  state.selected.set(code, { code, name: it.n, full: it.t, priceCodes, isGroup: priceCodes.length > 1 && priceCodes[0] !== code });
}

function renderTree(rows) {
  const box = $('item-tree');
  if (!box) return;
  box.innerHTML = '';
  if (!rows) return;
  if (rows.length === 0) {
    box.innerHTML = '<p class="hint">검색 결과가 없습니다. 다른 항목명을 입력해 보세요.</p>';
    return;
  }
  const ul = document.createElement('ul');
  ul.className = 'item-list';
  for (const it of rows) {
    const priceCodes = priceCodesFor(it.c);
    const isGroup = priceCodes.length > 1 && priceCodes[0] !== it.c;
    const li = document.createElement('li');
    const label = document.createElement('label');
    label.className = 'item-row';
    const checked = state.selected.has(it.c);
    if (checked) label.classList.add('checked');
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.className = 'item-check';
    check.checked = checked;
    check.setAttribute('aria-label', it.n + ' 선택');
    check.addEventListener('change', () => {
      if (state.selected.has(it.c)) state.selected.delete(it.c);
      else selectItem(it.c);
      renderSelected();
      renderTree(rows);
    });
    label.appendChild(check);
    const text = document.createElement('span');
    text.className = 'item-text';
    const name = document.createElement('span');
    name.className = 'item-name';
    name.textContent = it.n;
    if (isGroup) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = '전체';
      name.appendChild(badge);
    }
    text.appendChild(name);
    const sub = document.createElement('span');
    sub.className = 'item-sub';
    sub.textContent = isGroup ? it.t + ' · 세부 ' + priceCodes.length + '개를 한 번에 조회' : it.t;
    text.appendChild(sub);
    label.appendChild(text);
    li.appendChild(label);
    ul.appendChild(li);
  }
  box.appendChild(ul);
}

function renderSelected() {
  const box = $('selected-items');
  $$('#popular-chips .quick').forEach((btn) => btn.classList.toggle('selected', state.selected.has(btn.dataset.code)));
  if (!box) return;
  box.innerHTML = '';
  if (state.selected.size === 0) {
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  for (const [code, entry] of state.selected) {
    const chip = document.createElement('span');
    chip.className = 'chip selected';
    const text = document.createElement('span');
    text.textContent = entry.name + (entry.priceCodes.length > 1 ? ' · ' + entry.priceCodes.length + '개' : '');
    const x = document.createElement('button');
    x.type = 'button';
    x.textContent = '×';
    x.setAttribute('aria-label', entry.name + ' 선택 해제');
    x.addEventListener('click', () => {
      state.selected.delete(code);
      renderSelected();
      renderTree(searchCatalog($('item-query') ? $('item-query').value : ''));
      renderPopularChips();
      updateQuerySummary();
    });
    chip.appendChild(text);
    chip.appendChild(x);
    box.appendChild(chip);
  }
  updateQuerySummary();
}

function initSearchUI() {
  const input = $('item-query');
  if (!input) return;
  const run = () => {
    const q = input.value.trim();
    if (!q) {
      renderTree(null);
      const box = $('item-tree');
      if (box) box.innerHTML = '<p class="hint">항목명을 입력하거나 위 인기 항목을 눌러 주세요.</p>';
      return;
    }
    renderTree(searchCatalog(q));
  };
  let timer = null;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(run, 120); // 카탈로그가 브라우저에 있어 즉시 검색된다
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); run(); }
  });
  const btn = $('item-search-btn');
  if (btn) btn.addEventListener('click', run);
}

// ---------------- 가격 조회 ----------------
function rowId(r) {
  return [r.yadmNm, r.npayCdNm, r.addr || '', r.yadmGdTelnoTxt || ''].join('|');
}

function cacheKey({ sidoCd, sgguCd, codes }) {
  return [sidoCd, sgguCd || '', [...codes].sort().join(',')].join('|');
}

function readPriceCache(key) {
  try {
    const all = JSON.parse(localStorage.getItem(PRICE_CACHE_KEY) || '{}');
    const hit = all[key];
    if (hit && hit.data && Date.now() - hit.at < PRICE_CACHE_TTL) {
      // 저장된 행이 전체 건수를 다 담고 있을 때만 쓴다 (일부만 저장된 결과로 요약을 만들지 않게)
      const rows = hit.data.rows || [];
      const total = hit.data.total == null ? rows.length : Number(hit.data.total);
      if (rows.length >= total) return hit;
    }
  } catch (e) {}
  return null;
}

function writePriceCache(key, payload) {
  try {
    const payloadRows = payload.rows || [];
    const payloadTotal = payload.total == null ? payloadRows.length : Number(payload.total);
    // 600건을 넘거나 일부 행만 받은 결과는 저장하지 않는다 (나중에 잘못된 요약을 보여 주지 않게)
    if (payloadRows.length > 600 || payloadTotal > payloadRows.length) return;
    const all = JSON.parse(localStorage.getItem(PRICE_CACHE_KEY) || '{}');
    all[key] = {
      at: Date.now(),
      data: {
        total: payload.total,
        pubYm: payload.pubYm,
        cachedStatic: !!payload.cachedStatic,
        staticUpdatedAt: payload.staticUpdatedAt || null,
        rows: payloadRows.map((r) => ({
          yadmNm: r.yadmNm, clCdNm: r.clCdNm, npayCdNm: r.npayCdNm,
          minPrc: r.minPrc, maxPrc: r.maxPrc, addr: r.addr,
          yadmGdTelnoTxt: r.yadmGdTelnoTxt, pubYm: r.pubYm,
        })),
      },
    };
    const keys = Object.keys(all).sort((a, b) => all[b].at - all[a].at);
    for (const k of keys.slice(PRICE_CACHE_MAX)) delete all[k];
    localStorage.setItem(PRICE_CACHE_KEY, JSON.stringify(all));
  } catch (e) { /* 용량 초과 시 저장 생략 */ }
}

function setStatus(text) {
  const el = $('query-status');
  if (el) el.textContent = text;
}

async function runQuery({ force = false } = {}) {
  if (state.loading) return;
  if (SEO_MODE && state.selected.size === 0) {
    for (const it of BOOT.items) selectItem(it.code);
  }
  const region = currentRegion();
  const codes = selectedPriceCodes();
  if (state.selected.size === 0) { setStatus('먼저 항목을 선택하세요.'); return; }
  if (!region.sidoCd) { setStatus('시도를 선택하세요.'); return; }
  if (codes.length === 0) { setStatus('조회할 항목이 없습니다.'); return; }
  if (codes.length > 300) { setStatus('항목이 너무 많습니다. 한 번에 300개까지만 조회할 수 있습니다.'); return; }

  const key = cacheKey({ sidoCd: region.sidoCd, sgguCd: region.sgguCd, codes });
  const btn = $('price-search-btn');
  if (!force) {
    const cached = readPriceCache(key);
    if (cached) {
      applyResults(cached.data, { ...region, itemNames: [...state.selected.values()].map((v) => v.name) }, { savedAt: cached.at });
      setStatus('저장된 결과입니다 (' + fmtDate(cached.at) + ' 조회). 최신 가격은 조회 버튼을 한 번 더 누르면 다시 받습니다.');
      return;
    }
  }

  state.loading = true;
  if (btn) btn.disabled = true;
  const started = Date.now();
  setStatus('심평원에서 가격을 가져오는 중… 0초');
  const ticker = setInterval(() => {
    setStatus('심평원에서 가격을 가져오는 중… ' + Math.round((Date.now() - started) / 1000) + '초 (처음 조회는 10~60초 걸릴 수 있습니다)');
  }, 1000);

  try {
    const params = new URLSearchParams({
      sidoCd: region.sidoCd,
      sgguCd: region.sgguCd || '',
      npayCds: codes.join(','),
      sortOrd: 'minPrcUp',
    });
    const ctrl = new AbortController();
    const timeout = setTimeout(() => ctrl.abort(), 180000);
    const res = await fetch(API_BASE + '/api/prices?' + params.toString(), { signal: ctrl.signal });
    clearTimeout(timeout);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '조회에 실패했습니다.');
    writePriceCache(key, data);
    applyResults(data, { ...region, itemNames: [...state.selected.values()].map((v) => v.name) }, {});
    const total = data.total ?? (data.rows || []).length;
    track('hira_search', {
      region: [region.sidoNm, region.sgguNm].filter(Boolean).join(' ') || String(region.sidoCd || ''),
      item_name: currentItemName(),
      result_count: Number(total) || 0,
    });
    setStatus('총 ' + total.toLocaleString('ko-KR') + '건' + (total > (data.rows || []).length ? ' · 상위 ' + (data.rows || []).length.toLocaleString('ko-KR') + '건 표시' : '') + (data.cachedStatic ? ' · 사전 생성 데이터' + (data.staticUpdatedAt ? ' (데이터 기준일: ' + data.staticUpdatedAt + ')' : '') : data.cached ? ' · 서버 캐시' : ''));
    updateUrl(region, codes);
  } catch (e) {
    const cached = readPriceCache(key);
    if (cached) {
      applyResults(cached.data, { ...region, itemNames: [...state.selected.values()].map((v) => v.name) }, { savedAt: cached.at });
      setStatus('최신 조회에 실패해 저장된 결과(' + fmtDate(cached.at) + ')를 보여 줍니다. ' + e.message);
    } else {
      setStatus('조회에 실패했습니다. ' + e.message);
    }
  } finally {
    clearInterval(ticker);
    state.loading = false;
    if (btn) btn.disabled = false;
  }
}

function applyResults(data, query, { savedAt } = {}) {
  state.results = {
    rows: data.rows || [],
    total: data.total ?? (data.rows || []).length,
    pubYm: data.pubYm,
    cachedStatic: !!data.cachedStatic,
    staticUpdatedAt: data.staticUpdatedAt || null,
    savedAt: savedAt || null,
  };
  state.query = query;
  state.compare.clear();
  const mins = state.results.rows.map((r) => Number(r.minPrc)).filter((n) => Number.isFinite(n));
  state.median = median(mins);
  $('result-section')?.classList.remove('hidden');
  $('compare-section')?.classList.add('hidden');
  renderSummary();
  renderResults();
  renderCompareBar();
  updateSourceDate();
  saveRecent();
  if (!savedAt) $('result-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function updateUrl(region, codes) {
  if (SEO_MODE) return;
  try {
    const params = new URLSearchParams({ sido: region.sidoCd });
    if (region.sgguCd) params.set('sggu', region.sgguCd);
    params.set('items', codes.join(','));
    history.replaceState(null, '', '?' + params.toString());
  } catch (e) {}
}

// ---------------- 요약 카드 ----------------
function renderSummary() {
  if (!state.results) return;
  const { rows, total, pubYm, savedAt, staticUpdatedAt } = state.results;
  const mins = rows.map((r) => Number(r.minPrc)).filter((n) => Number.isFinite(n));
  const maxs = rows.map((r) => Number(r.maxPrc)).filter((n) => Number.isFinite(n));
  const min = mins.length ? Math.min(...mins) : null;
  const max = maxs.length ? Math.max(...maxs) : null;
  const med = median(mins);
  const avg = mean(mins);
  const cheapest = rows.find((r) => Number(r.minPrc) === min);

  const summary = $('summary');
  if (summary) {
    summary.innerHTML =
      '총 <strong>' + total.toLocaleString('ko-KR') + '건</strong>' +
      (total > rows.length ? ' · 상위 <strong>' + rows.length.toLocaleString('ko-KR') + '건 표시</strong>' : '') +
      ' · 공시 기준년월 <strong>' + fmtPubYm(pubYm) + '</strong>' +
      (staticUpdatedAt ? ' · 데이터 기준일: <strong>' + escapeHtml(staticUpdatedAt) + '</strong>' : '') +
      (savedAt ? ' · 저장된 결과 <strong>' + fmtDate(savedAt) + '</strong>' : '');
  }

  const card = $('stat-card');
  if (!card) return;
  const diff = min != null && avg ? pctDiff(min, avg) : null;
  const diffText = diff == null ? '' :
    '최저가 병원' + (cheapest ? ' <strong>' + escapeHtml(cheapest.yadmNm) + '</strong>' : '') +
    '은 평균 ' + fmtWon(avg) + '보다 <strong>' + fmtWon(Math.abs(avg - min)) +
    (diff < 0 ? ' 낮습니다' : diff > 0 ? ' 높습니다' : ' 같습니다') + '</strong>' +
    (diff === 0 ? '.' : ' (평균 대비 ' + (diff > 0 ? '+' : '') + diff + '%).');
  const rangePct = (v) => (min == null || max == null || max === min ? 0 : ((v - min) / (max - min)) * 100);

  card.innerHTML =
    '<div class="stat-grid">' +
      statTile('최저가', fmtWon(min), mins.length ? mins.length.toLocaleString('ko-KR') + '건 기준' : '') +
      statTile('중앙값', fmtWon(med), '절반은 이보다 비쌈') +
      statTile('평균', fmtWon(avg), '최저가 기준 평균') +
      statTile('최고가', fmtWon(max), maxs.length ? '최고가 기준' : '') +
    '</div>' +
    (min != null && max != null && max > min
      ? '<div class="range-bar" aria-hidden="true"><span class="range-fill"></span>' +
        '<span class="range-mark med" style="left:' + rangePct(med).toFixed(1) + '%"></span>' +
        '<span class="range-mark avg" style="left:' + rangePct(avg).toFixed(1) + '%"></span></div>' +
        '<div class="range-labels"><span>' + fmtWon(min) + '</span><span>중앙값 ' + fmtWon(med) + ' · 평균 ' + fmtWon(avg) + '</span><span>' + fmtWon(max) + '</span></div>'
      : '') +
    (diffText ? '<p class="stat-note">' + diffText + '</p>' : '');
}

function statTile(label, value, note) {
  return '<div class="stat"><span class="stat-label">' + label + '</span><span class="stat-value">' + value + '</span>' +
    (note ? '<span class="stat-note">' + escapeHtml(note) + '</span>' : '') + '</div>';
}

// 조회 섹션에 지금 고른 조건을 한 줄로 보여 준다.
function updateQuerySummary() {
  const el = $('query-summary');
  if (!el) return;
  const region = currentRegion();
  const names = [...state.selected.values()].map((v) => v.name);
  const codes = selectedPriceCodes();
  const parts = [];
  if (region.sidoNm) parts.push(region.sidoNm + ' ' + (region.sgguNm || '전체'));
  if (names.length) parts.push(names.slice(0, 3).join(', ') + (names.length > 3 ? ' 외 ' + (names.length - 3) + '개' : ''));
  if (codes.length > names.length) parts.push('세부 ' + codes.length + '개 항목');
  el.textContent = parts.length ? parts.join(' · ') : '항목과 지역을 고른 뒤 조회하세요.';
}

// ---------------- 병원 목록 ----------------
function sortRows(rows, sortOrd) {
  const arr = [...rows];
  const byName = (a, b) => String(a.yadmNm || '').localeCompare(String(b.yadmNm || ''), 'ko');
  switch (sortOrd) {
    case 'minPrcUp': return arr.sort((a, b) => (Number(a.minPrc) || Infinity) - (Number(b.minPrc) || Infinity));
    case 'minPrcDown': return arr.sort((a, b) => (Number(b.minPrc) || -Infinity) - (Number(a.minPrc) || -Infinity));
    case 'maxPrcUp': return arr.sort((a, b) => (Number(a.maxPrc) || Infinity) - (Number(b.maxPrc) || Infinity));
    case 'maxPrcDown': return arr.sort((a, b) => (Number(b.maxPrc) || -Infinity) - (Number(a.maxPrc) || -Infinity));
    case 'yadmNmUp': return arr.sort(byName);
    case 'yadmNmDown': return arr.sort((a, b) => byName(b, a));
    default: return arr;
  }
}

function renderResults() {
  const list = $('result-list');
  if (!list || !state.results) return;
  const filterEl = $('hospital-filter');
  const sortEl = $('sort-select');
  const filter = filterEl ? filterEl.value.trim() : '';
  let rows = sortRows(state.results.rows, sortEl ? sortEl.value : 'minPrcUp');
  if (filter) rows = rows.filter((r) => (r.yadmNm || '').includes(filter));

  const shown = rows.slice(0, 300);
  list.innerHTML = shown.map((r) => hospitalCard(r, state.median)).join('');
  const empty = $('result-empty');
  if (empty) empty.classList.toggle('hidden', rows.length > 0);
  const hint = $('list-hint');
  if (hint) hint.textContent = rows.length > shown.length
    ? rows.length.toLocaleString('ko-KR') + '건 중 상위 ' + shown.length + '곳만 표시합니다. 병원명을 입력해 좁혀 보세요.'
    : '병원을 2~3곳 골라 비교표로 나란히 볼 수 있습니다. 전화·길찾기·공유는 병원 카드에서 바로 됩니다.';

  $$('.hospital-card', list).forEach((card) => {
    const row = shown.find((r) => rowId(r) === card.dataset.id);
    if (!row) return;
    const favBtn = card.querySelector('.fav-btn');
    if (favBtn) favBtn.addEventListener('click', () => {
      const on = toggleFav(row);
      favBtn.textContent = on ? '★' : '☆';
      favBtn.classList.toggle('on', on);
      favBtn.setAttribute('aria-pressed', String(on));
    });
    const shareBtn = card.querySelector('[data-share]');
    if (shareBtn) shareBtn.addEventListener('click', () => openShare([row], shareTitle()));
    const cmp = card.querySelector('input[type=checkbox]');
    if (cmp) cmp.addEventListener('change', () => {
      if (cmp.checked) {
        if (state.compare.size >= 3) { cmp.checked = false; setStatus('비교는 최대 3곳까지 고를 수 있습니다.'); return; }
        state.compare.add(card.dataset.id);
      } else {
        state.compare.delete(card.dataset.id);
      }
      card.classList.toggle('selected', cmp.checked);
      renderCompareBar();
    });
  });
}

function hospitalCard(r, med) {
  const id = rowId(r);
  const tel = r.yadmGdTelnoTxt || '';
  const diff = med != null && Number.isFinite(Number(r.minPrc)) ? pctDiff(Number(r.minPrc), med) : null;
  const diffLabel = diff == null ? '' : (diff === 0 ? '중앙값과 같음' : '중앙값 대비 ' + (diff > 0 ? '+' : '') + diff + '%');
  return '<article class="hospital-card" data-id="' + escapeHtml(id) + '">' +
    '<div class="hc-head">' +
      '<a class="hc-name" href="' + naverMapUrl(r.yadmNm) + '" target="_blank" rel="noopener">' + escapeHtml(r.yadmNm || '-') + '</a>' +
      '<button type="button" class="fav-btn" aria-label="' + escapeHtml(r.yadmNm || '') + ' 즐겨찾기" aria-pressed="' + isFav(r) + '">' + (isFav(r) ? '★' : '☆') + '</button>' +
    '</div>' +
    '<div class="hc-meta"><span class="badge">' + escapeHtml(r.clCdNm || '종별 없음') + '</span><span class="hc-item">' + escapeHtml(r.npayCdNm || '-') + '</span></div>' +
    '<div class="hc-price"><strong>' + fmtWon(r.minPrc) + '</strong>' +
      '<span class="muted">~ ' + fmtWon(r.maxPrc) + '</span>' +
      (diffLabel ? '<span class="price-diff ' + (diff < 0 ? 'low' : diff > 0 ? 'high' : '') + '">' + diffLabel + '</span>' : '') +
    '</div>' +
    '<div class="hc-addr">' + escapeHtml(r.addr || '주소 정보 없음') + '</div>' +
    '<div class="hc-actions">' +
      (tel
        ? '<a class="button" href="' + telHref(tel) + '" data-track="call" data-hospital="' + escapeHtml(r.yadmNm || '') + '" data-item="' + escapeHtml(r.npayCdNm || '') + '" aria-label="전화 걸기 ' + escapeHtml(tel) + '">전화 ' + escapeHtml(tel) + '</a>'
        : '<span class="button disabled" title="심평원 공시 자료에 전화번호가 없습니다">전화번호 없음</span>') +
      '<a class="button" href="' + naverMapUrl(r.addr || r.yadmNm) + '" data-track="directions" data-hospital="' + escapeHtml(r.yadmNm || '') + '" data-item="' + escapeHtml(r.npayCdNm || '') + '" target="_blank" rel="noopener">길찾기</a>' +
      '<button type="button" class="button" data-share>공유</button>' +
      '<label class="compare-check"><input type="checkbox" ' + (state.compare.has(id) ? 'checked' : '') + '> 비교</label>' +
    '</div>' +
  '</article>';
}

function showCompare() {
  $('compare-section')?.classList.remove('hidden');
  renderCompareTable();
  // 비교표가 열려 있는 동안에는 하단 선택 바를 잠시 숨긴다 (표를 가리지 않게)
  $('compare-bar')?.classList.add('hidden');
  document.body.classList.remove('has-compare');
  $('compare-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function closeCompare() {
  $('compare-section')?.classList.add('hidden');
  renderCompareBar();
}

function clearCompare() {
  state.compare.clear();
  renderResults();
  renderCompareBar();
}

// ---------------- 비교표 ----------------
function renderCompareBar() {
  const bar = $('compare-bar');
  const count = state.compare.size;
  if (bar) bar.classList.toggle('hidden', count === 0);
  document.body.classList.toggle('has-compare', count > 0);
  const c = $('compare-count');
  if (c) c.textContent = count + '곳 선택 (최대 3곳)';
  const btn = $('compare-show');
  if (btn) btn.disabled = count < 2;
  if (count >= 2) renderCompareTable();
}

function compareRows() {
  if (!state.results) return [];
  return state.results.rows.filter((r) => state.compare.has(rowId(r)));
}

function renderCompareTable() {
  const table = $('compare-table');
  if (!table) return;
  const rows = compareRows();
  if (rows.length < 2) return;
  const diffOf = (r) => {
    const d = pctDiff(Number(r.minPrc), state.median);
    if (d == null) return '-';
    return d === 0 ? '중앙값과 같음' : (d > 0 ? '+' : '') + d + '%';
  };
  const head = '<thead><tr><th>항목</th>' + rows.map((r) => '<th>' + escapeHtml(r.yadmNm) + '</th>').join('') + '</tr></thead>';
  const line = (label, fn) => '<tr><th>' + label + '</th>' + rows.map((r) => '<td>' + fn(r) + '</td>').join('') + '</tr>';
  const body = '<tbody>' +
    line('최저가', (r) => '<strong class="price-min">' + fmtWon(r.minPrc) + '</strong>') +
    line('최고가', (r) => fmtWon(r.maxPrc)) +
    line('중앙값 대비', (r) => diffOf(r)) +
    line('종별', (r) => escapeHtml(r.clCdNm || '-')) +
    line('항목', (r) => escapeHtml(r.npayCdNm || '-')) +
    line('주소', (r) => escapeHtml(r.addr || '-')) +
    line('전화', (r) => r.yadmGdTelnoTxt ? '<a class="button small" href="' + telHref(r.yadmGdTelnoTxt) + '" data-track="call" data-hospital="' + escapeHtml(r.yadmNm || '') + '" data-item="' + escapeHtml(r.npayCdNm || '') + '">' + escapeHtml(r.yadmGdTelnoTxt) + '</a>' : '<span class="muted">없음</span>') +
    line('길찾기', (r) => '<a class="button small" href="' + naverMapUrl(r.addr || r.yadmNm) + '" data-track="directions" data-hospital="' + escapeHtml(r.yadmNm || '') + '" data-item="' + escapeHtml(r.npayCdNm || '') + '" target="_blank" rel="noopener">지도</a>') +
    line('공유', (r) => '<button type="button" class="button small" data-share-one="' + escapeHtml(rowId(r)) + '">공유</button>') +
    '</tbody>';
  table.innerHTML = head + body;
  $$('[data-share-one]', table).forEach((b) => b.addEventListener('click', () => {
    const row = rows.find((r) => rowId(r) === b.dataset.shareOne);
    if (row) openShare([row], shareTitle());
  }));
}

// ---------------- 즐겨찾기 ----------------
function isFav(r) {
  const id = rowId(r);
  return loadList(FAV_KEY).some((f) => f.id === id);
}

function toggleFav(r) {
  const id = rowId(r);
  let list = loadList(FAV_KEY);
  const exists = list.some((f) => f.id === id);
  if (exists) {
    list = list.filter((f) => f.id !== id);
  } else {
    list.unshift({
      id,
      yadmNm: r.yadmNm,
      npayCdNm: r.npayCdNm,
      minPrc: r.minPrc,
      maxPrc: r.maxPrc,
      addr: r.addr,
      tel: r.yadmGdTelnoTxt || '',
      region: [state.query.sidoNm, state.query.sgguNm].filter(Boolean).join(' '),
      at: Date.now(),
    });
  }
  saveList(FAV_KEY, list.slice(0, 100));
  renderFavs();
  return !exists;
}

function renderFavs() {
  const section = $('fav-section');
  const box = $('fav-list');
  if (!section || !box) return;
  const list = loadList(FAV_KEY);
  section.classList.toggle('hidden', list.length === 0);
  box.innerHTML = list.map((f) =>
    '<div class="saved-item" data-fav="' + escapeHtml(f.id) + '">' +
      '<div class="saved-main"><strong>' + escapeHtml(f.yadmNm) + '</strong>' +
      '<span class="muted">' + escapeHtml(f.npayCdNm || '') + ' · ' + fmtWon(f.minPrc) + ' ~ ' + fmtWon(f.maxPrc) + '</span>' +
      (f.region ? '<span class="muted small">' + escapeHtml(f.region) + '</span>' : '') + '</div>' +
      '<div class="saved-actions">' +
        (f.tel ? '<a class="button small" href="' + telHref(f.tel) + '">전화</a>' : '') +
        '<a class="button small" href="' + naverMapUrl(f.addr || f.yadmNm) + '" target="_blank" rel="noopener">지도</a>' +
        '<button type="button" class="link-btn" data-fav-del>삭제</button>' +
      '</div>' +
    '</div>'
  ).join('');
  $$('[data-fav-del]', box).forEach((btn) => btn.addEventListener('click', () => {
    const id = btn.closest('.saved-item').dataset.fav;
    saveList(FAV_KEY, loadList(FAV_KEY).filter((f) => f.id !== id));
    renderFavs();
    renderResults();
  }));
}

// ---------------- 최근 조회 ----------------
function saveRecent() {
  if (!state.query.itemNames || state.query.itemNames.length === 0) return;
  const entry = {
    codes: [...state.selected.keys()],
    items: state.query.itemNames.join(', '),
    region: [state.query.sidoNm, state.query.sgguNm || '전체'].filter(Boolean).join(' '),
    sidoCd: state.query.sidoCd,
    sgguCd: state.query.sgguCd || '',
    at: Date.now(),
  };
  let list = loadList(RECENT_KEY).filter((x) => !(x.items === entry.items && x.region === entry.region));
  list.unshift(entry);
  saveList(RECENT_KEY, list.slice(0, 10));
  renderRecent();
}

function renderRecent() {
  const box = $('recent-list');
  const section = $('recent-section');
  if (!box || !section) return;
  const list = loadList(RECENT_KEY);
  section.classList.toggle('hidden', list.length === 0);
  box.innerHTML = list.map((r) =>
    '<button type="button" class="saved-item saved-button" data-recent="' + escapeHtml(r.codes.join(',')) + '" data-region="' + escapeHtml(r.sidoCd + '|' + (r.sgguCd || '')) + '">' +
      '<span class="saved-main"><strong>' + escapeHtml(r.items) + '</strong>' +
      '<span class="muted">' + escapeHtml(r.region) + ' · ' + fmtDate(r.at) + '</span></span>' +
      '<span class="chev">›</span>' +
    '</button>'
  ).join('');
  $$('[data-recent]', box).forEach((btn) => btn.addEventListener('click', async () => {
    const codes = btn.dataset.recent.split(',').filter(Boolean);
    const [sidoCd, sgguCd] = btn.dataset.region.split('|');
    state.selected.clear();
    for (const c of codes) selectItem(c);
    renderSelected();
    const sidoSel = $('sido-select');
    const sgguSel = $('sggu-select');
    if (sidoSel) {
      sidoSel.value = sidoCd;
      fillSgguOptions(state.regions, sidoCd, sgguCd);
    }
    renderPopularChips();
    renderTree(searchCatalog($('item-query') ? $('item-query').value : ''));
    await runQuery();
  }));
}

// ---------------- 공유 ----------------
function shareTitle() {
  const r = state.query;
  const items = r.itemNames && r.itemNames.length ? r.itemNames.join(', ') : '';
  return [r.sidoNm, r.sgguNm, items].filter(Boolean).join(' ') || '비급여 진료비 비교';
}

function shareText(rows) {
  const region = [state.query.sidoNm, state.query.sgguNm].filter(Boolean).join(' ');
  const items = state.query.itemNames.join(', ');
  const pubYm = state.results ? fmtPubYm(state.results.pubYm) : '';
  const lines = rows.map((r, i) => (i + 1) + '. ' + r.yadmNm + ' · ' + r.npayCdNm + ' · ' + fmtWon(r.minPrc) + ' ~ ' + fmtWon(r.maxPrc));
  return region + ' ' + items + ' 비급여 가격\n' + lines.join('\n') +
    '\n출처: 건강보험심사평가원 비급여 진료비용 공시' + (pubYm && pubYm !== '-' ? ' (' + pubYm + ' 기준)' : '') +
    '\n실제 청구액은 다를 수 있습니다.';
}

let shareRows = [];

function openShare(rows, title) {
  const dialog = $('share-dialog');
  if (!dialog) return;
  shareRows = rows;
  const preview = $('share-preview');
  if (preview) preview.innerHTML = '<strong>' + escapeHtml(title) + '</strong><pre>' + escapeHtml(shareText(rows)) + '</pre>';
  if (typeof dialog.showModal === 'function') dialog.showModal();
}

function initShareDialog() {
  const dialog = $('share-dialog');
  if (!dialog) return;
  const text = () => shareText(shareRows);
  // 공유 수단별로 무엇이 실제로 쓰였는지 남긴다 (공유·복사·PNG).
  const trackShare = (method) => track('hospital_share', {
    method,
    hospital_name: shareRows.length === 1 ? (shareRows[0].yadmNm || '') : '',
    item_name: currentItemName(),
    count: shareRows.length,
  });
  $('share-native')?.addEventListener('click', async () => {
    trackShare('native');
    const payload = { title: shareTitle(), text: text() };
    try {
      if (navigator.share) await navigator.share(payload);
      else if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Share) await window.Capacitor.Plugins.Share.share(payload);
      else await copyText(text());
    } catch (e) { /* 사용자가 공유 취소 */ }
  });
  $('share-copy')?.addEventListener('click', async () => {
    trackShare('copy');
    const ok = await copyText(text());
    setStatus(ok ? '공유 문구를 복사했습니다.' : '복사하지 못했습니다. 문구를 길게 눌러 복사해 주세요.');
  });
  $('share-image')?.addEventListener('click', async () => {
    trackShare('image');
    try {
      const blob = await renderShareImage(shareRows);
      downloadBlob(blob, '비급여-가격비교.png');
    } catch (e) {
      setStatus('이미지를 만들지 못했습니다. 문구 복사를 이용해 주세요.');
    }
  });
  $('share-close')?.addEventListener('click', () => dialog.close());
}

async function copyText(t) {
  try {
    await navigator.clipboard.writeText(t);
    return true;
  } catch (e) {
    try {
      const ta = document.createElement('textarea');
      ta.value = t;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e2) { return false; }
  }
}

function renderShareImage(rows) {
  const W = 900;
  const H = 1200;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#1d6fb8';
  ctx.fillRect(0, 0, W, 190);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 44px "Noto Sans KR", sans-serif';
  ctx.fillText('비급여 진료비 비교', 60, 90);
  ctx.font = '30px "Noto Sans KR", sans-serif';
  ctx.fillText(shareTitle().slice(0, 30), 60, 145);

  ctx.fillStyle = '#111827';
  let y = 270;
  const pubYm = state.results ? fmtPubYm(state.results.pubYm) : '';
  ctx.font = 'bold 28px "Noto Sans KR", sans-serif';
  ctx.fillText('공시 기준 ' + pubYm, 60, y);
  y += 60;
  for (const [i, r] of rows.slice(0, 5).entries()) {
    ctx.fillStyle = '#111827';
    ctx.font = 'bold 32px "Noto Sans KR", sans-serif';
    ctx.fillText((i + 1) + '. ' + String(r.yadmNm || '').slice(0, 22), 60, y);
    y += 44;
    ctx.fillStyle = '#4b5563';
    ctx.font = '28px "Noto Sans KR", sans-serif';
    ctx.fillText(String(r.npayCdNm || '').slice(0, 26) + ' · ' + fmtWon(r.minPrc) + ' ~ ' + fmtWon(r.maxPrc), 60, y);
    y += 70;
  }
  ctx.strokeStyle = '#e5e7eb';
  ctx.beginPath();
  ctx.moveTo(60, H - 190);
  ctx.lineTo(W - 60, H - 190);
  ctx.stroke();
  ctx.fillStyle = '#6b7280';
  ctx.font = '26px "Noto Sans KR", sans-serif';
  ctx.fillText('출처 건강보험심사평가원 비급여 진료비용 공시', 60, H - 130);
  ctx.fillText('실제 청구액은 다를 수 있습니다', 60, H - 90);
  ctx.fillStyle = '#1d6fb8';
  ctx.font = 'bold 26px "Noto Sans KR", sans-serif';
  ctx.fillText('hira-npay.onrender.com', 60, H - 40);
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('이미지 생성 실패'))), 'image/png');
  });
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

// ---------------- 신고 ----------------
function initReport() {
  const dialog = $('report-dialog');
  const openers = ['report-open', 'report-open-footer'];
  for (const id of openers) $(id)?.addEventListener('click', () => {
    const target = $('report-target');
    if (target && !target.value) {
      const names = state.query.itemNames.join(', ');
      target.value = [state.query.sidoNm, state.query.sgguNm, names].filter(Boolean).join(' · ');
    }
    if (dialog && typeof dialog.showModal === 'function') dialog.showModal();
  });
  $('report-cancel')?.addEventListener('click', () => dialog && dialog.close());
  const form = $('report-form');
  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const message = $('report-message').value.trim();
    const status = $('report-status');
    if (!message) {
      if (status) status.textContent = '신고 내용을 적어 주세요.';
      return;
    }
    const btn = $('report-send');
    if (btn) btn.disabled = true;
    if (status) status.textContent = '보내는 중…';
    const payload = {
      kind: $('report-kind').value,
      hospital: '',
      item: state.query.itemNames.join(', '),
      region: [state.query.sidoNm, state.query.sgguNm].filter(Boolean).join(' '),
      message,
      page: location.href,
    };
    const target = $('report-target');
    if (target && target.value) payload.hospital = target.value.slice(0, 100);
    try {
      const res = await fetch(API_BASE + '/api/report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || '접수하지 못했습니다');
      if (status) status.textContent = '접수되었습니다. (접수번호 ' + (data.id || '-') + ')';
      $('report-message').value = '';
      setTimeout(() => dialog && dialog.close(), 1200);
    } catch (err) {
      const copied = await copyText('[정보 오류 신고] ' + message + ' / ' + payload.hospital + ' / ' + payload.region);
      if (status) status.textContent = '지금 접수하지 못했습니다. ' + (copied ? '신고 내용을 복사했으니 앱을 다시 열어 붙여넣어 주세요.' : err.message);
    } finally {
      if (btn) btn.disabled = false;
    }
  });
}

// ---------------- 출처 표시 ----------------
function updateSourceDate() {
  const el = $('source-date');
  if (!el) return;
  const pubYm = (state.results && state.results.pubYm) || (metaInfo && metaInfo.pubYm);
  const staticUpdatedAt = state.results && state.results.cachedStatic ? state.results.staticUpdatedAt : null;
  el.textContent = (pubYm ? '공시 기준 ' + fmtPubYm(pubYm) : '공시 기준 최신') +
    (staticUpdatedAt ? ' · 데이터 기준일: ' + staticUpdatedAt : '');
}

// ---------------- 오프라인·설치 ----------------
function initOffline() {
  const banner = $('offline-banner');
  const update = () => {
    if (banner) banner.classList.toggle('hidden', navigator.onLine);
  };
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  update();
}

function initPwa() {
  if ('serviceWorker' in navigator && !window.Capacitor) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
  }
  let deferred = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e;
    const header = document.querySelector('header');
    if (!header || $('install-btn')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'install-btn';
    btn.className = 'install-btn';
    btn.textContent = '홈 화면에 추가';
    btn.addEventListener('click', async () => {
      if (!deferred) return;
      deferred.prompt();
      await deferred.userChoice.catch(() => {});
      deferred = null;
      btn.remove();
    });
    header.appendChild(btn);
  });
}

// ---------------- 초기화 ----------------
async function init() {
  initOffline();
  initReport();
  initShareDialog();
  initPwa();
  initActionTracking();

  if (SEO_MODE) {
    // SEO 정적 페이지: 이미 HTML에 최저가 상위 표가 들어 있어 바로 읽을 수 있다.
    // 시군구를 골라 조회하면 아래에 카드 목록·통계·비교가 나타난다.
    for (const it of BOOT.items) selectItem(it.code);
    await Promise.all([loadRegions(), loadCatalog()]).catch(() => {});
    await initRegionUI().catch(() => {});
    state.query = { ...BOOT.region, sgguCd: '', sgguNm: '', itemNames: BOOT.items.map((i) => i.name) };
    const dateEl = $('source-date');
    if (dateEl && BOOT.pubYm) dateEl.textContent = '공시 기준 ' + fmtPubYm(BOOT.pubYm);
    $('price-search-btn')?.addEventListener('click', () => {
      const region = currentRegion();
      state.query = { ...region, itemNames: BOOT.items.map((i) => i.name) };
      runQuery({ force: true });
    });
    $('sort-select')?.addEventListener('change', renderResults);
    $('hospital-filter')?.addEventListener('input', renderResults);
    $('compare-show')?.addEventListener('click', showCompare);
    $('compare-clear')?.addEventListener('click', clearCompare);
    $('compare-close')?.addEventListener('click', closeCompare);
    renderFavs();
    return;
  }

  // 홈(전체 검색) 화면
  initSearchUI();
  $('price-search-btn')?.addEventListener('click', () => runQuery({ force: true }));
  $('sort-select')?.addEventListener('change', renderResults);
  $('hospital-filter')?.addEventListener('input', renderResults);
  $('fav-clear')?.addEventListener('click', () => {
    if (!confirm('즐겨찾기를 모두 지울까요?')) return;
    saveList(FAV_KEY, []);
    renderFavs();
    renderResults();
  });
  $('compare-show')?.addEventListener('click', showCompare);
  $('compare-clear')?.addEventListener('click', clearCompare);
  $('compare-close')?.addEventListener('click', () => {
    state.compare.clear();
    renderResults();
    closeCompare();
  });

  const tree = $('item-tree');
  if (tree) tree.innerHTML = '<p class="hint">항목명을 입력하거나 위 인기 항목을 눌러 주세요.</p>';

  try {
    await Promise.all([loadRegions(), loadCatalog(), loadMeta()]);
    await initRegionUI();
    renderPopularChips();
    renderSelected();
    const params = new URLSearchParams(location.search);
    const codes = (params.get('items') || '').split(',').filter(Boolean);
    const sidoCd = params.get('sido');
    const sgguCd = params.get('sggu');
    if (codes.length) {
      for (const c of codes) selectItem(c);
      renderSelected();
      if (sidoCd) {
        const sidoSel = $('sido-select');
        if (sidoSel) {
          sidoSel.value = sidoCd;
          fillSgguOptions(state.regions, sidoCd, sgguCd || '');
        }
      }
      await runQuery();
    }
  } catch (e) {
    const sel = $('sido-select');
    if (sel) sel.innerHTML = '<option value="">지역 데이터를 불러오지 못했습니다</option>';
    setStatus('데이터를 불러오지 못했습니다. 잠시 뒤 다시 시도해 주세요.');
  }

  renderFavs();
  renderRecent();
  updateSourceDate();
}

document.addEventListener('DOMContentLoaded', init);