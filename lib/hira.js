// 건강보험심사평가원(심평원) 비급여 진료비용 정보 API 클라이언트.
// 서버(server.js)와 데이터 빌드 스크립트(scripts/build-data.js)가 함께 쓴다.
// 외부 의존성 없이 Node 내장 모듈만 사용한다.
//
// 2026-12 보강: 심평원 쪽에서 간헐적으로 TLS 연결을 끊는 문제
// ("Client network socket disconnected before secure TLS connection was established") 대응.
//  - 전용 https.Agent 로 연결을 재사용(keep-alive)하고 동시 연결 수를 5개로 제한한다.
//    (2026-12-18: 하위코드 그룹 분할 병렬 호출을 위해 3 → 5로 올림. Render 무료 512MB 기준)
//  - IPv4 를 우선 사용한다 (family: 4).
//  - 네트워크/TLS 오류·타임아웃·5xx·응답 파싱 실패는 최대 5회까지 지수 백오프로 재시도한다.
'use strict';

const https = require('https');

const HIRA_HOST = 'www.hira.or.kr';
const HIRA_BASE = '/npay/rb';
const REFERER = 'https://www.hira.or.kr/npay/index.do';

const MAX_ATTEMPTS = 5; // 1회 시도 + 최대 4회 재시도
const RETRY_BASE_MS = 500; // 500ms → 1000ms → 2000ms → 4000ms (+ 지터)
const REQUEST_TIMEOUT_MS = 45000;

// eXbuilder massdata 본문에 들어가는 dmParam 필드 (전부 문자열, 빈 값도 포함)
const DM_FIELDS = [
  'sidoCd', 'sgguCd', 'emdongCd', 'sidoNm', 'sgguNm', 'emdongNm', 'clCd',
  'yadmNm', 'npayCdNm', 'npayCds', 'npayLdivCd', 'ykiho', 'totalRowCount',
  'pageRowCount', 'viewPageCount', 'currentPageIndex', 'sortOrd', 'npayCd',
  'xPos', 'yPos', 'isDev', 'schType', 'schDtlTxt',
];

// ---------------- 연결 재사용 (keep-alive) ----------------
// 요청마다 새 TCP/TLS 핸드셰이크를 열면 대량 조회(20페이지) 때 심평원이
// 동시 연결을 부담스러워해 소켓을 끊는 일이 생긴다. 하나의 Agent로 연결을 재사용한다.
let agent = null;

function getAgent() {
  if (!agent) {
    agent = new https.Agent({
      keepAlive: true,
      keepAliveMsecs: 15000,
      maxSockets: 5,
      maxFreeSockets: 5,
      scheduling: 'lifo',
      timeout: REQUEST_TIMEOUT_MS,
    });
  }
  return agent;
}

// TLS/소켓이 깨진 연결이 풀에 남아 있으면 이후 요청도 연달아 실패한다.
// 그럴 때는 에이전트를 버리고 새 연결 풀을 만든다.
function resetAgent() {
  const dead = agent;
  agent = null;
  if (dead) {
    try {
      dead.destroy();
    } catch (e) {
      /* 이미 정리된 경우 무시 */
    }
  }
}

// ---------------- 요청 본문 ----------------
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

// ---------------- 재시도 판단 ----------------
const RETRYABLE_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'EPIPE',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ENETUNREACH',
  'ENETDOWN',
  'EHOSTUNREACH',
  'ERR_STREAM_PREMATURE_CLOSE',
]);

const SOCKET_ERROR_RE = /socket disconnected|secure TLS|TLS|handshake|ECONNRESET|EPIPE|socket hang up|premature close/i;

function isRetryable(err) {
  if (!err) return false;
  if (err.retryable === true) return true;
  if (err.retryable === false) return false;
  if (err.code && RETRYABLE_CODES.has(err.code)) return true;
  return SOCKET_ERROR_RE.test(String(err.message || ''));
}

function isSocketError(err) {
  if (!err) return false;
  if (err.code && RETRYABLE_CODES.has(err.code)) return true;
  return SOCKET_ERROR_RE.test(String(err.message || ''));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------- 단일 요청 ----------------
// 성공하면 파싱된 JSON 을, 실패하면 err.retryable 로 재시도 가능 여부를 붙인 오류를 넘긴다.
function requestOnce(endpoint, params) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err || new Error('심평원 요청 실패'));
    };

    const { body, token } = buildBody(params);
    let req;
    try {
      req = https.request(
        {
          hostname: HIRA_HOST,
          path: HIRA_BASE + endpoint,
          method: 'POST',
          family: 4, // IPv4 우선 (일부 환경에서 IPv6 경로가 막혀 핸드셰이크가 끊긴다)
          agent: getAgent(),
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Content-Length': Buffer.byteLength(body),
            Connection: 'keep-alive',
            Cookie: 'CSRF_TOKEN=' + encodeURIComponent(token),
            Referer: REFERER,
            'User-Agent':
              'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
          },
        },
        (res) => {
          let data = '';
          res.setEncoding('utf8'); // 청크 경계에서 한글이 깨지지 않게
          res.on('data', (c) => (data += c));
          res.on('error', (err) => fail(err));
          res.on('end', () => {
            const status = res.statusCode || 0;
            if (status >= 500) {
              const err = new Error('심평원 서버 응답 오류 (HTTP ' + status + ')');
              err.statusCode = status;
              err.retryable = true;
              return fail(err);
            }
            if (status >= 400) {
              const err = new Error('심평원 요청 거부 (HTTP ' + status + ')');
              err.statusCode = status;
              err.retryable = false;
              return fail(err);
            }
            try {
              done(JSON.parse(data));
            } catch (e) {
              // 오류 안내 HTML 이 오거나 응답이 잘린 경우 — 대개 다시 부르면 회복된다.
              const err = new Error('심평원 응답 파싱 실패 (HTTP ' + status + ')');
              err.statusCode = status;
              err.retryable = true;
              fail(err);
            }
          });
        }
      );
    } catch (e) {
      e.retryable = isRetryable(e);
      return fail(e);
    }

    req.setTimeout(REQUEST_TIMEOUT_MS, () => {
      const err = new Error('심평원 응답 시간 초과');
      err.code = 'ETIMEDOUT';
      err.retryable = true;
      req.destroy(err);
    });
    req.on('error', (err) => fail(err));
    req.end(body);
  });
}

// ---------------- 재시도 포함 호출 ----------------
async function callHira(endpoint, params) {
  let lastErr = null;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      return await requestOnce(endpoint, params);
    } catch (err) {
      lastErr = err;
      const retryable = isRetryable(err);

      // 끊긴 연결이 keep-alive 풀에 남아 있으면 다음 요청도 실패하므로 풀을 비운다.
      if (isSocketError(err)) resetAgent();

      if (!retryable || attempt >= MAX_ATTEMPTS) break;

      const backoff = RETRY_BASE_MS * 2 ** (attempt - 1) + Math.floor(Math.random() * 250);
      console.warn(
        '[심평원] ' + endpoint + ' 요청 실패 (' + attempt + '/' + MAX_ATTEMPTS + '): ' +
          (err.code ? err.code + ' ' : '') + err.message + ' → ' + backoff + 'ms 후 재시도'
      );
      await sleep(backoff);
    }
  }

  throw lastErr || new Error('심평원 요청 실패');
}

// 항목 전체 목록 (검색어를 비우면 963개 전체를 준다). 시도/시군구 목록도 여기서.
async function fetchSidoList() {
  const d = await callHira('/selectSidoCdList.do', {});
  return d.dsSidoCdList || [];
}
async function fetchSgguList(sidoCd) {
  const d = await callHira('/selectSgguCdList.do', { sidoCd });
  return d.dsSgguCdList || [];
}
async function fetchItemCatalog() {
  const d = await callHira('/selectNpayCdListInclLdivCd.do', { npayCdNm: '' });
  return d.dsNpayCdList || [];
}
function fetchPricePage(params) {
  return callHira('/selectNpayDamtPubList.do', params);
}

module.exports = {
  callHira,
  fetchSidoList,
  fetchSgguList,
  fetchItemCatalog,
  fetchPricePage,
  // 테스트·점검용
  getAgent,
  resetAgent,
};
