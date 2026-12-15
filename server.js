// 비급여 진료비 조회 — 심평원 프록시 서버 (의존성 없음, Node 내장 모듈만 사용)
// 건강보험심사평가원 비급여 진료비용 정보(https://www.hira.or.kr/npay/rb) API를
// 서버에서 대신 호출해 브라우저에 전달한다. (브라우저 직접 호출은 CORS에 막힌다)
'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const HIRA_HOST = 'www.hira.or.kr';
const HIRA_BASE = '/npay/rb';
const REFERER = 'https://www.hira.or.kr/npay/index.do';

// eXbuilder massdata 본문에 들어가는 dmParam 필드 (전부 문자열, 빈 값도 포함)
const DM_FIELDS = [
  'sidoCd', 'sgguCd', 'emdongCd', 'sidoNm', 'sgguNm', 'emdongNm', 'clCd',
  'yadmNm', 'npayCdNm', 'npayCds', 'npayLdivCd', 'ykiho', 'totalRowCount',
  'pageRowCount', 'viewPageCount', 'currentPageIndex', 'sortOrd', 'npayCd',
  'xPos', 'yPos', 'isDev', 'schType', 'schDtlTxt',
];

// CSRF 토큰: 32자 영숫자 난수를 base64 인코딩 (심평원 클라이언트와 동일 방식)
function csrfToken() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < 32; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return Buffer.from(s).toString('base64');
}

function buildBody(params) {
  const token = csrfToken();
  const parts = DM_FIELDS.map(
    (f) => encodeURIComponent('@d1#' + f) + '=' + encodeURIComponent(params[f] ?? '')
  );
  parts.push(encodeURIComponent('@d#') + '=' + encodeURIComponent('@d1#'));
  parts.push(encodeURIComponent('@d1#') + '=' + encodeURIComponent('dmParam'));
  parts.push(encodeURIComponent('@d1#tp') + '=' + encodeURIComponent('dm'));
  parts.push('_csrf=' + encodeURIComponent(token));
  return { body: parts.join('&'), token };
}

// 심평원 엔드포인트 호출 (POST, application/x-www-form-urlencoded)
// 일시적 네트워크 오류(프록시 터널 타임아웃 등)에 대비해 최대 3회 재시도
function hira(endpoint, params, attempt = 1) {
  return new Promise((resolve, reject) => {
    const { body, token } = buildBody(params);
    const req = https.request(
      {
        hostname: HIRA_HOST,
        path: HIRA_BASE + endpoint,
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(body),
          Cookie: 'CSRF_TOKEN=' + encodeURIComponent(token),
          Referer: REFERER,
          'User-Agent':
            'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
        },
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(data));
          } catch (e) {
            reject(new Error('심평원 응답 파싱 실패 (HTTP ' + res.statusCode + ')'));
          }
        });
      }
    );
    req.on('error', (err) => {
      if (attempt < 3) {
        setTimeout(() => hira(endpoint, params, attempt + 1).then(resolve, reject), 1000 * attempt);
      } else {
        reject(err);
      }
    });
    req.write(body);
    req.end();
  });
}

function sendJson(res, status, obj) {
  const payload = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    // 안드로이드 앱(Capacitor, https://localhost)에서 API 호출 허용
    'Access-Control-Allow-Origin': '*',
  });
  res.end(payload);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

function serveStatic(req, res) {
  let urlPath = decodeURIComponent(req.url.split('?')[0]);
  if (urlPath === '/') urlPath = '/index.html';
  const filePath = path.join(PUBLIC_DIR, urlPath);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('찾을 수 없습니다.');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const q = url.searchParams;

    // 시도 목록
    if (url.pathname === '/api/sido' && req.method === 'GET') {
      const data = await hira('/selectSidoCdList.do', {});
      return sendJson(res, 200, { list: data.dsSidoCdList || [] });
    }

    // 시군구 목록
    if (url.pathname === '/api/sggu' && req.method === 'GET') {
      const sidoCd = q.get('sidoCd') || '';
      const data = await hira('/selectSgguCdList.do', { sidoCd });
      return sendJson(res, 200, { list: data.dsSgguCdList || [] });
    }

    // 항목 검색 (트리)
    if (url.pathname === '/api/items' && req.method === 'GET') {
      const npayCdNm = q.get('q') || '';
      if (!npayCdNm) return sendJson(res, 400, { error: '검색어를 입력하세요.' });
      const data = await hira('/selectNpayCdListInclLdivCd.do', { npayCdNm });
      return sendJson(res, 200, { list: data.dsNpayCdList || [] });
    }

    // 병원별 가격 목록 (여러 항목 동시 조회, 전체 페이지 수집)
    if (url.pathname === '/api/prices' && req.method === 'GET') {
      const sidoCd = q.get('sidoCd') || '';
      const sgguCd = q.get('sgguCd') || '';
      const npayCds = (q.get('npayCds') || '').split(',').map((s) => s.trim()).filter(Boolean);
      const sortOrd = q.get('sortOrd') || 'minPrcUp';
      if (!sidoCd) return sendJson(res, 400, { error: '시도를 선택하세요.' });
      if (npayCds.length === 0) return sendJson(res, 400, { error: '조회할 항목을 선택하세요.' });
      if (npayCds.length > 300) {
        return sendJson(res, 400, { error: '한 번에 조회할 수 있는 항목은 최대 300개입니다.' });
      }

      const rows = [];
      let total = 0;
      const PAGE_SIZE = 100;
      const MAX_ROWS = 2000;
      const fetchPage = (page) =>
        hira('/selectNpayDamtPubList.do', {
          sidoCd,
          sgguCd,
          npayCds: npayCds.join(','),
          schType: 'npay',
          sortOrd,
          pageRowCount: String(PAGE_SIZE),
          currentPageIndex: String(page),
          totalRowCount: '0',
          viewPageCount: '5',
        });
      // 1페이지를 먼저 가져와 전체 건수를 확인한 뒤, 나머지 페이지는
      // 5개씩 병렬로 가져온다. 기존 순차 수집은 서울 임플란트(7,183건)
      // 기준 20번 연속 호출로 약 70초가 걸렸다.
      const first = await fetchPage(1);
      const firstList = first.dsNpayDamtPubList || [];
      total = parseInt((first.dmParam && first.dmParam.totalRowCount) || '0', 10);
      rows.push(...firstList);
      const pagesNeeded = Math.min(
        Math.ceil(total / PAGE_SIZE),
        Math.ceil(MAX_ROWS / PAGE_SIZE)
      );
      for (let start = 2; start <= pagesNeeded; start += 5) {
        const batch = [];
        for (let p = start; p < Math.min(start + 5, pagesNeeded + 1); p++) {
          batch.push(fetchPage(p));
        }
        const results = await Promise.all(batch);
        for (const data of results) rows.push(...(data.dsNpayDamtPubList || []));
        if (rows.length >= MAX_ROWS) break;
      }
      if (rows.length > MAX_ROWS) rows.length = MAX_ROWS;
      // 공시 기준년월: 가장 많은 행의 pubYm
      const ymCount = {};
      for (const r of rows) if (r.pubYm) ymCount[r.pubYm] = (ymCount[r.pubYm] || 0) + 1;
      const pubYm = Object.entries(ymCount).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
      return sendJson(res, 200, { total, rows, pubYm });
    }

    if (req.method === 'GET') return serveStatic(req, res);
    res.writeHead(405);
    res.end('Method Not Allowed');
  } catch (e) {
    console.error(e);
    sendJson(res, 500, { error: '서버 오류: ' + e.message });
  }
});

server.listen(PORT, () => {
  console.log('비급여 진료비 조회 서버 실행 중: http://localhost:' + PORT);
});
