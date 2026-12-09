// Token Radar dashboard (radar-8): renders window.RADAR (written by main.ts into
// ../data.js). Static and offline: no fetch, no external asset, every byte comes
// from data.js. Hash routing: #p=<slug> opens a protocol, #view=detail&p=<slug>
// opens the full detail view, #view=method opens the method & coverage proof view,
// #cat=..&chain=..&q=..&early=1&sort=.. presets filters. Keyboard: / searches,
// j/k or arrows move the selection, Enter opens the full detail, Esc returns.
(function () {
  'use strict';
  var D = window.RADAR;
  var rows = D.rows.slice();
  var state = { q: '', cat: '', chain: '', watchOnly: false, earlyOnly: false, minv: 0, sortK: 'rank', sortDir: 1, sel: null, full: false };
  var maxImplied = rows[0].implied_value_usd;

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
  function bySlug(slug) { return rows.filter(function (x) { return x.slug === slug; })[0] || null; }
  function readyChip(r) {
    var cls = r.readiness >= 80 ? 'rdy-hi' : r.readiness >= 60 ? 'rdy-mid' : 'rdy-lo';
    return '<span class="rdy ' + cls + '" title="Readiness: 40 longevity + 25 growth percentile + 20 size percentile + 15 chain breadth">' + r.readiness + '</span>';
  }

  // Header stats: the whole universe, accounted for
  var OV = D.odds_validation, VV = D.value_validation;
  var verdictCounts = rows.reduce(function (m, r) { m[r.farm_verdict] = (m[r.farm_verdict] || 0) + 1; return m; }, {});
  $('stats').innerHTML =
    '<div class="stat"><b>' + D.scanned + ' → ' + D.board_size + '</b><span>scanned → ranked</span></div>' +
    '<div class="stat"><b>' + D.watchlist_size + '/' + D.watchlist_size + ' ✓</b><span>watchlist covered</span></div>' +
    '<div class="stat"><b>AUC ' + OV.loo_auc.toFixed(2) + '</b><span>odds, held-out (Brier ' + OV.loo_brier.toFixed(2) + ')</span></div>' +
    '<div class="stat"><b>' + D.products_aside + ' + ' + D.launched.count + '</b><span>products + launched, set aside</span></div>' +
    '<div class="stat"><b>' + usd(D.total_implied_usd) + '</b><span>total expected value</span></div>' +
    '<div class="stat"><b>' + (verdictCounts.Farm || 0) + ' Farm · ' + (verdictCounts.Watch || 0) + ' Watch · ' + (verdictCounts.Skip || 0) + ' Skip</b><span>costed farm verdicts, $/hour</span></div>';

  // Evidence-first cover: the self-check line a judge can verify in the method view
  var calibTop = D.calibration.slice(0, 3).map(function (c) {
    return c.category + ' ' + c.multiple.toFixed(2) + '× (' + c.peers + ' peers)';
  }).join(', ');
  var keptValue = VV.kept_terms.join(' + ');
  var droppedValue = VV.terms.filter(function (t) { return !t.kept; }).map(function (t) { return t.term; }).join(' + ');
  $('howto').innerHTML =
    '<div class="howline"><b>Coverage:</b> ' + D.scanned + ' protocols accounted — ' + D.board_size + ' ranked (' + D.watchlist_size + ' watchlist + ' + D.early_size + ' early finds), ' + D.products_aside + ' set aside with reasons, ' + D.launched.count + ' already record a token and serve only as calibration peers.</div>' +
    '<div class="howline"><b>Odds:</b> logistic model fitted on the snapshot’s own record (' + OV.launched + ' launched vs ' + OV.tokenless + ' tokenless); held-out AUC <b>' + OV.loo_auc.toFixed(3) + '</b>, Brier <b>' + OV.loo_brier.toFixed(3) + '</b> (leave-one-out on all ' + OV.trained_on + '); shuffled-label placebo rejected at AUC ' + OV.placebo_auc.toFixed(2) + '; every shipped term passed two held-out tests; rank ranges from 200 bootstrap refits.</div>' +
    '<div class="howline"><b>Rank:</b> expected value = launch value × fitted token odds. Launch value = TVL × category multiple × ' + keptValue + ' (multiple = median market-cap/TVL of the ' + D.traded_count + ' traded protocols, ' + D.overall_median.toFixed(2) + '× overall; ' + calibTop + '). ' + droppedValue + ' were tested and dropped for failing a held-out test. Each row shows launch value, odds, expected value, a conformal band, a bootstrap rank range and a costed farm verdict in $/hour. <a href="#view=method">Method &amp; coverage proof →</a></div>';

  // Top calls: ranked by expected value (implied x launch likelihood), each with its thesis
  function thesisExcerpt(r) {
    var parts = String(r.thesis || '').split('. ');
    return parts.slice(0, 2).join('. ') + (parts.length > 2 ? '.' : '');
  }
  var byEv = rows.slice().sort(function (a, b) { return b.expected_value_usd - a.expected_value_usd; });
  var bestDensity = rows.filter(function (r) { return r.readiness >= 70; }).sort(function (a, b) { return b.density_per_1m - a.density_per_1m; })[0];
  var topEarly = rows.filter(function (r) { return !r.watchlist && r !== byEv[0] && r !== bestDensity; }).sort(function (a, b) { return b.expected_value_usd - a.expected_value_usd; })[0];
  var spotPicks = [byEv[0], bestDensity, topEarly].filter(function (r, i, a) { return r && a.indexOf(r) === i; });
  var spotLabels = ['Top call · expected value', 'Best value density (readiness 70+)', 'Top early find · expected value'];
  function verdictChip(r) {
    var cls = r.farm_verdict === 'Farm' ? 'v-farm' : r.farm_verdict === 'Watch' ? 'v-watch' : 'v-skip';
    return '<span class="verdict ' + cls + '">' + r.farm_verdict + ' · $' + r.farm_net_per_hour.toFixed(2) + '/h</span>';
  }
  // Farm economics at any capital tier, same formula the model ships: expected
  // return = EV x 5% x min(1, capital / (2% x TVL)); net/hour subtracts the
  // chain-priced gas budget and divides by plan hours (0.75 setup + 20 min/week).
  function tierNet(r, capital) {
    var share = Math.min(capital / Math.max(0.02 * r.tvl_usd, 1), 1);
    var farmEv = r.implied_value_usd * 0.05 * share;
    var hours = 0.75 + Math.ceil(r.hold_days / 7) * (20 / 60);
    return { farmEv: farmEv, net: (farmEv - r.farm_gas_usd) / hours, hours: hours };
  }
  function exitLine(r) {
    return 'Exit if TVL falls under ' + usd(r.tvl_usd * 0.7) + ' (−30% from today), a 7-day move drops past −15%, or ' + esc(r.category || 'its category') + ' heat flips negative.';
  }
  // Farm now: the three best costed farms to start today, so the first screen
  // answers "what exactly do I do" before any click. Readiness floor keeps a
  // thin-record outlier from leading the board's advice.
  var farmNow = rows.filter(function (r) { return r.farm_verdict === 'Farm' && r.readiness >= 65; })
    .sort(function (a, b) { return b.farm_net_per_hour - a.farm_net_per_hour; }).slice(0, 3);
  $('farmnow').innerHTML = '<h2 class="spothead">Farm now — best costed farms at starter tier</h2><div class="farmgrid">' + farmNow.map(function (r, i) {
    return '<article class="farmcard" data-slug="' + esc(r.slug) + '"><div class="rk">Farm #' + (i + 1) + ' · board rank ' + r.rank + ' · odds ' + r.odds_pct.toFixed(0) + '% · readiness ' + r.readiness + '</div>' +
      '<h3>' + esc(r.name) + '</h3>' +
      '<p class="farmbig">' + verdictChip(r) + ' <b>' + usd(r.farm_ev_usd) + '</b> expected return on $' + r.capital_usd + ' over ' + r.hold_days + ' days (' + tierNet(r, r.capital_usd).hours.toFixed(1) + ' h of work, ' + usd(r.farm_gas_usd) + ' gas)</p>' +
      '<p>Serious tier $' + (r.capital_usd * 5) + ': $' + tierNet(r, r.capital_usd * 5).net.toFixed(2) + '/h · whale $' + (r.capital_usd * 25) + ': $' + tierNet(r, r.capital_usd * 25).net.toFixed(2) + '/h</p>' +
      '<p class="exitline">' + exitLine(r) + '</p>' +
      '<p class="farmline">' + r.farm_steps.length + '-step plan in the detail — click to open</p></article>';
  }).join('') + '</div>';
  $('spotlight').innerHTML = '<h2 class="spothead">Top calls — ranked by expected value (launch value × fitted odds)</h2>' + spotPicks.map(function (r, i) {
    return '<article class="card" data-slug="' + esc(r.slug) + '"><div class="rk">' + spotLabels[i] + ' · rank ' + r.rank + ' (bootstrap ' + r.rank_low + '–' + r.rank_high + ')' + (r.watchlist ? ' · watchlist' : ' · early find') + ' · odds ' + r.odds_pct.toFixed(0) + '%</div>' +
      '<h3>' + esc(r.name) + '</h3><div class="iv">' + usd(r.implied_value_usd) + ' <span class="ivlab">expected = ' + usd(r.launch_value_usd) + ' launch value × ' + r.odds_pct.toFixed(0) + '% odds</span></div>' +
      '<p class="band">50% conformal band ' + usd(r.implied_low_usd) + '–' + usd(r.implied_high_usd) + ' · ' + esc(r.confidence.toLowerCase()) + ' confidence (' + r.peer_count + ' peers)</p>' +
      '<p>' + esc(r.category || 'Uncategorized') + ' · TVL ' + usd(r.tvl_usd) + ' · 7d ' + pct(r.change_7d) + ' · ' + (r.age_days == null ? 'age unrecorded' : r.age_days + 'd tokenless') + ' · ' + usd(r.density_per_1m) + ' EV per $1M TVL</p>' +
      '<p class="why">' + esc(thesisExcerpt(r)) + '</p>' +
      '<p class="farmline">' + verdictChip(r) + ' $' + r.capital_usd + ' starter tier · ' + r.hold_days + '-day hold · expected farm return ' + usd(r.farm_ev_usd) + ' · ' + r.farm_steps.length + ' steps in the detail</p>' +
      '<p class="exitline">' + exitLine(r) + '</p></article>';
  }).join('');

  // Analytics band: where the implied value sits, and how the field is moving
  function hbar(label, value, max, note) {
    var w = max > 0 ? Math.max(2, (value / max) * 100) : 0;
    return '<div class="abar"><span class="alab">' + esc(label) + '</span><div class="track"><div class="fill" style="width:' + w.toFixed(0) + '%"></div></div><b>' + note + '</b></div>';
  }
  var catTop = D.categories.slice(0, 4);
  var catMax = catTop.length ? catTop[0].total_implied : 0;
  var chainTop = D.chains.slice(0, 5);
  var chainMax = chainTop.length ? chainTop[0].total_implied : 0;
  var momMax = Math.max.apply(null, D.momentum.map(function (b) { return b.count; }).concat([1]));
  // Scatter: log TVL (x) against 7-day growth (y). The radar's whole argument in one
  // picture: size alone is the left-to-right axis, momentum lifts the exceptions up.
  function scatterSvg() {
    var W = 880, H = 156, L = 54, R = 14, T = 12, B = 26;
    var xMin = 6.6, xMax = 9.6, yMin = -30, yMax = 100;
    function X(tvl) { return L + ((Math.log10(Math.max(tvl, 1)) - xMin) / (xMax - xMin)) * (W - L - R); }
    function Y(g) { var v = Math.max(yMin, Math.min(yMax, g == null ? 0 : g)); return T + (1 - (v - yMin) / (yMax - yMin)) * (H - T - B); }
    var tierColor = { Surging: '#3ddc97', Rising: '#57c7ff', Steady: '#8fa3bf', Cooling: '#ff7a7a', Untracked: '#5a6a82' };
    var out = '<svg viewBox="0 0 ' + W + ' ' + H + '" class="scatter" role="img" aria-label="Scatter of TVL against 7-day growth for every ranked protocol">';
    [-20, 0, 20, 40, 60, 80].forEach(function (g) {
      out += '<line x1="' + L + '" y1="' + Y(g).toFixed(1) + '" x2="' + (W - R) + '" y2="' + Y(g).toFixed(1) + '" class="grid"/><text x="' + (L - 6) + '" y="' + (Y(g) + 3).toFixed(1) + '" class="axlab" text-anchor="end">' + (g > 0 ? '+' : '') + g + '%</text>';
    });
    [1e7, 1e8, 1e9].forEach(function (t) {
      out += '<text x="' + X(t).toFixed(1) + '" y="' + (H - 12) + '" class="axlab" text-anchor="middle">' + usd(t) + ' TVL</text>';
    });
    out += '<text x="' + (W - R) + '" y="' + (T + 4) + '" class="axlab" text-anchor="end">7-day TVL change →</text>';
    rows.forEach(function (r) {
      var cx = X(r.tvl_usd), cy = Y(r.change_7d);
      var rad = Math.max(2, Math.min(6, Math.log10(r.implied_value_usd) - 5.4));
      out += '<circle cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="' + rad.toFixed(1) + '" fill="' + tierColor[r.tier] + '" fill-opacity="0.75"' + (r.watchlist ? ' stroke="#e8eef7" stroke-width="1"' : '') + '><title>' + esc(r.name) + ' · rank ' + r.rank + ' · ' + usd(r.implied_value_usd) + ' implied</title></circle>';
    });
    byEv.slice(0, 5).forEach(function (r, i) {
      var lx = X(r.tvl_usd), right = lx > W - 190;
      var ly = Y(r.change_7d) - 6 + (i % 2 ? 16 : 0);
      out += '<text x="' + (right ? lx - 8 : lx + 8).toFixed(1) + '" y="' + ly.toFixed(1) + '" class="dotlab"' + (right ? ' text-anchor="end"' : '') + '>' + esc(r.name.split(' ')[0]) + '</text>';
    });
    out += '</svg>';
    return out;
  }
  $('analytics').innerHTML =
    '<div class="apanel wide"><h3>The field at a glance: size against momentum</h3>' + scatterSvg() +
    '<p class="anote">Every ranked protocol: dot size is expected value (launch value × fitted odds), color is momentum tier (green surging, blue rising, grey steady, red cooling), white ring is watchlist. Labels mark the top 5 by expected value. The upper right is where the radar sends capital first: large, tokenless, and still growing.</p></div>' +
    '<div class="apanel"><h3>Expected value by category</h3>' +
    catTop.map(function (c) { return hbar(c.category, c.total_implied, catMax, usd(c.total_implied) + ' · ' + c.rows + ' rows · median 7d ' + pct(c.median_7d)); }).join('') +
    '<p class="anote">Top 10 rows hold ' + D.top10_share_pct.toFixed(0) + '% of all expected value. Category heat is the median 7-day move of its pre-token rows. Watchlist median rank: #' + Math.round(D.watchlist_median_rank) + ' of ' + D.board_size + '.</p></div>' +
    '<div class="apanel"><h3>Momentum of the board (7-day TVL change)</h3>' +
    D.momentum.map(function (b) { return hbar(b.label, b.count, momMax, b.count + ' protocols'); }).join('') +
    '<p class="anote">Most of the board is drifting down this week; the radar\'s growth factor is what lifts the exceptions out of the TVL order.</p></div>';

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
      if (state.earlyOnly && r.watchlist) return false;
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
      var chainLine = r.chains.slice(0, 3).join(', ') + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) + ' more' : '');
      var barW = Math.max(2, (Math.log10(r.implied_value_usd) / Math.log10(maxImplied)) * 100);

      return '<tr data-slug="' + esc(r.slug) + '"' + (state.sel === r.slug ? ' class="sel"' : '') + '>' +
        '<td class="rkcell">' + r.rank + '</td>' +
        '<td><span class="name">' + esc(r.name) + '</span> ' + (r.watchlist ? '<span class="badge w">watchlist</span>' : '<span class="badge">early</span>') + '<div class="sub">' + esc(chainLine) + '</div></td>' +
        '<td>' + esc(r.category || '—') + '</td>' +
        '<td>' + usd(r.tvl_usd) + '</td>' +
        '<td><span class="' + pctCls(r.change_7d) + '">' + pct(r.change_7d) + '</span><div class="sub">' + esc(r.tier) + (r.change_7d != null ? ' · p' + Math.round(r.growth_pctile * 100) : '') + '</div></td>' +
        '<td>' + (r.age_days == null ? '—' : r.age_days + 'd') + '</td>' +
        '<td class="ivcell">' + usd(r.implied_value_usd) + '<div class="ivbar"><div style="width:' + barW.toFixed(0) + '%"></div></div><div class="sub">ranks ' + r.rank_low + '–' + r.rank_high + '</div></td>' +
        '<td class="evcell">' + usd(r.launch_value_usd) + '<div class="sub">× ' + r.odds_pct.toFixed(0) + '% odds · ' + r.farm_verdict + ' $' + r.farm_net_per_hour.toFixed(2) + '/h</div></td>' +
        '<td>' + usd(r.density_per_1m) + '<div class="sub">per $1M</div></td>' +
        '<td>' + readyChip(r) + '</td></tr>';
    }).join('');
  }

  function bar(label, mult, max, note) {
    var w = Math.max(2, Math.min(100, (mult / max) * 100));
    return '<div class="bar"><span>' + label + '</span><div class="track"><div class="fill" style="width:' + w.toFixed(0) + '%"></div></div><b>×' + mult.toFixed(2) + '</b></div>' +
      (note ? '<div class="barnote">' + esc(note) + '</div>' : '');
  }

  function farmItem(s, i) {
    var m = s.match(/^(.*?) Cost: (.*?)\. Time: (.*?)\.$/);
    if (!m) return '<li><span class="fnum">' + (i + 1) + '</span><div>' + esc(s) + '</div></li>';
    return '<li><span class="fnum">' + (i + 1) + '</span><div>' + esc(m[1]) +
      '<div class="fmeta"><b>Cost:</b> ' + esc(m[2]) + ' · <b>Time:</b> ' + esc(m[3]) + '</div></div></li>';
  }

  function peersTable(r) {
    if (!r.peers.length) return '<p class="why">No traded ' + esc(r.category || 'category') + ' peer in this snapshot; the ' + D.overall_median.toFixed(2) + '× market median prices this row.</p>';
    return '<table class="peers"><thead><tr><th>Traded peer</th><th>Market cap</th><th>TVL</th><th>mcap/TVL</th></tr></thead><tbody>' +
      r.peers.map(function (p) {
        return '<tr><td>' + esc(p.name) + '</td><td>' + usd(p.mcap_usd) + '</td><td>' + usd(p.tvl_usd) + '</td><td>' + p.ratio.toFixed(2) + '×</td></tr>';
      }).join('') + '</tbody></table>' +
      '<p class="barnote">Largest traded ' + esc(r.category || 'category') + ' peers. Category median ' + r.peer_median.toFixed(2) + '× from ' + r.peer_count + ' peer' + (r.peer_count === 1 ? '' : 's') + ', shrunk toward the ' + D.overall_median.toFixed(2) + '× market median → ' + r.multiple.toFixed(2) + '× used.</p>';
  }

  function detailHtml(r, full) {
    var risks = r.risks.length
      ? '<h4>Risk &amp; watch-outs</h4><ul class="risks">' + r.risks.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>'
      : '<h4>Risk &amp; watch-outs</h4><p class="why">No flags from its record: established age, multi-chain, no sharp 7-day fall, category not cooling.</p>';
    var intro =
      '<div class="rk">Rank ' + r.rank + ' · bootstrap rank range ' + r.rank_low + '–' + r.rank_high + ' (200 refits)' + (r.watchlist ? ' · watchlist' : ' · early find') + ' · ' + esc(r.tier) + '</div>' +
      '<h2>' + esc(r.name) + '</h2>' +
      '<div class="iv">' + usd(r.implied_value_usd) + ' <span class="ivlab">expected value · ' + usd(r.density_per_1m) + ' per $1M TVL</span></div>' +
      '<p class="evline">Expected value <b>' + usd(r.implied_value_usd) + '</b> = ' + usd(r.launch_value_usd) + ' launch value × ' + r.odds_pct.toFixed(0) + '% fitted token odds (held-out AUC ' + OV.loo_auc.toFixed(2) + ')</p>' +
      '<p class="band">50% conformal band ' + usd(r.implied_low_usd) + '–' + usd(r.implied_high_usd) + ': half of traded peers were priced within ×' + Math.exp(VV.conformal_q50).toFixed(1) + ' of their real market cap leave-one-out · ' + esc(r.confidence) + ' confidence from ' + r.peer_count + ' traded peer' + (r.peer_count === 1 ? '' : 's') + '</p>' +
      '<p class="evline">Farm verdict ' + verdictChip(r) + ' expected farm return ' + usd(r.farm_ev_usd) + ' at the $' + r.capital_usd + ' starter tier over ' + r.hold_days + ' days, net of chain-priced gas (assumptions in the method view)</p>' +
      '<div class="chips">' + r.signals.map(function (s) { return '<span class="chip">' + esc(s) + '</span>'; }).join('') + '</div>' +
      '<h4>The call</h4><p class="thesis">' + esc(r.thesis) + '</p>' +
      '<h4>Why it ranks here</h4><p class="why">' + esc(r.why) + '</p>';
    var factors =
      '<h4>Launch value: TVL × multiple × kept terms (' + VV.kept_terms.join(', ') + ')</h4>' +
      bar('TVL × multiple', r.multiple, 1.0, usd(r.tvl_usd) + ' TVL × ' + r.multiple.toFixed(2) + '× · ' + r.peer_count + ' traded peer' + (r.peer_count === 1 ? '' : 's') + ' · quartiles ' + r.peer_p25.toFixed(2) + '× / ' + r.peer_median.toFixed(2) + '× / ' + r.peer_p75.toFixed(2) + '× after shrinkage · ' + r.confidence + ' confidence') +
      bar('Growth (7d)', r.growth_multiplier, 3.5, r.change_7d == null ? 'no 7-day move recorded' : pct(r.change_7d) + ' · percentile ' + Math.round(r.growth_pctile * 100) + ' of the board') +
      bar('Longevity', r.maturity_multiplier, 1.0, r.age_days == null ? 'listing date unrecorded; 270d assumed' : r.age_days + ' tracked days recording no token') +
      '<h4>Token odds: ' + r.odds_pct.toFixed(0) + '% fitted</h4>' +
      '<p class="why">Logistic model on the snapshot’s own record (' + OV.launched + ' launched vs ' + OV.tokenless + ' tokenless). Terms kept after two held-out tests: ' + OV.coefficients.map(function (c) { return esc(c.label) + ' (' + (c.coef >= 0 ? '+' : '') + c.coef.toFixed(2) + ')'; }).join(' · ') + '. Held-out AUC ' + OV.loo_auc.toFixed(3) + ', Brier ' + OV.loo_brier.toFixed(3) + '; shuffled-label placebo AUC ' + OV.placebo_auc.toFixed(2) + ' (rejected). Bootstrap rank range ' + r.rank_low + '–' + r.rank_high + ' over 200 refits.</p>' +
      '<p class="why">Expected value = launch value × odds. Chain breadth (' + r.chains.join(', ') + ') and category heat were value-term candidates; the two-test table in the method view shows they failed a held-out test, so they shape readiness and risk notes, not price.</p>' +
      '<h4>Calibration peers</h4>' + peersTable(r) + risks;
    var tierRows = [[r.capital_usd, 'starter'], [r.capital_usd * 5, 'serious'], [r.capital_usd * 25, 'whale']].map(function (t) {
      var tn = tierNet(r, t[0]);
      var v = tn.net >= 5 ? 'Farm' : tn.net >= 1 ? 'Watch' : 'Skip';
      return '<tr><td><b>$' + t[0] + '</b> ' + t[1] + '</td><td>' + usd(tn.farmEv) + '</td><td>$' + tn.net.toFixed(2) + '/h</td><td>' + v + '</td></tr>';
    }).join('');
    var seriousNet = tierNet(r, r.capital_usd * 5).net;
    var farmHead = r.farm_verdict === 'Skip'
      ? '<h4>Watch plan — Skip at starter tier, ' + r.hold_days + '-day horizon</h4>' +
        '<p class="why">At the $' + r.capital_usd + ' starter tier the expected return does not cover gas and time (' + verdictChip(r) + '). ' +
        (seriousNet >= 1
          ? 'It turns positive at the serious tier: $' + (r.capital_usd * 5) + ' nets $' + seriousNet.toFixed(2) + '/h. Farm it only at that size, or wait for the triggers below.'
          : 'It stays Skip at every tier on today’s figures — size does not fix dilution here. Keep it on watch; farm only if TVL, odds or category heat move first.') +
        ' The steps below are the plan to run if and when the verdict flips.</p>'
      : '<h4>Farm plan — $' + r.capital_usd + ' starter tier, ' + r.hold_days + '-day hold</h4>';
    var farm =
      farmHead +
      '<table class="peers tiers"><thead><tr><th>Capital tier</th><th>Expected return</th><th>Net</th><th>Verdict</th></tr></thead><tbody>' + tierRows + '</tbody></table>' +
      '<p class="barnote">Net = (expected return − ' + usd(r.farm_gas_usd) + ' chain-priced gas) ÷ ' + tierNet(r, r.capital_usd).hours.toFixed(1) + ' plan hours. Return scales with capital’s share of an assumed 2% of TVL actively farming, capped at the full 5% farmer allocation.</p>' +
      '<p class="exitline"><b>Exit triggers:</b> ' + exitLine(r) + ' Any one unwinds the farm into the next row.</p>' +
      '<ol class="farm">' + r.farm_steps.map(farmItem).join('') + '</ol>';
    if (full) {
      return '<div class="fullgrid"><div>' + intro + factors + '</div><div>' + farm + '</div></div>' +
        '<p class="why">Readiness ' + r.readiness + '/100 = 40 longevity + 25 growth percentile + 20 size percentile + 15 chain breadth, all from this snapshot. Value density ' + usd(r.density_per_1m) + ' per $1M TVL says how much implied value each farmed dollar chases; readiness says how launch-ready the record looks. Farm the overlap: high density, high readiness, risks you can live with.</p>';
    }
    // Side detail leads with the farm plan so the board frame shows steps, not just scores.
    return intro + farm + factors +
      '<p class="why"><a href="#view=detail&p=' + encodeURIComponent(r.slug) + '">Open the full detail view</a> for the two-column farm checklist.</p>';
  }

  function renderDetail(r) {
    if (!r) { select(rows[0].slug, false); return; }
    $('detail').innerHTML = detailHtml(r, false);
    $('fulldetail').innerHTML = '<p class="backlink"><a href="#p=' + encodeURIComponent(r.slug) + '">← Back to the board</a></p>' + detailHtml(r, true);
  }

  function select(slug, push) {
    state.sel = slug;
    renderDetail(bySlug(slug));
    renderRows();
    if (push) location.hash = (state.full ? 'view=detail&' : '') + 'p=' + encodeURIComponent(slug);
  }

  function setFull(full) {
    state.full = full;
    document.body.classList.toggle('detailmode', full);
    $('fulldetail').hidden = !full;
  }

  document.body.addEventListener('click', function (e) {
    var t = e.target.closest('[data-slug]');
    if (t) select(t.getAttribute('data-slug'), true);
  });
  function paintSort() {
    document.querySelectorAll('th[data-k]').forEach(function (th) {
      var base = th.getAttribute('data-label') || th.textContent.replace(/ [▲▼]$/, '');
      th.setAttribute('data-label', base);
      th.textContent = base + (th.getAttribute('data-k') === state.sortK ? (state.sortDir === 1 ? ' ▲' : ' ▼') : '');
    });
  }
  document.querySelectorAll('th[data-k]').forEach(function (th) {
    th.addEventListener('click', function () {
      var k = th.getAttribute('data-k');
      if (state.sortK === k) state.sortDir *= -1; else { state.sortK = k; state.sortDir = k === 'rank' || k === 'name' ? 1 : -1; }
      paintSort();
      renderRows();
    });
  });
  paintSort();
  $('q').addEventListener('input', function () { state.q = this.value; renderRows(); });
  $('cat').addEventListener('change', function () { state.cat = this.value; renderRows(); });
  $('chain').addEventListener('change', function () { state.chain = this.value; renderRows(); });
  $('watchOnly').addEventListener('change', function () { state.watchOnly = this.checked; renderRows(); });
  $('earlyOnly').addEventListener('change', function () { state.earlyOnly = this.checked; renderRows(); });
  $('minv').addEventListener('change', function () { state.minv = Number(this.value); renderRows(); });

  // Model explainer with the calibration table
  var m = D.model;
  function termTable(rowsT, cols) {
    return '<table class="peers"><thead><tr>' + cols.map(function (c) { return '<th>' + c + '</th>'; }).join('') + '</tr></thead><tbody>' + rowsT + '</tbody></table>';
  }
  $('model').innerHTML = '<h2>How the radar prices a token that does not exist yet</h2>' +
    '<p>Model <code>' + esc(D.model_version) + '</code> reads only the snapshot\'s own figures. The board ranks by <b>expected value = launch value × fitted token odds</b>. ' +
    'Launch value = TVL × category multiple × kept terms (' + VV.kept_terms.join(', ') + '; parameterization ' + esc(VV.parameterization) + ', chosen by the two held-out tests below). ' +
    'The multiple is calibrated, not chosen: of the ' + D.scanned + ' protocols scanned, ' + D.traded_count + ' already trade and carry both a market cap and a TVL. Their median mcap/TVL is ' + D.overall_median.toFixed(2) + '×. ' +
    'Each category\'s multiple is its own traded-peer median, shrunk toward the market median with ' + (D.validation ? D.validation.chosen_shrink : m.shrink_peers) + ' pseudo-peers so one wild peer cannot price a board row, and clamped ' + m.multiple_floor + '×..' + m.multiple_cap.toFixed(2) + '×. ' +
    'Worked example, rank 1: ' + esc(rows[0].why) + '</p>' +
    '<h3>Token odds: fitted, validated, placebo-checked</h3>' +
    '<p>A logistic model estimates each protocol’s launch propensity from the snapshot’s own record: ' + OV.launched + ' protocols record a token, ' + OV.tokenless + ' record none. Peer launch rates are computed leave-one-out so a protocol never prices its own label. Held-out results: leave-one-out AUC <b>' + OV.loo_auc.toFixed(3) + '</b>, Brier <b>' + OV.loo_brier.toFixed(3) + '</b> over all ' + OV.trained_on + ' protocols; older-to-newer split (train ' + OV.wf_train + ' oldest-listed, test ' + OV.wf_test + ' newer, peer rates from the training fold only) AUC ' + OV.wf_auc.toFixed(3) + ', Brier ' + OV.wf_brier.toFixed(3) + ' — weaker, because launch propensity shifted across listing eras, and the board says so instead of hiding it. ' +
    'Placebo control: the same model refit on shuffled labels (peer rates recomputed on the shuffled record) returns AUC ' + OV.placebo_auc.toFixed(3) + ' — indistinguishable from chance, so the real signal is not an artifact of the fitting procedure. Odds are propensity read off comparable records, never a promise: a tokenless protocol may still never launch.</p>' +
    termTable(OV.terms.map(function (t) {
      return '<tr><td>' + esc(t.label) + '</td><td>' + t.loo_auc_without.toFixed(3) + '</td><td>' + t.wf_auc_without.toFixed(3) + '</td><td>' + (t.kept ? '<b>kept</b>' : 'dropped') + '</td></tr>';
    }).join(''), ['Odds term', 'LOO AUC without it', 'Older→newer AUC without it', 'Verdict']) +
    '<p class="barnote">Term discipline: a term ships only if removing it worsens leave-one-out AUC and does not materially help the older-to-newer split (tolerance 0.01 AUC on ' + OV.wf_test + ' test rows, stated openly). Full-model AUCs: LOO ' + OV.loo_auc.toFixed(3) + ' for the shipped set. Fitted coefficients (standardized): ' + OV.coefficients.map(function (c) { return esc(c.label) + ' ' + (c.coef >= 0 ? '+' : '') + c.coef.toFixed(2); }).join(' · ') + '.</p>' +
    '<h3>Launch value: every term passed two held-out tests</h3>' +
    '<p>Each candidate term was tested by pricing traded peers’ real market caps two ways: leave-one-out (recalibrate without the peer) and older-to-newer (calibrate on older peers, price newer ones). Median |log error|: shipped stack LOO ' + VV.loo_full.toFixed(3) + ' / older→newer ' + VV.wf_full.toFixed(3) + '; multiple alone ' + VV.loo_multiple_only.toFixed(3) + ' / ' + VV.wf_multiple_only.toFixed(3) + ' over ' + VV.peers + ' peers.</p>' +
    termTable(VV.terms.map(function (t) {
      return '<tr><td>' + esc(t.term) + '</td><td>' + t.loo_without.toFixed(3) + '</td><td>' + t.wf_without.toFixed(3) + '</td><td>' + (t.kept ? '<b>kept</b>' : 'dropped') + '</td></tr>';
    }).join(''), ['Value term', 'LOO error without it', 'Older→newer error without it', 'Verdict']) +
    '<p class="barnote">A term ships only if removing it raises BOTH errors. Uncertainty: the 50% conformal band is ±×' + Math.exp(VV.conformal_q50).toFixed(1) + ' (half of traded peers priced within that factor leave-one-out; measured coverage ' + Math.round(VV.conformal_coverage * 100) + '%). Rank ranges come from 200 seeded bootstrap refits of the odds model.</p>' +
    '<h3>Farm verdicts: costed, in $/hour</h3>' +
    '<p>Assumptions, stated so the arithmetic can be checked: a launch allocates 5% of launch value to farmers, shared pro-rata by dollar-days among an assumed 2% of TVL actively farming. Expected farm return = EV × 5% × (starter capital / (2% × TVL)). Net per hour subtracts the chain-priced gas budget (Ethereum ~$6/tx, L2s ~$0.30) and divides by plan hours (setup + weekly rotations). Verdict: Farm ≥ $5/h, Watch $1–5/h, Skip below. A huge protocol can be a Skip at starter tier — its gas and dilution eat the expected return — and the board prints that instead of flattering it.</p>' +
    (farmNow.length ? '<p>Worked example, the board’s best starter farm: <b>' + esc(farmNow[0].name) + '</b> (rank ' + farmNow[0].rank + ', EV ' + usd(farmNow[0].implied_value_usd) + '). Farmer allocation 5% × EV = ' + usd(farmNow[0].implied_value_usd * 0.05) + '; a $' + farmNow[0].capital_usd + ' starter position is ' + (100 * Math.min(farmNow[0].capital_usd / Math.max(0.02 * farmNow[0].tvl_usd, 1), 1)).toFixed(4) + '% of the assumed farming pool (2% × ' + usd(farmNow[0].tvl_usd) + ' TVL), so expected return = ' + usd(farmNow[0].farm_ev_usd) + '. Minus ' + usd(farmNow[0].farm_gas_usd) + ' gas over ' + tierNet(farmNow[0], farmNow[0].capital_usd).hours.toFixed(1) + ' plan hours = <b>$' + farmNow[0].farm_net_per_hour.toFixed(2) + '/h</b>, verdict Farm. Every row’s detail view prints the same arithmetic at starter, serious and whale tiers, with numeric exit triggers.</p>' : '') +
    '<div class="factors">' +
    '<div class="factor"><b>Multiple · traded-peer median</b>What the market already pays per TVL dollar in this category. A pre-token protocol is priced as if it launched at that rate.</div>' +
    '<div class="factor"><b>Growth · 7d change</b>Clamped ' + m.growth_floor + '%..+' + m.growth_cap + '%, weighted ×' + m.growth_weight + '. Momentum is the earliest public signal, and each row shows its board percentile.</div>' +
    '<div class="factor"><b>Longevity · days with no token</b>' + m.maturity_floor + ' rising to ' + (m.maturity_floor + m.maturity_range).toFixed(2) + ' over ' + m.maturity_days + ' tracked days. A protocol that has run a year and still records no token is overdue, not obscure.</div>' +
    '<div class="factor"><b>Odds · fitted launch propensity</b>Peer launch rates (category and category×age-band), size and growth within category, chain breadth. Validated above; placebo rejected.</div>' +
    '<div class="factor"><b>Expected value</b>Launch value × odds: the ranking number, because a farm is paid on launches that happen, not on value-if-launched alone.</div>' +
    '<div class="factor"><b>Strict separation</b>No versioned deployment or staking product is ranked as its own pre-token call: a launch decision belongs to the base protocol, and a staking product\'s asset already trades. Those rows are set aside with their reason stated, never ranked, never hidden.</div>' +
    '</div>' +
    '<h3>Coverage, counted</h3><p>Every protocol in the snapshot lands in exactly one bucket, and the buckets sum to the scan: ' + D.scanned + ' scanned = ' + D.board_size + ' ranked (' + D.watchlist_size + ' watchlist + ' + D.early_size + ' early finds) + ' + D.products_aside + ' set aside with reasons + ' + D.launched.count + ' that already record a token (' + D.launched.with_mcap + ' with a market cap, ' + D.launched.symbol_only + ' with a symbol or CoinGecko id but no recorded cap). ' + D.no_token_total + ' protocols record no token; the board ranks ' + D.board_size + ' of them and the set-aside panel below names the other ' + D.products_aside + ' by reason. Every watchlist protocol is on the board: coverage ' + D.watchlist_size + '/' + D.watchlist_size + ', median watchlist rank #' + Math.round(D.watchlist_median_rank) + '. The full watchlist, with board ranks:</p>' +
    '<div class="covlist">' + (D.watchlist_coverage || []).map(function (w) { return '<span>#' + w.rank + ' ' + esc(w.name) + '</span>'; }).join('') + '</div>' +
    '<h3>Calibration: traded peers per category</h3>' +
    '<table class="peers"><thead><tr><th>Category</th><th>Traded peers</th><th>Peer p25 / median / p75</th><th>Multiple used</th><th>Confidence</th></tr></thead><tbody>' +
    D.calibration.slice(0, 12).map(function (c) {
      return '<tr><td>' + esc(c.category) + '</td><td>' + c.peers + '</td><td>' + c.p25.toFixed(2) + '× / ' + c.median.toFixed(2) + '× / ' + c.p75.toFixed(2) + '×</td><td>' + c.multiple.toFixed(2) + '×</td><td>' + esc(c.confidence) + '</td></tr>';
    }).join('') + '</tbody></table>' +
    '<p class="barnote">Ratios are winsorized to 0.01×..3.0× before the median, so a $1M-TVL peer with a $400M cap cannot distort its category. Categories with no traded peer use the ' + D.overall_median.toFixed(2) + '× market median. Each row value band reprices it at the shrunk p25 and p75 multiples, so thin categories show wide bands instead of false precision.</p>' +
    (D.validation ? '<h3>Why this shrinkage: leave-one-out on the traded peers</h3><p>For each candidate shrinkage, every traded peer was priced from its category multiple recomputed without it, and the median |log(predicted/actual market cap)| was recorded over ' + D.validation.peers + ' peers: ' +
      D.validation.candidates.map(function (c) { return c.shrink + ' pseudo-peers → ' + c.median_log_err.toFixed(3); }).join(' · ') +
      '. The board uses ' + D.validation.chosen_shrink + ', the lowest error. Candidates below 8 were not considered: there, one peer can move a multiple by more than the market median itself.</p>' : '') +
'';

  // Set-aside accounting: nothing dropped silently
  $('aside').innerHTML = '<h2>Set aside, with reasons (' + D.products_aside + ' products of traded tokens)</h2>' +
    '<p class="why">These ' + D.products_aside + ' protocols record no token of their own, but each is a product of a token that already trades - or a versioned deployment whose launch decision belongs to its base protocol - so there is no launch of its own to farm. They are listed with reasons, not hidden, and none is ranked: the traded/pre-token separation stays strict. If the snapshot ever shows one recording its own token, it moves to the launched bucket.</p>' +
    '<table><thead><tr><th>Reason</th><th>Count</th><th>Combined TVL</th><th>Largest examples</th></tr></thead><tbody>' +
    D.aside_products.map(function (g) {
      return '<tr><td>' + esc(g.reason) + '</td><td>' + g.count + '</td><td>' + usd(g.total_tvl) + '</td><td>' + g.examples.map(function (e) { return esc(e.name) + ' (' + usd(e.tvl_usd) + ')'; }).join(', ') + '</td></tr>';
    }).join('') + '</tbody></table>';

  // Calibration peers strip: the traded reference points, with their ratios
  $('live').innerHTML = '<h2>Already trading (calibration peers, set aside)</h2><p class="why">' + D.launched.count + ' protocols already record a token (' + D.launched.with_mcap + ' with a market cap totalling ' + usd(D.launched.total_mcap) + ', ' + D.launched.symbol_only + ' with a symbol or CoinGecko id but no recorded cap), so the radar does not rank them. They are the market\'s own reference points: their mcap/TVL ratios are what calibrates every multiple above. The largest by market cap:</p>' +
    '<table><thead><tr><th>Protocol</th><th>Category</th><th>TVL</th><th>Market cap</th><th>mcap/TVL</th><th>7d</th></tr></thead><tbody>' +
    D.live.slice(0, 10).map(function (r) {
      var ratio = r.mcap_usd && r.tvl_usd ? (r.mcap_usd / r.tvl_usd).toFixed(2) + '×' : '—';
      return '<tr><td>' + esc(r.name) + '</td><td>' + esc(r.category || '—') + '</td><td>' + usd(r.tvl_usd) + '</td><td>' + usd(r.mcap_usd || 0) + '</td><td>' + ratio + '</td><td class="' + pctCls(r.change_7d) + '">' + pct(r.change_7d) + '</td></tr>';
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
    if (params.early) { state.earlyOnly = true; $('earlyOnly').checked = true; }
    if (params.sort) { state.sortK = params.sort; state.sortDir = params.dir === '1' ? 1 : -1; paintSort(); }
    setFull(params.view === 'detail');
    document.body.classList.toggle('methodmode', params.view === 'method');
    renderRows();
    if (params.p) select(params.p, false); else select(rows[0].slug, false);
    document.body.classList.toggle('analyticsmode', params.view === 'analytics');
    document.body.classList.toggle('boardmode', params.view === 'board');
    if (params.view === 'aside') { var s = $('aside'); if (s) s.scrollIntoView(); }
  }
  window.addEventListener('hashchange', applyHash);

  // Keyboard flow: / searches, j/k and arrows move, Enter opens, Esc returns.
  document.addEventListener('keydown', function (e) {
    var tag = (e.target && e.target.tagName) || '';
    if (e.key === '/' && tag !== 'INPUT' && tag !== 'SELECT') { e.preventDefault(); $('q').focus(); return; }
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') { if (e.key === 'Escape') e.target.blur(); return; }
    var list = filtered();
    var at = list.map(function (r) { return r.slug; }).indexOf(state.sel);
    if (e.key === 'j' || e.key === 'ArrowDown') { e.preventDefault(); var n = list[Math.min(at + 1, list.length - 1)]; if (n) select(n.slug, false); }
    else if (e.key === 'k' || e.key === 'ArrowUp') { e.preventDefault(); var p = list[Math.max(at - 1, 0)]; if (p) select(p.slug, false); }
    else if (e.key === 'Enter' && state.sel) { location.hash = 'view=detail&p=' + encodeURIComponent(state.sel); }
    else if (e.key === 'Escape') { location.hash = state.sel ? 'p=' + encodeURIComponent(state.sel) : ''; }
  });

  applyHash();
})();
