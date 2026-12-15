// SEO 정적 페이지 공통 요소: 검색엔진 확인 태그, 측정 스니펫, 안내 문구, FAQ 구조화 데이터.
// scripts/build-data.js 가 페이지를 만들 때 쓰고, 이미 만들어진 페이지를 같은 내용으로
// 다시 채울 때도 이 파일을 그대로 쓴다(두 경로의 결과가 같아야 한다).
'use strict';

const GA_MEASUREMENT_ID = 'G-9MLXLKW38M';
const NAVER_SITE_VERIFICATION = '9957dca04340cd4292d15be5978669b44f35bc2c';

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function pubYmLabel(pubYm) {
  if (!pubYm || String(pubYm).length !== 6) return '최신 공시';
  return String(pubYm).slice(0, 4) + '년 ' + Number(String(pubYm).slice(4)) + '월';
}

// <head> 에 넣는 확인 태그 + GA4 스니펫 (public/index.html 과 같은 내용·같은 위치)
function headSnippet() {
  return '<meta name="naver-site-verification" content="' + NAVER_SITE_VERIFICATION + '">\n' +
    '<!-- Google tag (gtag.js) - 방문자 측정용 -->\n' +
    '<script async src="https://www.googletagmanager.com/gtag/js?id=' + GA_MEASUREMENT_ID + '"></script>\n' +
    '<script>\n' +
    '  window.dataLayer = window.dataLayer || [];\n' +
    '  function gtag(){dataLayer.push(arguments);}\n' +
    "  gtag('js', new Date());\n" +
    "  gtag('config', '" + GA_MEASUREMENT_ID + "');\n" +
    '</script>';
}

// 자주 묻는 질문 3개. 화면(FAQ)과 FAQPage 구조화 데이터가 같은 문구를 쓴다.
function faqItems({ sidoNm, itemName, pubYm }) {
  const when = pubYmLabel(pubYm);
  return [
    {
      q: '공시된 금액을 그대로 내면 되나요?',
      a: '공시 금액은 의료기관이 건강보험심사평가원에 신고한 기준 금액입니다. 실제로는 진료 범위와 사용한 재료·검사에 따라 달라질 수 있으므로, 받을 진료에 대한 비용은 병원에서 안내받아 확인하는 것이 정확합니다.',
    },
    {
      q: sidoNm + '에서 ' + itemName + ' 가격 차이가 큰 이유는 무엇인가요?',
      a: '비급여 항목은 건강보험이 적용되지 않아 의료기관이 가격을 직접 정합니다. 사용하는 장비와 재료, 진료에 포함되는 범위, 의료진 구성과 시설 같은 조건이 달라 금액 차이가 생깁니다. 이 페이지의 표에서 최저가와 최고가를 함께 보고 2~3곳을 골라 비교해 보세요.',
    },
    {
      q: '이 자료는 언제 기준인가요?',
      a: when + ' 공시 자료를 바탕으로 했습니다. 공시 이후 금액이 바뀔 수 있으므로 방문 전에 병원에 전화로 한 번 더 확인하는 것이 가장 정확합니다.',
    },
  ];
}

// 표 아래에 들어가는 안내 문단·체크리스트·FAQ. 의료적 판단이나 특정 병원 권유는 넣지 않는다.
function guideSection({ sidoNm, itemName, pubYm }) {
  const faq = faqItems({ sidoNm, itemName, pubYm });
  const faqHtml = faq
    .map((f) => '<details class="faq-item"><summary>' + esc(f.q) + '</summary><p>' + esc(f.a) + '</p></details>')
    .join('\n      ');

  return `  <section class="card guide" id="guide">
    <h2>병원마다 진료비가 다른 이유와 방문 전 확인사항</h2>

    <h3>왜 병원마다 비급여 진료비가 다른가요?</h3>
    <p>비급여 항목은 건강보험이 적용되지 않아 의료기관이 가격을 직접 정하고, 그 금액을 건강보험심사평가원에 공시합니다. 그래서 ${esc(itemName)} 같은 항목은 아래와 같은 조건 차이로 병원마다 금액이 달라집니다.</p>
    <ul>
      <li>사용하는 장비와 재료의 종류·등급, 교체 주기</li>
      <li>진료비에 포함되는 범위 — 검사·마취·재료·사후 처치가 포함인지, 1회 기준인지 치료 기간 전체 기준인지</li>
      <li>의료진 구성과 인력, 시설과 장비를 유지하는 비용</li>
      <li>병원이 있는 지역과 운영 규모에 따른 비용 차이</li>
    </ul>
    <p>위 표는 ${esc(sidoNm)} 지역에서 공시된 금액을 낮은 순으로 정렬한 것입니다. 금액이 낮거나 높다고 해서 진료의 질이 그에 비례한다는 뜻은 아니며, 이 페이지는 어떤 병원이나 진료를 권하지 않습니다. 진료를 받을지, 어느 병원에서 받을지는 상담 내용을 확인한 뒤 본인이 정할 일입니다.</p>

    <h3>병원 방문 전 확인 체크리스트</h3>
    <ol class="checklist">
      <li><strong>진료비에 무엇이 포함되는지</strong> 확인하세요. 마취·검사·재료·사후 처치가 포함인지, 1회 기준인지 전체 치료 기준인지에 따라 실제 부담액이 달라집니다.</li>
      <li><strong>재진과 추가 검사 비용이 따로 있는지</strong> 확인하세요. 치료 횟수, 경과 관찰, 추가 검사 때 비용이 더 발생하는지 물어보면 좋습니다.</li>
      <li><strong>공시 기준일을 확인하세요.</strong> 이 페이지는 ${esc(pubYmLabel(pubYm))} 공시 자료입니다. 그 이후 금액이 바뀔 수 있으니 방문 전 전화로 현재 금액을 확인하세요.</li>
    </ol>

    <h3>자주 묻는 질문</h3>
      ${faqHtml}
  </section>`;
}

// FAQPage 구조화 데이터. 화면에 보이는 FAQ 와 같은 문구만 넣는다.
function faqJsonLd({ sidoNm, itemName, pubYm, canonical }) {
  const data = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqItems({ sidoNm, itemName, pubYm }).map((f) => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: f.a },
    })),
  };
  if (canonical) data.url = canonical;
  return '<script type="application/ld+json">\n' + JSON.stringify(data, null, 2).replace(/</g, '\\u003c') + '\n</script>';
}

module.exports = {
  GA_MEASUREMENT_ID,
  NAVER_SITE_VERIFICATION,
  esc,
  pubYmLabel,
  headSnippet,
  faqItems,
  guideSection,
  faqJsonLd,
};
