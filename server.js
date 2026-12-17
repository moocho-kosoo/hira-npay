// 비급여 진료비 조회 — 심평원 프록시 서버 (의존성 없음, Node 내장 모듈만 사용)
// 건강보험심사평가원 비급여 진료비용 정보(https://www.hira.or.kr/npay/rb) API를
// 서버에서 대신 호출해 브라우저에 전달한다. (브라우저 직접 호출은 CORS에 막힌다)
//
// 2026-12 개편: 시도·시군구·항목 카탈로그는 빌드 시점에 public/data/*.json 으로
// 미리 만들어 두고(scripts/build-data.js), 서버는 가격 조회만 실시간으로 중계한다.
// 가격 응답은 메모리에 캐시하고, 같은 조회가 동시에 들어오면 한 번만 심평원에 간다.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { fetchPricePage } = require('./lib/hira');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(PUBLIC_DIR, 'data');
const VAR_DIR = path.join(__dirname, 'var');
const SITE_URL = process.env.SITE_URL || 'https://hira-npay.onrender.com';

const PRICE_TTL_MS = 6 * 60 * 60 * 1000; // 가격 캐시 6시간 (공시 자료는 월 단위 갱신)
const MAX_ROWS = 2000;
const PAGE_SIZE = 100;
// 한 번에 심평원에 동시 요청하는 페이지 수.
// 5였을 때는 20페이지짜리 대량 조회에서 동시 TLS 연결이 몰려
// "Client network socket disconnected before secure TLS connection was established"
// 로 간헐 실패했다. 3으로 낮춰 연결 부하를 줄인다 (lib/hira.js 의 agent maxSockets 와 동일).
const PAGE_BATCH = 3;
const STARTED_AT = new Date().toISOString();

// ---------------- 정적 데이터 (빌드 결과) ----------------
const jsonCache = new Map();
function loadDataJson(name) {
  if (jsonCache.has(name)) return jsonCache.get(name);
  let value = null;
  try {
    value = JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf8'));
  } catch (e) {
    console.error('데이터 파일 읽기 실패:', name, e.message);
  }
  jsonCache.set(name, value);
  return value;
}

// 항목 코드 → 하위 실제 가격 항목 코드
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
function priceCodesFor(code, index) {
  const kids = index.children.get(code);
  if (!kids || kids.length === 0) return [code];
  const out = [];
  for (const k of kids) out.push(...priceCodesFor(k, index));
  return out;
}

// ---------------- 가격 캐시 ----------------
// key → { at, data, promise }
const priceCache = new Map();

function priceCacheKey({ sidoCd, sgguCd, npayCds, sortOrd }) {
  const codes = String(npayCds || '').split(',').map((s) => s.trim()).filter(Boolean).sort();
  return [sidoCd, sgguCd || '', codes.join(','), sortOrd || 'minPrcUp'].join('|');
}

async function collectPrices({ sidoCd, sgguCd, npayCds, sortOrd }) {
  const rows = [];
  const fetchPage = (page) =>
    fetchPricePage({
      sidoCd,
      sgguCd,
      npayCds,
      schType: 'npay',
      sortOrd,
      pageRowCount: String(PAGE_SIZE),
      currentPageIndex: String(page),
      totalRowCount: '0',
      viewPageCount: '5',
    });

  // 1페이지로 전체 건수를 확인한 뒤, 나머지는 PAGE_BATCH 페이지씩 병렬로 받는다.
  const first = await fetchPage(1);
  const total = parseInt((first.dmParam && first.dmParam.totalRowCount) || '0', 10);
  rows.push(...(first.dsNpayDamtPubList || []));
  const pagesNeeded = Math.min(Math.ceil(total / PAGE_SIZE), Math.ceil(MAX_ROWS / PAGE_SIZE));
  for (let start = 2; start <= pagesNeeded; start += PAGE_BATCH) {
    const batch = [];
    for (let p = start; p < Math.min(start + PAGE_BATCH, pagesNeeded + 1); p++) batch.push(fetchPage(p));
    const results = await Promise.all(batch);
    for (const d of results) rows.push(...(d.dsNpayDamtPubList || []));
    if (rows.length >= MAX_ROWS) break;
  }
  if (rows.length > MAX_ROWS) rows.length = MAX_ROWS;

  // 공시 기준년월: 가장 많은 행의 pubYm
  const ymCount = {};
  for (const r of rows) if (r.pubYm) ymCount[r.pubYm] = (ymCount[r.pubYm] || 0) + 1;
  const pubYm = Object.entries(ymCount).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  return { total, rows, pubYm, fetchedAt: new Date().toISOString() };
}

async function getPrices(params, { force = false } = {}) {
  const key = priceCacheKey(params);
  const hit = priceCache.get(key);
  const now = Date.now();
  if (!force && hit && hit.data && now - hit.at < PRICE_TTL_MS) return { ...hit.data, cached: true };
  if (hit && hit.promise) return hit.promise; // 같은 조회 동시 요청은 하나로 합친다
  const promise = collectPrices(params)
    .then((data) => {
      priceCache.set(key, { at: Date.now(), data });
      return { ...data, cached: false };
    })
    .catch((err) => {
      // 실패해도 만료된 캐시가 있으면 그걸 보여 준다 (오프라인·장애 대비)
      if (hit && hit.data) return { ...hit.data, cached: true, stale: true };
      priceCache.delete(key);
      throw err;
    })
    .finally(() => {
      const cur = priceCache.get(key);
      if (cur && cur.promise === promise) delete cur.promise;
    });
  priceCache.set(key, { at: hit ? hit.at : now, data: hit && hit.data, promise });
  return promise;
}
// 오래된 캐시 정리 (최대 300개 유지)
function prunePriceCache() {
  if (priceCache.size <= 300) return;
  const entries = [...priceCache.entries()].filter(([, v]) => !v.promise).sort((a, b) => a[1].at - b[1].at);
  for (const [k] of entries.slice(0, priceCache.size - 300)) priceCache.delete(k);
}

// ---------------- 응답 도우미 ----------------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};
const COMPRESSIBLE = /^(text\/|application\/(json|manifest\+json|xml|javascript))/;

function gzipBuffer(buf, req) {
  const accept = req.headers['accept-encoding'] || '';
  if (!accept.includes('gzip') || buf.length < 1024) return null;
  return zlib.gzipSync(buf, { level: 6 });
}

function sendJson(req, res, status, obj, cacheControl) {
  const payload = Buffer.from(JSON.stringify(obj));
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*', // 안드로이드 앱(Capacitor, https://localhost) 호출 허용
    'X-Content-Type-Options': 'nosniff',
  };
  if (cacheControl) headers['Cache-Control'] = cacheControl;
  const gz = gzipBuffer(payload, req);
  if (gz) {
    headers['Content-Encoding'] = 'gzip';
    headers['Content-Length'] = gz.length;
    res.writeHead(status, headers);
    return res.end(req.method === 'HEAD' ? undefined : gz);
  }
  headers['Content-Length'] = payload.length;
  res.writeHead(status, headers);
  res.end(req.method === 'HEAD' ? undefined : payload);
}

function sendText(req, res, status, text, type) {
  const payload = Buffer.from(text);
  const headers = { 'Content-Type': type || 'text/plain; charset=utf-8' };
  const gz = gzipBuffer(payload, req);
  if (gz) {
    headers['Content-Encoding'] = 'gzip';
    headers['Content-Length'] = gz.length;
    res.writeHead(status, headers);
    return res.end(gz);
  }
  headers['Content-Length'] = payload.length;
  res.writeHead(status, headers);
  res.end(payload);
}

function cacheControlFor(urlPath, ext) {
  if (urlPath.startsWith('/data/')) return 'public, max-age=604800'; // 빌드 산출물 (주 1회 갱신)
  if (urlPath.startsWith('/icons/')) return 'public, max-age=31536000, immutable';
  if (urlPath.startsWith('/r/')) return 'public, max-age=3600';
  if (ext === '.html' || ext === '.webmanifest' || ext === '.js') return 'public, max-age=0, must-revalidate';
  return 'public, max-age=86400';
}

// ---------------- 오류 응답 ----------------
// 심평원 연결이 끊기거나 늦어질 때 Node 원시 영문 메시지를 화면에 그대로 노출하지 않고
// 사용자가 읽을 수 있는 안내를 보낸다. 실제 원인은 console.error 로그에 남긴다.
const UPSTREAM_ERROR_RE =
  /socket disconnected|TLS|handshake|ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ERR_STREAM_PREMATURE_CLOSE|socket hang up|premature close|심평원 응답 시간 초과|심평원 응답 파싱 실패|심평원 서버 응답 오류/i;

function userFacingError(err) {
  const msg = String((err && err.message) || '');
  if (UPSTREAM_ERROR_RE.test(msg)) {
    return {
      status: 503,
      error: '심평원 서버 연결이 일시적으로 불안정합니다. 잠시 후 다시 조회해 주세요.',
    };
  }
  if (/심평원 요청 거부/.test(msg)) {
    return { status: 502, error: '심평원이 요청을 거부했습니다. 조회 조건을 바꿔 다시 시도해 주세요.' };
  }
  return { status: 500, error: '조회 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.' };
}

// ---------------- 정적 파일 ----------------
function resolvePublic(urlPath) {
  const rel = decodeURIComponent(urlPath).replace(/^\/+/, '');
  const filePath = path.resolve(PUBLIC_DIR, rel);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== PUBLIC_DIR) return null;
  return filePath;
}

function serveFile(req, res, filePath, cacheControl) {
  fs.stat(filePath, (err, st) => {
    if (err || !st.isFile()) return notFound(req, res);
    const ext = path.extname(filePath).toLowerCase();
    const etag = '"' + crypto.createHash('sha1').update(filePath + ':' + st.size + ':' + st.mtimeMs).digest('hex').slice(0, 16) + '"';
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': cacheControl });
      return res.end();
    }
    fs.readFile(filePath, (e2, data) => {
      if (e2) return notFound(req, res);
      const headers = {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': cacheControl,
        'X-Content-Type-Options': 'nosniff',
        ETag: etag,
      };
      if (ext === '.html') headers['X-Frame-Options'] = 'SAMEORIGIN';
      const gz = COMPRESSIBLE.test(headers['Content-Type']) ? gzipBuffer(data, req) : null;
      if (gz) {
        headers['Content-Encoding'] = 'gzip';
        headers['Content-Length'] = gz.length;
        res.writeHead(200, headers);
        return res.end(req.method === 'HEAD' ? undefined : gz);
      }
      headers['Content-Length'] = data.length;
      res.writeHead(200, headers);
      res.end(req.method === 'HEAD' ? undefined : data);
    });
  });
}

function serveStatic(req, res, urlPath) {
  let p = urlPath;
  if (p === '/') p = '/index.html';
  // /r/{지역}/{항목} → /r/{지역}/{항목}.html
  if (/^\/r\/[a-z-]+\/[a-z0-9-]+$/.test(p)) p += '.html';
  if (p.endsWith('.html') || path.extname(p) === '') {
    // index.html 이 있는 디렉터리 경로 지원
    const dirIndex = resolvePublic(p.replace(/\/$/, '') + '/index.html');
    if (path.extname(p) === '' && dirIndex && fs.existsSync(dirIndex)) {
      return serveFile(req, res, dirIndex, 'public, max-age=3600');
    }
  }
  const filePath = resolvePublic(p);
  if (!filePath) return sendText(req, res, 403, 'Forbidden');
  serveFile(req, res, filePath, cacheControlFor(urlPath, path.extname(filePath).toLowerCase()));
}

function notFound(req, res) {
  sendText(
    req,
    res,
    404,
    '<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><title>페이지를 찾을 수 없습니다</title>' +
      '<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/style.css"></head>' +
      '<body><main><section class="card"><h1>페이지를 찾을 수 없습니다</h1>' +
      '<p class="hint">주소가 바뀌었거나 없는 페이지입니다.</p>' +
      '<p><a class="button primary" href="/">비급여 진료비 조회로 돌아가기</a></p></section></main></body></html>',
    'text/html; charset=utf-8'
  );
}

// ---------------- 신고 접수 ----------------
function handleReport(req, res) {
  let body = '';
  req.on('data', (c) => {
    body += c;
    if (body.length > 20000) req.destroy();
  });
  req.on('end', () => {
    let payload = {};
    try {
      payload = JSON.parse(body || '{}');
    } catch (e) {
      return sendJson(req, res, 400, { error: '신고 내용을 읽지 못했습니다.' });
    }
    const text = String(payload.message || '').slice(0, 2000);
    if (!text) return sendJson(req, res, 400, { error: '신고 내용을 적어 주세요.' });
    const rec = {
      id: crypto.randomBytes(6).toString('hex'),
      at: new Date().toISOString(),
      kind: String(payload.kind || '기타').slice(0, 30),
      hospital: String(payload.hospital || '').slice(0, 100),
      item: String(payload.item || '').slice(0, 100),
      region: String(payload.region || '').slice(0, 100),
      message: text,
      page: String(payload.page || '').slice(0, 300),
    };
    try {
      fs.mkdirSync(VAR_DIR, { recursive: true });
      fs.appendFileSync(path.join(VAR_DIR, 'reports.ndjson'), JSON.stringify(rec) + '\n');
      console.log('[신고]', rec.id, rec.kind, rec.hospital, rec.message.slice(0, 60));
      sendJson(req, res, 200, { ok: true, id: rec.id });
    } catch (e) {
      console.error('신고 저장 실패:', e.message);
      sendJson(req, res, 503, { error: '신고를 저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요.' });
    }
  });
}

// ---------------- 라우팅 ----------------
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const q = url.searchParams;
    const p = url.pathname;

    if (p === '/api/health') {
      const meta = loadDataJson('meta.json');
      return sendJson(req, res, 200, {
        ok: true,
        builtAt: meta && meta.generatedAt,
        startedAt: STARTED_AT, // 배포(재시작) 반영 확인용
        cacheSize: priceCache.size,
      });
    }

    // 시도 목록 (정적 데이터, 심평원 호출 없음)
    if (p === '/api/sido' && (req.method === 'GET' || req.method === 'HEAD')) {
      const regions = loadDataJson('regions.json');
      if (!regions) return sendJson(req, res, 503, { error: '지역 데이터가 아직 생성되지 않았습니다.' });
      return sendJson(req, res, 200, { list: regions.sido.map((s) => ({ commCd: s.c, commCdNm: s.n })) }, 'public, max-age=86400');
    }

    // 시군구 목록 (정적 데이터)
    if (p === '/api/sggu' && (req.method === 'GET' || req.method === 'HEAD')) {
      const regions = loadDataJson('regions.json');
      if (!regions) return sendJson(req, res, 503, { error: '지역 데이터가 아직 생성되지 않았습니다.' });
      const sidoCd = q.get('sidoCd') || '';
      const list = (regions.sggu[sidoCd] || []).map((s) => ({ commCd: s.c, commCdNm: s.n }));
      return sendJson(req, res, 200, { list }, 'public, max-age=86400');
    }

    // 항목 검색 (정적 카탈로그에서 검색, 심평원 호출 없음)
    if (p === '/api/items' && (req.method === 'GET' || req.method === 'HEAD')) {
      const query = (q.get('q') || '').trim();
      if (!query) return sendJson(req, res, 400, { error: '검색어를 입력하세요.' });
      const items = loadDataJson('items.json');
      if (!items) return sendJson(req, res, 503, { error: '항목 데이터가 아직 생성되지 않았습니다.' });
      const needle = query.toLowerCase().replace(/\s+/g, '');
      const list = items.items
        .filter((i) => (i.t || '').toLowerCase().replace(/\s+/g, '').includes(needle))
        .slice(0, 300)
        .map((i) => ({ npayCd: i.c, npayKorNm: i.n, npayCdNm: i.n, hiNpayCd: i.p, lvl: i.l, fullNm: i.t }));
      return sendJson(req, res, 200, { list, count: list.length }, 'public, max-age=86400');
    }

    // 병원별 가격 목록
    if (p === '/api/prices' && (req.method === 'GET' || req.method === 'HEAD')) {
      const sidoCd = q.get('sidoCd') || '';
      const sgguCd = q.get('sgguCd') || '';
      const npayCds = (q.get('npayCds') || '').split(',').map((s) => s.trim()).filter(Boolean);
      const sortOrd = q.get('sortOrd') || 'minPrcUp';
      if (!sidoCd) return sendJson(req, res, 400, { error: '시도를 선택하세요.' });
      if (npayCds.length === 0) return sendJson(req, res, 400, { error: '조회할 항목을 선택하세요.' });
      if (npayCds.length > 300) return sendJson(req, res, 400, { error: '한 번에 조회할 수 있는 항목은 최대 300개입니다.' });
      if (!/^[0-9A-Za-z_,]+$/.test(npayCds.join(',')) || !/^[0-9]{2}$/.test(sidoCd) || (sgguCd && !/^[0-9]{6}$/.test(sgguCd))) {
        return sendJson(req, res, 400, { error: '잘못된 조회 조건입니다.' });
      }
      const data = await getPrices({ sidoCd, sgguCd, npayCds: npayCds.join(','), sortOrd });
      prunePriceCache();
      return sendJson(req, res, 200, data, 'public, max-age=300');
    }

    // 잘못된 정보 신고
    if (p === '/api/report' && req.method === 'POST') return handleReport(req, res);

    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, p);

    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
  } catch (e) {
    // 원인은 서버 로그에만 남기고, 화면에는 사용자가 읽을 수 있는 안내를 보낸다.
    console.error('[요청 오류]', req.method, req.url, (e && (e.stack || e.message)) || e);
    if (!res.headersSent) {
      const { status, error } = userFacingError(e);
      sendJson(req, res, status, { error, retryable: status === 503 });
    } else {
      res.end();
    }
  }
});

server.listen(PORT, () => {
  console.log('비급여 진료비 조회 서버 실행 중: http://localhost:' + PORT);
  console.log('사이트 주소:', SITE_URL);
});
