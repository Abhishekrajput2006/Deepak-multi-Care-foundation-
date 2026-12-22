/* Evidence Labs film cards on NGO profiles, guides, state pages and the homepage (worker/src/index.ts filmCardHtml).
   The film loads from youtube-nocookie only when someone presses play; play and progress (25/50/75/90, complete)
   go to GA4 + PostHog through window.SAMPOORNA_ANALYTICS (consent-gated), read from the player's own postMessage
   channel, so no YouTube script loads on our pages. */
(function () {
  if (window.__siFilmCards) return; // the card script can appear twice on a page; run once
  window.__siFilmCards = true;
  var YT = 'https://www.youtube-nocookie.com';
  var players = [];
  function track(name, props) { try { var A = window.SAMPOORNA_ANALYTICS; if (A) A.track(name, props || {}); } catch (e) { /* never break the page */ } }
  function load(box) {
    var id = box.getAttribute('data-video');
    var film = box.getAttribute('data-film') || id;
    var place = box.getAttribute('data-place') || 'card';
    var btn = box.querySelector('button');
    var f = document.createElement('iframe');
    f.src = YT + '/embed/' + id + '?autoplay=1&rel=0&enablejsapi=1&origin=' + encodeURIComponent(location.origin);
    f.title = ((btn && btn.getAttribute('aria-label')) || 'Sampoorna Evidence film').replace(/^Play: /, '');
    f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    f.allowFullscreen = true;
    box.innerHTML = '';
    box.appendChild(f);
    var p = { iframe: f, film: film, place: place, marks: {}, done: false };
    players.push(p);
    f.addEventListener('load', function () {
      var hello = function () { try { f.contentWindow.postMessage(JSON.stringify({ event: 'listening', id: film, channel: 'widget' }), YT); } catch (e) { /* ignore */ } };
      hello(); setTimeout(hello, 1000); setTimeout(hello, 3000);
    });
    track('film_play', { film: film, film_place: place, film_start_s: 0 });
  }
  window.addEventListener('message', function (e) {
    if (e.origin !== YT || typeof e.data !== 'string') return;
    var p = null;
    for (var i = 0; i < players.length; i++) if (players[i].iframe.contentWindow === e.source) p = players[i];
    if (!p) return;
    var d; try { d = JSON.parse(e.data); } catch (err) { return; }
    var info = d && d.info;
    if (!info) return;
    if (info.playerState === 0 && !p.done) { p.done = true; track('film_complete', { film: p.film, film_place: p.place }); }
    if (info.duration) p.duration = info.duration;
    if (typeof info.currentTime === 'number' && p.duration) {
      var pct = (info.currentTime / p.duration) * 100;
      [25, 50, 75, 90].forEach(function (m) {
        if (pct >= m && !p.marks[m]) { p.marks[m] = 1; track('film_progress', { film: p.film, film_percent: m, film_place: p.place }); }
      });
    }
  });
  // The sliding row: arrows move one film at a time, grey out at each end, and hide when every film fits.
  function wireRow(row) {
    if (row.__wired) return;
    row.__wired = true;
    var holder = row.parentNode;
    var nav = holder && holder.querySelector('.si-films-nav');
    if (!nav) return;
    var prev = nav.querySelector('[data-dir="-1"]'), next = nav.querySelector('[data-dir="1"]');
    function step() {
      var card = row.querySelector('.si-film');
      if (!card) return row.clientWidth;
      var gap = parseFloat(getComputedStyle(row).columnGap || getComputedStyle(row).gap) || 0;
      return card.getBoundingClientRect().width + gap;
    }
    function update() {
      var max = row.scrollWidth - row.clientWidth;
      nav.hidden = max <= 2;
      prev.disabled = row.scrollLeft <= 2;
      next.disabled = row.scrollLeft >= max - 2;
    }
    function go(dir) {
      row.scrollBy({ left: dir * step(), behavior: 'smooth' });
      track('film_row_scroll', { direction: dir > 0 ? 'next' : 'previous' });
    }
    prev.addEventListener('click', function () { go(-1); });
    next.addEventListener('click', function () { go(1); });
    row.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
      if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
    });
    row.addEventListener('scroll', function () { window.requestAnimationFrame(update); }, { passive: true });
    window.addEventListener('resize', update);
    update();
  }
  function wire() {
    document.querySelectorAll('.si-film-player[data-video]').forEach(function (box) {
      var btn = box.querySelector('button');
      if (btn && !btn.__wired) { btn.__wired = true; btn.addEventListener('click', function () { load(box); }); }
    });
    document.querySelectorAll('.si-films-track').forEach(wireRow);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire); else wire();
})();
