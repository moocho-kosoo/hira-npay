// 건강보험심사평가원(심평원) 비급여 진료비용 정보 API 클라이언트.
// 서버(server.js)와 데이터 빌드 스크립트(scripts/build-data.js)가 함께 쓴다.
// 외부 의존성 없이 Node 내장 모듈만 사용한다.
'use strict';

const https = require('https');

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
// 일시적 네트워크 오류(연결 끊김 등)에 대비해 최대 5회 재시도
function callHira(endpoint, params, attempt = 1) {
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
    req.setTimeout(45000, () => req.destroy(new Error('심평원 응답 시간 초과')));
    req.on('error', (err) => {
      if (attempt < 5) {
        setTimeout(() => callHira(endpoint, params, attempt + 1).then(resolve, reject), 1000 * 2 ** (attempt - 1));
      } else {
        reject(err);
      }
    });
    req.write(body);
    req.end();
  });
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
};
