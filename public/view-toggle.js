// 모바일/PC 화면 전환. 선택은 기기에 저장한다.
(function () {
  var KEY = 'hira-view-mode';
  function apply(mode) {
    var pc = mode === 'pc';
    document.documentElement.classList.toggle('pc-view', pc);
    var meta = document.querySelector('meta[name="viewport"]');
    if (meta) meta.setAttribute('content', pc ? 'width=1040' : 'width=device-width, initial-scale=1');
    document.querySelectorAll('.view-toggle button').forEach(function (b) {
      b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
    });
    try { localStorage.setItem(KEY, mode); } catch (e) {}
  }
  function init() {
    var bar = document.createElement('div');
    bar.className = 'view-toggle';
    bar.innerHTML = '<button type="button" data-mode="mobile">모바일 화면</button>' +
      '<button type="button" data-mode="pc">PC 화면</button>';
    document.body.insertBefore(bar, document.body.firstChild);
    bar.addEventListener('click', function (e) {
      if (e.target.dataset && e.target.dataset.mode) apply(e.target.dataset.mode);
    });
    var saved = 'mobile';
    try { saved = localStorage.getItem(KEY) || 'mobile'; } catch (e) {}
    apply(saved === 'pc' ? 'pc' : 'mobile');
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
