// Token Radar dashboard: renders window.RADAR (written by main.ts into ../data.js).
// Static and offline: no fetch, no external asset, every byte comes from data.js.
// Hash routing: #p=<slug> opens a protocol detail, #cat=..&chain=..&q=.. presets filters.
(function () {
  'use strict';
  var D = window.RADAR;
  var rows = D.rows.slice();
  var state = { q: '', cat: '', chain: '', watchOnly: false, minv: 0, sortK: 'rank', sortDir: 1, sel: null };

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function usd(n) {
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + Math.round(n);
  }
  function pct(n) { return n == null ? '—' : (n >= 0 ? '+' : '') + n.toFixed(1) + '%'; }
  function pctCls(n) { return n == null ? '' : n >= 0 ? 'pos' : 'neg'; }

  // Header stats
  $('stats').innerHTML =
    '<div class="stat"><b>' + D.board_size + '</b><span>protocols ranked</span></div>' +
    '<div class="stat"><b>' + D.watchlist_size + '</b><span>watchlist covered</span></div>' +
    '<div class="stat"><b>' + D.early_size + '</b><span>early finds</span></div>' +
    '<div class="stat"><b>' + usd(D.total_implied_usd) + '</b><span>total implied value</span></div>';

  // Top-3 spotlight
  $('spotlight').innerHTML = rows.slice(0, 3).map(function (r) {
    return '<article class="card" data-slug="' + esc(r.slug) + '"><div class="rk">Rank ' + r.rank + (r.watchlist ? ' · watchlist' : ' · early find') + '</div>' +
      '<h3>' + esc(r.name) + '</h3><div class="iv">' + usd(r.implied_value_usd) + '</div>' +
      '<p>' + esc(r.category || 'Uncategorized') + ' · TVL ' + usd(r.tvl_usd) + ' · 7d ' + pct(r.change_7d) + '</p>' +
      '<div class="chips">' + r.signals.map(function (s) { return '<span class="chip">' + esc(s) + '</span>'; }).join('') + '</div></article>';
  }).join('');

  // Filter options
  var cats = {}, chains = {};
  rows.forEach(function (r) {
    if (r.category) cats[r.category] = 1;
    r.chains.forEach(function (c) { chains[c] = 1; });
  });
  function fillSelect(el, obj, label) {
    el.innerHTML = '<option value="">' + label + '</option>' + Object.keys(obj).sort().map(function (k) { return '<option>' + esc(k) + '</option>'; }).join('');
  }
  fillSelect($('cat'), cats, 'All categories');
  fillSelect($('chain'), chains, 'All chains');

  function filtered() {
    var q = state.q.toLowerCase();
    return rows.filter(function (r) {
      if (state.watchOnly && !r.watchlist) return false;
      if (state.cat && r.category !== state.cat) return false;
      if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
      if (r.implied_value_usd < state.minv) return false;
      if (q) {
        var hay = (r.name + ' ' + r.slug + ' ' + (r.category || '') + ' ' + r.chains.join(' ')).toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    }).sort(function (a, b) {
      var k = state.sortK, x = a[k], y = b[k];
      if (x == null) x = -Infinity;
      if (y == null) y = -Infinity;
      if (typeof x === 'string') return state.sortDir * x.localeCompare(y);
      return state.sortDir * (x - y);
    });
  }

  function renderRows() {
    var list = filtered();
    $('count').textContent = list.length + ' of ' + rows.length + ' shown';
    $('empty').hidden = list.length > 0;
    $('rows').innerHTML = list.map(function (r) {
      // Signal column shows the most informative signal (growth or category heat),
      // not the TVL figure the next column already states. Chain lists truncate.
      var sig = r.signals.filter(function (s) { return s.indexOf('7d ') === 0 || s.indexOf('heat') > 0; })[0] || r.signals[0] || '';
      var chainLine = r.chains.slice(0, 3).join(', ') + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) + ' more' : '');
      return '<tr data-slug="' + esc(r.slug) + '"' + (state.sel === r.slug ? ' class="sel"' : '') + '>' +
        '<td class="rkcell">' + r.rank + '</td>' +
        '<td><span class="name">' + esc(r.name) + '</span> ' + (r.watchlist ? '<span class="badge w">watchlist</span>' : '<span class="badge">early</span>') + '<div class="sub">' + esc(chainLine) + '</div></td>' +
        '<td>' + esc(r.category || '—') + '</td>' +
        '<td>' + usd(r.tvl_usd) + '</td>' +
        '<td class="' + pctCls(r.change_7d) + '">' + pct(r.change_7d) + '</td>' +
        '<td>' + (r.age_days == null ? '—' : r.age_days + 'd') + '</td>' +
        '<td class="ivcell">' + usd(r.implied_value_usd) + '</td>' +
        '<td><span class="chip hot">' + esc(sig) + '</span></td></tr>';
    }).join('');
  }

  function bar(label, mult, max) {
    var w = Math.max(2, Math.min(100, (mult / max) * 100));
    return '<div class="bar"><span>' + label + '</span><div class="track"><div class="fill" style="width:' + w.toFixed(0) + '%"></div></div><b>×' + mult.toFixed(2) + '</b></div>';
  }

  function renderDetail(r) {
    if (!r) {
      $('detail').innerHTML = '<h2>Pick a protocol</h2><p class="why">Click any row or spotlight card. The detail shows why the radar ranks it here, the five model factors behind its implied value, and the exact farm plan: capital, weekly actions, hold window, and the exit rule.</p>';
      return;
    }
    var why = r.name + ' records no token in the ' + D.as_of + ' snapshot and holds ' + usd(r.tvl_usd) + ' of TVL' +
      (r.change_7d != null ? ', moving ' + pct(r.change_7d) + ' over 7 days' : '') +
      (r.age_days != null ? ', tracked for ' + r.age_days + ' days' : '') +
      ' across ' + (r.chains.length ? r.chains.join(', ') : 'its chain') +
      '. The model prices a future token off that TVL, then adjusts for growth, maturity, chain breadth and category heat.';
    $('detail').innerHTML =
      '<div class="rk">Rank ' + r.rank + (r.watchlist ? ' · watchlist' : ' · early find') + '</div>' +
      '<h2>' + esc(r.name) + '</h2>' +
      '<div class="iv">' + usd(r.implied_value_usd) + '</div>' +
      '<div class="chips">' + r.signals.map(function (s) { return '<span class="chip">' + esc(s) + '</span>'; }).join('') + '</div>' +
      '<h4>Why it ranks here</h4><p class="why">' + esc(why) + '</p>' +
      '<h4>Model factors</h4>' +
      bar('Growth', r.growth_multiplier, 1.6) +
      bar('Maturity', r.maturity_multiplier, 1.0) +
      bar('Chains', r.chain_multiplier, 1.2) +
      bar('Category heat', r.heat_multiplier, 1.1) +
      '<h4>Farm plan</h4><ol class="farm">' + r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>';
  }

  function select(slug, push) {
    state.sel = slug;
    var r = rows.filter(function (x) { return x.slug === slug; })[0] || null;
    renderDetail(r);
    renderRows();
    if (push) location.hash = 'p=' + encodeURIComponent(slug);
  }

  document.body.addEventListener('click', function (e) {
    var t = e.target.closest('[data-slug]');
    if (t) select(t.getAttribute('data-slug'), true);
  });
  document.querySelectorAll('th[data-k]').forEach(function (th) {
    th.addEventListener('click', function () {
      var k = th.getAttribute('data-k');
      if (state.sortK === k) state.sortDir *= -1; else { state.sortK = k; state.sortDir = k === 'rank' || k === 'name' ? 1 : -1; }
      renderRows();
    });
  });
  $('q').addEventListener('input', function () { state.q = this.value; renderRows(); });
  $('cat').addEventListener('change', function () { state.cat = this.value; renderRows(); });
  $('chain').addEventListener('change', function () { state.chain = this.value; renderRows(); });
  $('watchOnly').addEventListener('change', function () { state.watchOnly = this.checked; renderRows(); });
  $('minv').addEventListener('change', function () { state.minv = Number(this.value); renderRows(); });

  // Model explainer
  var m = D.model;
  $('model').innerHTML = '<h2>How the radar prices a token that does not exist yet</h2>' +
    '<p>Model <code>' + esc(D.model_version) + '</code> reads only the snapshot\'s own figures. Implied value = TVL × ' + m.base_multiple + ' × growth × maturity × chains × category heat. Every protocol that records no token is scored by the same function; the board carries the full ' + D.watchlist_size + '-protocol watchlist plus the strongest early protocols below the ' + usd(D.floor_usd) + ' floor, chosen by implied value rather than raw TVL so a small fast grower can outrank a large stagnant protocol.</p>' +
    '<div class="factors">' +
    '<div class="factor"><b>Base · TVL × ' + m.base_multiple + '</b>A token, if one launches, is priced off the capital already trusting the protocol.</div>' +
    '<div class="factor"><b>Growth · 7d change</b>Clamped ' + m.growth_floor + '%..+' + m.growth_cap + '%, weighted ×' + m.growth_weight + '. Momentum is the earliest public signal.</div>' +
    '<div class="factor"><b>Maturity · age</b>' + m.maturity_floor + ' rising to ' + (m.maturity_floor + m.maturity_range).toFixed(2) + ' over ' + m.maturity_days + ' tracked days. Survivors launch more often than newcomers.</div>' +
    '<div class="factor"><b>Chains · breadth</b>+' + Math.round(m.chain_step * 100) + '% per extra chain, up to ' + m.chain_cap + '. Multi-chain reach widens a future distribution.</div>' +
    '<div class="factor"><b>Category heat</b>Median 7d move of the protocol\'s category peers, weighted ×' + m.heat_weight + '. A rising category lifts its pre-token members.</div>' +
    '</div>';

  // Live-token strip
  $('live').innerHTML = '<h2>Already trading (set aside)</h2><p class="why">These protocols already record a token, so the radar does not rank them. They are the market\'s own reference points, shown by market cap.</p>' +
    '<table><thead><tr><th>Protocol</th><th>Category</th><th>TVL</th><th>Market cap</th><th>7d</th></tr></thead><tbody>' +
    D.live.slice(0, 10).map(function (r) {
      return '<tr><td>' + esc(r.name) + '</td><td>' + esc(r.category || '—') + '</td><td>' + usd(r.tvl_usd) + '</td><td>' + usd(r.mcap_usd || 0) + '</td><td class="' + pctCls(r.change_7d) + '">' + pct(r.change_7d) + '</td></tr>';
    }).join('') + '</tbody></table>';

  $('src').textContent = 'Snapshot: ' + D.source + ' · as of ' + D.as_of + ' · model ' + D.model_version + '.';

  // Hash presets (used by screenshots and shareable links)
  function applyHash() {
    var h = location.hash.replace(/^#/, '');
    var params = {};
    h.split('&').forEach(function (kv) { var p = kv.split('='); if (p[0]) params[p[0]] = decodeURIComponent(p[1] || ''); });
    if (params.q) { state.q = params.q; $('q').value = params.q; }
    if (params.cat) { state.cat = params.cat; $('cat').value = params.cat; }
    if (params.chain) { state.chain = params.chain; $('chain').value = params.chain; }
    if (params.minv) { state.minv = Number(params.minv); $('minv').value = params.minv; }
    if (params.watch) { state.watchOnly = true; $('watchOnly').checked = true; }
    renderRows();
    if (params.p) select(params.p, false); else renderDetail(null);
  }
  window.addEventListener('hashchange', applyHash);
  applyHash();
})();
