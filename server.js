// 비급여 진료비 조회 — 심평원 프록시 서버 (의존성 없음, Node 내장 모듈만 사용)
// 건강보험심사평가원 비급여 진료비용 정보(https://www.hira.or.kr/npay/rb) API를
// 서버에서 대신 호출해 브라우저에 전달한다. (브라우저 직접 호출은 CORS에 막힌다)
//
// 2026-12 개편: 시도·시군구·항목 카탈로그는 빌드 시점에 public/data/*.json 으로
// 미리 만들어 두고(scripts/build-data.js), 서버는 가격 조회만 실시간으로 중계한다.
// 가격 응답은 메모리에 캐시하고, 같은 조회가 동시에 들어오면 한 번만 심평원에 간다.
//
// 2026-12-18 속도 개선 3단계:
//  1) PAGE_SIZE 100 → 2000, 2,000건 초과 시에만 추가 페이지 (lib/collect.js)
//  2) 하위코드가 많은 항목은 3~4그룹 분할 병렬 호출 (lib/collect.js)
//  3) 인기 지역·항목은 public/data/static/ 사전 생성 경량 JSON 을 즉시 서빙(0.3초 목표),
//     없는 조합만 1·2단계 실시간 조회로 폴백한다.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { collectPrices, arrayToLightRow, LIGHT_COLUMNS } = require('./lib/collect');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(PUBLIC_DIR, 'data');
const VAR_DIR = path.join(__dirname, 'var');
const SITE_URL = process.env.SITE_URL || 'https://hira-npay.onrender.com';

const PRICE_TTL_MS = 6 * 60 * 60 * 1000; // 가격 캐시 6시간 (공시 자료는 월 단위 갱신)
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

// ---------------- 가격 캐시 ----------------
// key → { at, data, promise }
const priceCache = new Map();

function priceCacheKey({ sidoCd, sgguCd, npayCds, sortOrd }) {
  const codes = String(npayCds || '').split(',').map((s) => s.trim()).filter(Boolean).sort();
  return [sidoCd, sgguCd || '', codes.join(','), sortOrd || 'minPrcUp'].join('|');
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

// ---------------- 사전 생성 정적 캐시 (3단계) ----------------
// scripts/build-static-cache.js 가 만든 public/data/static/manifest.json 과
// 지역·항목별 경량 JSON 을 그대로 서빙한다. 파일이 없는 조합은 null → 실시간 폴백.
const STATIC_DIR = path.join(DATA_DIR, 'static');
let staticManifest = null;

function staticCodesHash(codes) {
  const sorted = [...codes].sort().join(',');
  return crypto.createHash('sha1').update(sorted).digest('hex').slice(0, 16);
}

function staticRequestKey(sidoCd, sgguCd, codes) {
  return sidoCd + '|' + (sgguCd || '') + '|' + staticCodesHash(codes);
}

function loadStaticManifest() {
  if (staticManifest) return staticManifest;
  const map = new Map();
  let generatedAt = null;
  let updatedAt = null;
  try {
    const m = JSON.parse(fs.readFileSync(path.join(STATIC_DIR, 'manifest.json'), 'utf8'));
    for (const e of m.entries || []) if (e && e.key) map.set(e.key, e);
    generatedAt = m.generatedAt || null;
    updatedAt = m.updatedAt || null;
  } catch (e) {
    // 정적 캐시가 없으면 실시간 조회만으로 동작한다.
  }
  staticManifest = { map, generatedAt, updatedAt };
  return staticManifest;
}

// 파일 경로 → { rows(펼친 경량 행 배열), total, pubYm, updatedAt, builtAt, summary } | null
const staticFileCache = new Map();

function loadStaticFile(entry) {
  if (!entry || !entry.file) return null;
  if (staticFileCache.has(entry.file)) return staticFileCache.get(entry.file);
  let loaded = null;
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(DATA_DIR, entry.file), 'utf8'));
    const columns = raw.columns || LIGHT_COLUMNS;
    const pubYm = raw.pubYm || entry.pubYm || null;
    const rows = (raw.rows || []).map((arr) => arrayToLightRow(arr, columns, pubYm));
    loaded = {
      total: raw.total != null ? raw.total : rows.length,
      rows,
      pubYm,
      summary: raw.summary || null,
      builtAt: raw.builtAt || null,
      updatedAt: raw.updatedAt || entry.updatedAt || null,
    };
  } catch (e) {
    console.error('정적 캐시 읽기 실패:', entry.file, e.message);
    loaded = null;
  }
  staticFileCache.set(entry.file, loaded);
  return loaded;
}

// 지역+항목 정적 JSON 이 있으면 즉시 돌려준다. 없으면 null.
function getStaticPrices({ sidoCd, sgguCd, npayCds, sortOrd }) {
  if (sortOrd && sortOrd !== 'minPrcUp') return null; // 정적 파일은 최저가 낮은 순으로 저장
  if (sgguCd) return null; // 시군구별 파일은 두지 않는다 (요청 시 실시간 조회)
  const codes = String(npayCds || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (codes.length === 0) return null;
  const entry = loadStaticManifest().map.get(staticRequestKey(sidoCd, '', codes));
  if (!entry) return null;
  const loaded = loadStaticFile(entry);
  if (!loaded) return null;
  return {
    total: loaded.total,
    rows: loaded.rows,
    pubYm: loaded.pubYm,
    summary: loaded.summary,
    fetchedAt: loaded.builtAt,
    cached: true,
    cachedStatic: true,
    staticUpdatedAt: loaded.updatedAt,
    itemCode: entry.itemCode || null,
    itemName: entry.itemName || null,
    sidoNm: entry.sidoNm || null,
  };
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
  // robots.txt·sitemap.xml 은 크롤러가 자주 다시 읽는다. 길게 캐시하면 크롤링 정책이 바뀌었을 때 반영이 늦어진다.
  if (urlPath === '/robots.txt' || urlPath === '/sitemap.xml') return 'public, max-age=600';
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
// 잘못된 퍼센트 인코딩(예: /%E0%A4%A)처럼 클라이언트가 보낸 주소가 깨진 경우는
// 서버 오류(500)가 아니라 400 Bad Request 로 돌려준다. 크롤러가 이런 주소를 건드려도
// Search Console 에 5xx 로 잡히지 않는다.
class BadRequestError extends Error {}

function resolvePublic(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch (e) {
    throw new BadRequestError('주소 인코딩이 올바르지 않습니다.');
  }
  const rel = decoded.replace(/^\/+/, '');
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
  // /r/{지역}/{항목}/ 처럼 끝에 슬래시가 붙으면 canonical 주소로 301 이동 (중복 URL 방지)
  if (/^\/r\/[a-z-]+\/[a-z0-9-]+\/$/.test(p)) {
    const target = p.replace(/\/$/, '');
    const check = resolvePublic(target + '.html');
    if (check && fs.existsSync(check)) {
      res.writeHead(301, { Location: target, 'Cache-Control': 'public, max-age=3600' });
      return res.end();
    }
  }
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
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch (e) {
      throw new BadRequestError('요청 주소가 올바르지 않습니다.');
    }
    const q = url.searchParams;
    const p = url.pathname;

    if (p === '/api/health') {
      const meta = loadDataJson('meta.json');
      const sm = loadStaticManifest();
      return sendJson(req, res, 200, {
        ok: true,
        builtAt: meta && meta.generatedAt,
        startedAt: STARTED_AT, // 배포(재시작) 반영 확인용
        cacheSize: priceCache.size,
        staticCombos: sm.map.size,
        staticUpdatedAt: sm.updatedAt,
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
      const query = { sidoCd, sgguCd, npayCds: npayCds.join(','), sortOrd };
      // 3단계: 사전 생성 정적 JSON 이 있으면 즉시 서빙 (~0.3초). 없으면 1·2단계 실시간 조회.
      const stat = getStaticPrices(query);
      if (stat) return sendJson(req, res, 200, stat, 'public, max-age=300');
      const data = await getPrices(query);
      prunePriceCache();
      return sendJson(req, res, 200, data, 'public, max-age=300');
    }

    // 잘못된 정보 신고
    if (p === '/api/report' && req.method === 'POST') return handleReport(req, res);

    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, p);

    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
  } catch (e) {
    if (e instanceof BadRequestError) {
      console.warn('[잘못된 요청]', req.method, req.url, e.message);
      if (!res.headersSent) sendText(req, res, 400, '잘못된 요청 주소입니다.', 'text/plain; charset=utf-8');
      else res.end();
      return;
    }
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
