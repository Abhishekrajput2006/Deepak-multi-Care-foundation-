/* Shared behaviour for every page that carries the site chrome (added by the Worker with /site.css).
   Offer strip: days left, hidden once the offer ends. Measurement lives in /analytics.js. */
(function () {
  document.querySelectorAll('[data-offer-until]').forEach(function (el) {
    var left = Math.ceil((Date.parse(el.getAttribute('data-offer-until')) - Date.now()) / 86400000);
    if (!(left > 0)) { el.hidden = true; return; }
    var t = left === 1 ? '1 day left' : left + ' days left';
    el.querySelectorAll('.days-left').forEach(function (d) { d.textContent = ' (' + t + ')'; });
  });
})();

/* "Look up your NGO, free" box on guides and state pages: the same search as the homepage; each result opens the
   NGO's profile. Events match the homepage lookup, with lookup_location guide or state. */
(function () {
  var box = document.querySelector('.si-lookup');
  if (!box) return;
  var input = box.querySelector('input'), list = box.querySelector('.si-lk-list'), timer = null, seq = 0;
  var where = box.getAttribute('data-lookup-location') || 'guide';
  function rec(name, props) { try { var A = window.SAMPOORNA_ANALYTICS; if (A && A.track) A.track(name, props); } catch (e) { /* never break the page */ } }
  function esc(s) { return String(s || '').replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  var SMALL = { of: 1, and: 1, for: 1, the: 1, in: 1, at: 1, on: 1, to: 1, by: 1, a: 1, an: 1, with: 1 };
  function tidy(n) {
    n = String(n || '');
    if (/[a-z]/.test(n) && /[A-Z]/.test(n)) return n;
    return n.toLowerCase().split(' ').map(function (w, i) {
      if (i > 0 && SMALL[w]) return w;
      if (/\./.test(w) || (!/[aeiou]/.test(w) && /^[a-z]{2,5}$/.test(w))) return w.toUpperCase();
      return w.replace(/(^|[-('/&])([a-z])/g, function (m, p, c) { return p + c.toUpperCase(); });
    }).join(' ');
  }
  input.addEventListener('input', function () {
    clearTimeout(timer);
    var q = input.value.trim();
    if (q.length < 3) { list.innerHTML = ''; return; }
    timer = setTimeout(function () {
      var mine = ++seq;
      fetch('/api/ngo-search?q=' + encodeURIComponent(q)).then(function (r) { return r.json(); }).then(function (d) {
        if (mine !== seq) return;
        var rows = (d && d.results) || [];
        list.innerHTML = rows.length
          ? rows.slice(0, 8).map(function (r) {
              return '<li><a href="/ngo/' + encodeURIComponent(r.slug) + '" data-lk="1"><b>' + esc(tidy(r.name)) + '</b><span>' + esc([r.state, r.sector].filter(Boolean).join(' · ')) + '</span></a></li>';
            }).join('')
          : '<li><a href="mailto:founder@sampoornaintelligence.com?subject=Add%20our%20NGO" data-cta="lookup_add_ngo"><b>No NGO found by that name</b><span>Try a shorter name, or write to us to add yours</span></a></li>';
        var n = rows.length;
        rec('ngo_lookup_search', { query_length: q.length, result_count: Math.min(n, 8), result_bucket: n === 0 ? '0' : (n <= 3 ? '1-3' : '4-8'), lookup_location: where });
        if (!n) rec('ngo_lookup_no_result', { query_length: q.length, lookup_location: where });
      }).catch(function () { list.innerHTML = ''; rec('ngo_lookup_error', { failure_type: 'network', lookup_location: where }); });
    }, 260);
  });
  input.addEventListener('keydown', function (e) { if (e.key === 'Escape') list.innerHTML = ''; });
  list.addEventListener('click', function (e) {
    var a = e.target.closest('a[data-lk]');
    if (!a) return;
    var items = [].slice.call(list.querySelectorAll('a[data-lk]'));
    rec('ngo_lookup_select', { result_position: items.indexOf(a) + 1, result_count: items.length, lookup_location: where });
  });
  document.addEventListener('click', function (e) { if (!box.contains(e.target)) list.innerHTML = ''; });
})();
