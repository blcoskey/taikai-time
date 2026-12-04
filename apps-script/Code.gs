/* Shiai: draw generator, admin scoring and live board for a kendo shiai run from Google Sheets.
   Paste this into Extensions > Apps Script as Code.gs. Add an HTML file named Admin. */

/* ===================== SHIAI CORE (shared by Code.gs and the web page) =====================
   Pure functions only: no sheet or page access here, so the sheet and the web app always agree.
   Kendo scoring: M (men), K (kote), D (do), T (tsuki) and H (point from opponent's hansoku) are ippon.
   ∆ marks one hansoku against that fighter (shown, but scores nothing).
============================================================================================== */

var SHIAI_IPPON = ['M', 'K', 'D', 'T', 'H'];
var SHIAI_DECISIONS = ['Red wins by forfeit', 'White wins by forfeit', 'Both forfeit', 'Red wins by hantei', 'White wins by hantei'];
var SHIAI_DEFAULTS = { title: 'Shiai', type: 'individual', teamSize: 3, courts: 1, poolSize: 3, qualify: 2, winPts: 3, drawPts: 2, ipponPts: 1, showSpirit: false, spiritVotes: 2, spiritAwards: 1, hantei: false, enchoMin: 0, forfeitIppon: 2 };

function shiaiKey(s) { return String(s == null ? '' : s).trim().replace(/\s+/g, ' ').toLowerCase(); }
function shiaiClean(s) { return String(s == null ? '' : s).trim().replace(/\s+/g, ' '); }

function shiaiMark(v) {
  var s = String(v == null ? '' : v).trim().toUpperCase();
  if (!s) return '';
  if (s === '∆' || s === 'Δ' || s === '▲' || s === '△' || s === '^' || s === 'X') return '∆';
  return s.charAt(0);
}

// Pool round robin order. Red is listed first. Small pools use the usual fixed orders.
// Pool fight order, built to save tasuki (ribbon) changes: as often as possible the next fight
// keeps one fighter from the fight before, in the same colour, so only one fighter changes over.
// Nobody fights more than SHIAI_MAX_IN_A_ROW (2) fights in a row. Colours then follow each fighter's last colour where they are free.
// Returns [[red, white], ...] using 1-based positions in the pool.
var SHIAI_MAX_IN_A_ROW = 2;
function shiaiRoundRobin(n) {
  if (n < 2) return [];
  var pairs = [];
  for (var i = 1; i <= n; i++) for (var j = i + 1; j <= n; j++) pairs.push([i, j]);
  var m = pairs.length, used = [], seq = [], best = null, bestShare = -1, bestLong = 1e9, budget = 40000;
  var has = function (p, x) { return p[0] === x || p[1] === x; };
  var runOf = function (x) { var k = 0; for (var i = seq.length - 1; i >= 0 && has(pairs[seq[i]], x); i--) k++; return k; };
  function dfs(share, long) {
    if (seq.length === m) {
      if (share > bestShare || (share === bestShare && long < bestLong)) { best = seq.slice(); bestShare = share; bestLong = long; }
      return;
    }
    var left = seq.length ? m - seq.length : m - 1;
    if (share + left < bestShare || (share + left === bestShare && long >= bestLong)) return;
    if (bestShare === m - 1 && bestLong === 0) return;
    if (--budget < 0) return;
    var last = seq.length ? pairs[seq[seq.length - 1]] : null;
    var order = [];
    for (var c = 0; c < m; c++) if (!used[c]) order.push(c);
    // Try fights that keep a fighter on first.
    order.sort(function (x, y) { return (last && (has(pairs[y], last[0]) || has(pairs[y], last[1])) ? 1 : 0) - (last && (has(pairs[x], last[0]) || has(pairs[x], last[1])) ? 1 : 0) || x - y; });
    for (var k = 0; k < order.length; k++) {
      var c2 = order[k], p = pairs[c2];
      var r0 = runOf(p[0]) + 1, r1 = runOf(p[1]) + 1;
      if (r0 > SHIAI_MAX_IN_A_ROW || r1 > SHIAI_MAX_IN_A_ROW) continue;
      var shares = last && (has(p, last[0]) || has(p, last[1])) ? 1 : 0;
      used[c2] = true; seq.push(c2);
      dfs(share + shares, long + (r0 === 3 ? 1 : 0) + (r1 === 3 ? 1 : 0));
      seq.pop(); used[c2] = false;
    }
  }
  dfs(0, 0);
  if (!best) best = pairs.map(function (_, i) { return i; });
  // Colours: a fighter who stays on keeps their colour; otherwise follow each fighter's last colour.
  var colour = {}, out = [];
  best.forEach(function (c, i) {
    var a = pairs[c][0], b = pairs[c][1], prev = i ? out[i - 1] : null, flip;
    if (prev && (a === prev[0] || b === prev[1])) flip = false;
    else if (prev && (a === prev[1] || b === prev[0])) flip = true;
    else {
      var cost = function (red, white) { return (colour[red] === 'w' ? 1 : 0) + (colour[white] === 'r' ? 1 : 0); };
      flip = cost(b, a) < cost(a, b);
    }
    var f = flip ? [b, a] : [a, b];
    colour[f[0]] = 'r'; colour[f[1]] = 'w';
    out.push(f);
  });
  return out;
}

function shiaiPoolLetters(n) {
  var out = [];
  for (var i = 0; i < n; i++) out.push(i < 26 ? String.fromCharCode(65 + i) : 'P' + (i + 1));
  return out;
}

// Put fighters without a pool into pools, keeping club mates apart where possible.
// Returns a new list; fighters that already have a pool keep it.
function shiaiAssignPools(fighters, poolSize) {
  var list = fighters.map(function (f) { return { name: f.name, dojo: f.dojo, grade: f.grade, pool: shiaiClean(f.pool).toUpperCase() }; });
  var open = list.filter(function (f) { return !f.pool; });
  if (!open.length) return list;
  var size = Math.max(2, Number(poolSize) || 3);
  var existing = {};
  list.forEach(function (f) { if (f.pool) existing[f.pool] = (existing[f.pool] || 0) + 1; });
  // Pools of about the pool size, but never a pool of one: 3 teams with a pool size of 2 make one pool of 3.
  var nPools = Math.max(1, Math.min(Math.ceil(open.length / size), Math.floor(open.length / 2)));
  var letters = shiaiPoolLetters(nPools + Object.keys(existing).length).filter(function (l) { return !existing[l]; }).slice(0, nPools);
  // Biggest clubs first, then deal round the pools in a snake so each club spreads out.
  var byDojo = {};
  open.forEach(function (f) { var k = shiaiKey(f.dojo) || '~' + f.name; (byDojo[k] = byDojo[k] || []).push(f); });
  var groups = Object.keys(byDojo).map(function (k) { return byDojo[k]; }).sort(function (a, b) { return b.length - a.length; });
  var order = [].concat.apply([], groups);
  var counts = letters.map(function () { return 0; });
  var cap = letters.map(function (_, i) { return Math.floor(open.length / nPools) + (i < open.length % nPools ? 1 : 0); });
  var clubIn = letters.map(function () { return {}; });
  order.forEach(function (f) {
    var k = shiaiKey(f.dojo);
    var best = -1;
    for (var i = 0; i < letters.length; i++) {
      if (counts[i] >= cap[i]) continue;
      if (best < 0) { best = i; continue; }
      var ci = k ? (clubIn[i][k] || 0) : 0, cb = k ? (clubIn[best][k] || 0) : 0;
      if (ci < cb || (ci === cb && counts[i] < counts[best])) best = i;
    }
    f.pool = letters[best]; counts[best]++;
    if (k) clubIn[best][k] = (clubIn[best][k] || 0) + 1;
  });
  return list;
}

// Standard seeded bracket order, e.g. 8 -> [1,8,4,5,2,7,3,6].
function shiaiSeedOrder(size) {
  var order = [1];
  while (order.length < size) {
    var n = order.length * 2, next = [];
    order.forEach(function (s) { next.push(s, n + 1 - s); });
    order = next;
  }
  return order;
}

function shiaiRoundName(entrants) {
  if (entrants === 2) return { stage: 'Final', code: 'FINAL' };
  if (entrants === 4) return { stage: 'Semi-final', code: 'SF' };
  if (entrants === 8) return { stage: 'Quarter-final', code: 'QF' };
  return { stage: 'Last ' + entrants, code: 'R' + entrants + '-' };
}

// Knockout from pool places. Pool winners are seeded and get any byes; fighters from the same pool
// are kept as far apart in the bracket as possible.
function shiaiBuildKnockout(poolSizes, qualify) {
  var pools = Object.keys(poolSizes).sort();
  var winners = [], others = [];
  pools.forEach(function (p) {
    for (var place = 1; place <= Math.min(qualify, poolSizes[p]); place++) {
      (place === 1 ? winners : others).push({ src: p + place, pool: p, place: place });
    }
  });
  others.sort(function (a, b) { return a.place - b.place || (a.pool < b.pool ? -1 : 1); });
  var q = winners.length + others.length;
  if (q < 2) return [];
  var size = 1; while (size < q) size *= 2;
  var seeds = shiaiSeedOrder(size);
  var slots = new Array(size).fill(null);
  var n = pools.length;
  // The SAKF layout: with 2 through from each of 2, 4, 8... pools, each pool winner meets the next
  // pool's runner-up (A1-B2, C1-D2 | B1-C2, D1-A2). A, C... winners take the top half, B, D... the bottom,
  // so fighters from the same pool can only meet in the final.
  var even = n >= 2 && (n & (n - 1)) === 0 && others.length === n && others.every(function (o) { return o.place === 2; });
  if (even) {
    var pairs = [[], []];
    pools.forEach(function (p, i) { pairs[i % 2].push(p + '1', pools[(i + 1) % n] + '2'); });
    slots = pairs[0].concat(pairs[1]).map(function (src) { return { src: src }; });
  } else winners.forEach(function (w, i) { slots[seeds.indexOf(i + 1)] = w; });
  var free = [];
  if (!even) seeds.forEach(function (s, i) { if (s > winners.length && s <= q) free.push(i); });
  var meet = function (a, b) { var x = a ^ b, r = 0; while (x) { r++; x >>= 1; } return r; };
  if (!even) others.forEach(function (o) {
    var mates = [];
    slots.forEach(function (s, i) { if (s && s.pool === o.pool) mates.push(i); });
    var best = null, bestScore = -1, bestSeed = Infinity;
    free.forEach(function (i) {
      var score = mates.length ? Math.min.apply(null, mates.map(function (m) { return meet(i, m); })) : 99;
      if (score > bestScore || (score === bestScore && seeds[i] < bestSeed)) { best = i; bestScore = score; bestSeed = seeds[i]; }
    });
    slots[best] = o; free.splice(free.indexOf(best), 1);
  });
  // Build rounds. Each entry is a source: 'A1' (pool place) or 'W:QF1' (winner of a fight).
  var fights = [];
  var current = slots.map(function (s) { return s ? s.src : null; });
  var entrants = size;
  while (current.length > 1) {
    var rn = shiaiRoundName(entrants), next = [], n = 0;
    for (var i = 0; i < current.length; i += 2) {
      var a = current[i], b = current[i + 1];
      if (a && b) {
        n++;
        var code = rn.code === 'FINAL' ? 'FINAL' : rn.code + n;
        fights.push({ code: code, stage: rn.stage, redFrom: a, whiteFrom: b, half: i < current.length / 2 ? 0 : 1 });
        next.push('W:' + code);
      } else next.push(a || b);
    }
    current = next; entrants /= 2;
  }
  return fights;
}

// A knockout bracket from a list of sources or names, best seed first (byes go to the top seeds).
// prefix '' gives SF1, SF2, 3RD, FINAL; prefix 'SH' gives SH-SF1 ... SH-FINAL. A 3rd place fight is
// added between the semi-final losers. label goes in front of the stage names ('Shadow pool').
function shiaiBracket(entrants, prefix, label) {
  var n = entrants.length;
  if (n < 2) return [];
  var size = 1; while (size < n) size *= 2;
  var seeds = shiaiSeedOrder(size);
  var current = seeds.map(function (s) { return s <= n ? entrants[s - 1] : null; });
  var pre = prefix ? prefix + '-' : '', lab = label ? label + ' ' : '';
  var stageName = function (s) { return label ? lab + s.charAt(0).toLowerCase() + s.slice(1) : s; };
  var fights = [], entrantsLeft = size, sfs = [];
  while (current.length > 1) {
    var rn = shiaiRoundName(entrantsLeft), next = [], k = 0;
    for (var i = 0; i < current.length; i += 2) {
      var a = current[i], b = current[i + 1];
      if (a && b) {
        k++;
        var code = pre + (rn.code === 'FINAL' ? 'FINAL' : rn.code + k);
        fights.push({ code: code, stage: stageName(rn.stage), redFrom: a, whiteFrom: b });
        if (rn.code === 'SF') sfs.push(code);
        next.push('W:' + code);
      } else next.push(a || b);
    }
    current = next; entrantsLeft /= 2;
  }
  if (sfs.length === 2) fights.splice(fights.length - 1, 0, { code: pre + '3RD', stage: stageName('3rd place'), redFrom: 'L:' + sfs[0], whiteFrom: 'L:' + sfs[1] });
  return fights;
}

// Men's national team trials, made with the draw from pool places, so every fight is there from the start:
//   3rd places pool: the pool 3rds fight each other; its winner (TP1) goes to the shadow pool.
//   Shadow pool: the pool 2nds and that winner fight a knockout (semis, 3rd place, final).
//   Then the pool winners and the shadow pool winner: semi-finals, 3rd place, final.
// Names fill in as pools and fights finish. Other numbers give byes.
// With Qualify per pool 3 or more there is no shadow pool: the top places go straight into a knockout,
// crossed between pools (2 pools of 4: A1 v B4, B2 v A3, B1 v A4, A2 v B3), then semis, 3rd place, final.
function shiaiTrialsStages(sizes, qualify) {
  var letters = Object.keys(sizes).sort();
  if (qualify >= 3) {
    var seeds = [];
    for (var place = 1; place <= qualify; place++) letters.forEach(function (p) { if (sizes[p] >= place) seeds.push(p + place); });
    var ko = seeds.length >= 2 ? shiaiBracket(seeds, '', '') : [];
    // Shadow pool: the quarter-final losers fight one round robin, after the quarter-finals and
    // before the semi-finals. It ranks them 5th to 8th.
    var qfs = ko.filter(function (f) { return /^QF\d+$/.test(f.code); }).map(function (f) { return 'L:' + f.code; });
    if (qfs.length >= 2) {
      var sp = shiaiRoundRobin(qfs.length).map(function (pair, i) {
        return { code: SHIAI_SHADOW_POOL + '-' + (i + 1), stage: 'Shadow pool', pool: SHIAI_SHADOW_POOL, redFrom: qfs[pair[0] - 1], whiteFrom: qfs[pair[1] - 1] };
      });
      var at = 0; ko.forEach(function (f, i) { if (/^QF\d+$/.test(f.code)) at = i + 1; });
      ko = ko.slice(0, at).concat(sp, ko.slice(at));
    }
    return ko;
  }
  var at = function (place) { return letters.filter(function (p) { return sizes[p] >= place; }).map(function (p) { return p + place; }); };
  var firsts = at(1), seconds = at(2), thirds = at(3), out = [], tp = '';
  if (thirds.length >= 2) {
    shiaiRoundRobin(thirds.length).forEach(function (pair, i) {
      out.push({ code: SHIAI_THIRDS_POOL + '-' + (i + 1), stage: '3rd places pool', pool: SHIAI_THIRDS_POOL, redFrom: thirds[pair[0] - 1], whiteFrom: thirds[pair[1] - 1] });
    });
    tp = SHIAI_THIRDS_POOL + '1';
  } else if (thirds.length === 1) tp = thirds[0];
  var shadow = seconds.concat(tp ? [tp] : []), wild = '';
  if (shadow.length >= 2) { out = out.concat(shiaiBracket(shadow, 'SH', 'Shadow pool')); wild = 'W:SH-FINAL'; }
  else if (shadow.length === 1) wild = shadow[0];
  var main = firsts.concat(wild ? [wild] : []);
  if (main.length >= 2) out = out.concat(shiaiBracket(main, '', ''));
  return out;
}

// The whole draw: pool fights, one pool at a time on each court, then the knockout.
// opts.ghostPairs (trials ladies): [[pool place, opponent], ...], e.g. [[1, 'Men>A3'], [2, 'Men>B3']]: the fighter who
// finishes 1st in the round robin fights the Men's pool A 3rd, and so on.
function shiaiBuildDraw(fighters, settings, opts) {
  opts = opts || {};
  var st = shiaiSettings(settings);
  var assigned = shiaiAssignPools(fighters.filter(function (f) { return shiaiClean(f.name); }), st.poolSize);
  var pools = {};
  assigned.forEach(function (f) { (pools[f.pool] = pools[f.pool] || []).push(f); });
  var letters = Object.keys(pools).sort();
  var courts = Math.max(1, st.courts);
  var rows = [];
  var perCourt = [];
  for (var c = 0; c < courts; c++) perCourt.push([]);
  // Spread pools over courts, biggest pools first, onto the court with the fewest fights.
  var load = perCourt.map(function () { return 0; });
  letters.slice().sort(function (a, b) { return pools[b].length - pools[a].length || (a < b ? -1 : 1); }).forEach(function (p) {
    var c = load.indexOf(Math.min.apply(null, load));
    perCourt[c].push(p);
    load[c] += shiaiRoundRobin(pools[p].length).length;
  });
  perCourt.forEach(function (ps, ci) {
    ps.sort();
    var lists = ps.map(function (p) {
      return shiaiRoundRobin(pools[p].length).map(function (pair, k) {
        return { code: p + '-' + (k + 1), stage: 'Pool ' + p, pool: p, court: ci + 1, red: pools[p][pair[0] - 1].name, white: pools[p][pair[1] - 1].name };
      });
    });
    // Each pool is fought start to finish before the next pool on that court begins.
    lists.forEach(function (l) { l.forEach(function (f) { rows.push(f); }); });
  });
  var sizes = {};
  letters.forEach(function (p) { sizes[p] = pools[p].length; });
  // Trials formats make their own later stages (below) instead of the usual knockout.
  var ko = st.qualify > 0 && st.format === 'standard' && letters.length ? shiaiBuildKnockout(sizes, st.qualify) : [];
  var later = st.format === 'shadow' ? shiaiTrialsStages(sizes, st.qualify) : [];
  if (st.format === 'ghost' && letters.length) {
    var gp = letters[0], k = 0;
    (opts.ghostPairs || []).forEach(function (pr) {
      if (pr[0] > pools[gp].length) return;
      k++;
      later.push({ code: 'GH-' + k, stage: 'Ghost match', court: 1, red: '', white: '', redFrom: gp + pr[0], whiteFrom: pr[1] });
    });
  }
  ko.forEach(function (f) {
    f.court = f.stage === 'Final' || courts === 1 ? 1 : (f.half % courts) + 1;
    rows.push(f);
  });
  // Pool fights first, ordered per court; then knockout rounds in order.
  var pool = rows.filter(function (r) { return r.pool; });
  var koRows = rows.filter(function (r) { return !r.pool; });
  var ordered = [];
  if (courts > 1) {
    // Alternate courts so fight numbers read naturally down the sheet.
    var byCourt = []; for (var c2 = 0; c2 < courts; c2++) byCourt.push(pool.filter(function (r) { return r.court === c2 + 1; }));
    var mx = Math.max.apply(null, byCourt.map(function (l) { return l.length; }));
    for (var i = 0; i < mx; i++) byCourt.forEach(function (l) { if (l[i]) ordered.push(l[i]); });
  } else ordered = pool;
  ordered = ordered.concat(koRows, later.map(function (f) { f.court = f.court || 1; return f; }));
  ordered.forEach(function (r, i) {
    r.order = i + 1;
    r.red = r.red || shiaiSourceLabel(r.redFrom);
    r.white = r.white || shiaiSourceLabel(r.whiteFrom);
    r.redFrom = r.redFrom || ''; r.whiteFrom = r.whiteFrom || ''; r.pool = r.pool || '';
  });
  return { fighters: assigned, fights: ordered };
}

function shiaiOrdinal(n) { return n === 1 ? 'winner' : n === 2 ? '2nd' : n === 3 ? '3rd' : n + 'th'; }
function shiaiSourceLabel(src) {
  src = shiaiClean(src);
  if (!src) return '';
  if (/^W:SH-FINAL$/i.test(src)) return 'Shadow pool winner';
  var w = /^W:(.+)$/i.exec(src);
  if (w) return 'Winner of ' + w[1].toUpperCase();
  var l = /^L:(.+)$/i.exec(src);
  if (l) return 'Loser of ' + l[1].toUpperCase();
  var x = /^(.+)>([A-Za-z]+)(\d+)$/.exec(src);
  if (x) return x[1] + ' ' + shiaiPoolName(x[2].toUpperCase()).replace(/^Pool/, 'pool') + ' ' + shiaiOrdinal(Number(x[3]));
  var p = /^([A-Za-z]+)(\d+)$/.exec(src);
  if (p) return shiaiPoolName(p[1].toUpperCase()) + ' ' + shiaiOrdinal(Number(p[2]));
  return src;
}

// Ippon for each side. M, K, D, T score. A point from hansoku can be entered as H, or left to the
// opponent's ∆ marks: every two ∆ give one ippon. Whichever shows more is used, so it never counts twice.
function shiaiPoints(rm, wm) {
  var c = function (ms, m) { return ms.filter(function (x) { return x === m; }).length; };
  var base = function (ms) { return c(ms, 'M') + c(ms, 'K') + c(ms, 'D') + c(ms, 'T'); };
  return {
    r: base(rm) + Math.max(c(rm, 'H'), Math.floor(c(wm, '∆') / 2)),
    w: base(wm) + Math.max(c(wm, 'H'), Math.floor(c(rm, '∆') / 2)),
  };
}

// The marks to show for one side: its own, plus an H for each ippon it gets from the opponent's
// hansoku (two ∆) that was not already typed in as H.
// A forfeit win shows as two men (the two ippon it is worth); the side that forfeits shows nothing.
function shiaiSideMarks(o, side) {
  if (o.forfeit) return o.result === side || o.res === side ? ['M', 'M'] : [];
  return side === 'red' ? shiaiShownMarks(o.rm, o.wm) : shiaiShownMarks(o.wm, o.rm);
}
function shiaiShownMarks(own, opp) {
  var c = function (ms, m) { return ms.filter(function (x) { return x === m; }).length; };
  var extra = Math.floor(c(opp, '∆') / 2) - c(own, 'H');
  var out = own.slice();
  for (var i = 0; i < extra; i++) out.push('H');
  return out;
}

function shiaiPositions(n) {
  if (n === 3) return ['Senpo', 'Chuken', 'Taisho'];
  if (n === 5) return ['Senpo', 'Jiho', 'Chuken', 'Fukusho', 'Taisho'];
  var out = []; for (var i = 1; i <= n; i++) out.push('Fight ' + i); return out;
}
var SHIAI_PLAYOFF_BOUT = 'Daihyosen';
// National team trials. TP: the pool of pool 3rd places. SH: the shadow pool (repechage) bracket,
// whose winner joins the pool winners in the semi-finals. GH: ghost matches.
var SHIAI_THIRDS_POOL = 'TP', SHIAI_SHADOW_POOL = 'SP';
function shiaiPoolName(p) { return p === SHIAI_THIRDS_POOL ? '3rd places pool' : p === SHIAI_SHADOW_POOL ? 'Shadow pool' : 'Pool ' + p; }
var SHIAI_PLAYOFF_RE = /^(daihy|play.?off)/i;

// Team competitions: each match is a 'Team' row followed by one row per bout and a play-off bout row.
// members = { teamKey: [names in order] } fills in pool lineups; scorers can change them.
function shiaiTeamRows(matches, settings, members) {
  var st = shiaiSettings(settings);
  var pos = shiaiPositions(st.teamSize);
  var out = [];
  matches.forEach(function (m) {
    out.push(Object.assign({}, m, { bout: 'Team' }));
    var rm = (members || {})[shiaiKey(m.red)] || [], wm = (members || {})[shiaiKey(m.white)] || [];
    pos.concat([SHIAI_PLAYOFF_BOUT]).forEach(function (p, i) {
      // Bout names stay empty: each team hands in its order before the match and the table enters it.
      out.push({ order: '', code: m.code, stage: '', court: '', bout: p, red: '', white: '', pool: '', redFrom: '', whiteFrom: '' });
    });
  });
  return out;
}

function shiaiSettings(s) {
  s = s || {};
  var n = function (v, d) { var x = Number(v); return v === '' || v == null || !isFinite(x) ? d : x; };
  return {
    title: shiaiClean(s.title) || SHIAI_DEFAULTS.title,
    courts: Math.max(1, Math.round(n(s.courts, SHIAI_DEFAULTS.courts))),
    poolSize: Math.max(2, Math.round(n(s.poolSize, SHIAI_DEFAULTS.poolSize))),
    qualify: Math.max(0, Math.round(n(s.qualify, SHIAI_DEFAULTS.qualify))),
    winPts: n(s.winPts, SHIAI_DEFAULTS.winPts),
    drawPts: n(s.drawPts, SHIAI_DEFAULTS.drawPts),
    ipponPts: n(s.ipponPts, SHIAI_DEFAULTS.ipponPts),
    type: /^team/i.test(shiaiClean(s.type)) ? 'team' : 'individual',
    teamSize: Math.max(1, Math.min(7, Math.round(n(s.teamSize, SHIAI_DEFAULTS.teamSize)))),
    showSpirit: s.showSpirit === true || /^(y|yes|true|1)$/i.test(String(s.showSpirit || '').trim()),
    spiritVotes: Math.max(1, Math.min(10, Math.round(n(s.spiritVotes, SHIAI_DEFAULTS.spiritVotes)))),
    spiritAwards: Math.max(1, Math.min(10, Math.round(n(s.spiritAwards, SHIAI_DEFAULTS.spiritAwards)))),
    hantei: s.hantei === true || /^(y|yes|true|1)$/i.test(String(s.hantei || '').trim()),
    enchoMin: Math.max(0, n(s.enchoMin, 0)),
    format: /shadow/i.test(String(s.format || '')) ? 'shadow' : /ghost/i.test(String(s.format || '')) ? 'ghost' : 'standard',
  };
}

/* raw = { settings, fighters:[{name,dojo,grade,pool}], fights:[{order,code,stage,court,red,rm[],wm[],white,decision,done,shinpan[],pool,redFrom,whiteFrom}], spirit:[name...] }
   Returns everything the web app shows, plus the resolved names the sheet writes back. */
function shiaiCompute(raw) {
  var st = shiaiSettings(raw.settings);
  var fighters = (raw.fighters || []).filter(function (f) { return shiaiClean(f.name); }).map(function (f) {
    return { name: shiaiClean(f.name), dojo: shiaiClean(f.dojo), grade: shiaiClean(f.grade), pool: shiaiClean(f.pool).toUpperCase(), members: (f.members || []).map(shiaiClean).filter(Boolean) };
  });
  var byName = {};
  fighters.forEach(function (f) { byName[shiaiKey(f.name)] = f; });

  var isDone = function (v) { return v === true || /^(true|yes|y|x|✓|1)$/i.test(String(v || '').trim()); };
  var decisionOf = function (v) { var d = shiaiClean(v); return SHIAI_DECISIONS.indexOf(d) >= 0 ? d : ''; };
  function single(f, i) {
    var rm = (f.rm || []).map(shiaiMark).filter(Boolean), wm = (f.wm || []).map(shiaiMark).filter(Boolean);
    var pts = shiaiPoints(rm, wm);
    var stage = shiaiClean(f.stage);
    var o = {
      order: Number(f.order) || i + 1, code: shiaiClean(f.code).toUpperCase() || String(i + 1), stage: stage,
      court: Math.max(1, Number(f.court) || 1), pool: shiaiClean(f.pool).toUpperCase(),
      playoff: /play.?off/i.test(stage) || /-PO\d*$/i.test(shiaiClean(f.code)),
      // Ghost matches (national team trials): extra fights outside the pools and the bracket. They can end level.
      ghost: /^GH-/i.test(shiaiClean(f.code)),
      redFrom: shiaiClean(f.redFrom), whiteFrom: shiaiClean(f.whiteFrom),
      // A side fed from a source (A3, W:SF1, Men>A3) takes its name from that source, never from the cell.
      redTyped: shiaiClean(f.redFrom) ? '' : shiaiClean(f.red), whiteTyped: shiaiClean(f.whiteFrom) ? '' : shiaiClean(f.white),
      rm: rm, wm: wm, rIpp: pts.r, wIpp: pts.w,
      decision: decisionOf(f.decision), done: isDone(f.done), encho: isDone(f.encho),
      shinpan: (f.shinpan || []).map(shiaiClean).filter(Boolean),
    };
    // Forfeits end the fight. The winner is credited two ippon (fusen-gachi); both forfeiting is a draw.
    if (/forfeit/i.test(o.decision)) {
      o.done = true;
      if (/^both/i.test(o.decision)) { o.rIpp = 0; o.wIpp = 0; }
      else if (/^red/i.test(o.decision)) { o.rIpp = SHIAI_DEFAULTS.forfeitIppon; o.wIpp = 0; }
      else { o.wIpp = SHIAI_DEFAULTS.forfeitIppon; o.rIpp = 0; }
      o.forfeit = true;
    }
    o.hantei = /hantei/i.test(o.decision);
    o.res = !o.done ? null : /^both/i.test(o.decision) ? 'draw' : /^red/i.test(o.decision) ? 'red' : /^white/i.test(o.decision) ? 'white' : o.rIpp > o.wIpp ? 'red' : o.wIpp > o.rIpp ? 'white' : 'draw';
    o.row = f.row;
    return o;
  }
  // Knockout fights, pool play-offs and the daihyosen can't end level: the fight carries on in encho
  // (next ippon wins), or goes to hantei where the competition allows it.
  function mustWin_(o) {
    if (o.res === 'draw' && !/^both/i.test(o.decision)) { o.res = null; o.done = false; o.level = true; }
  }
  var fights;
  if (st.type === 'team') {
    // Group rows into matches: a 'Team' row, then its bouts (same fight code).
    var groups = [], cur = null;
    (raw.fights || []).forEach(function (f) {
      var bout = shiaiClean(f.bout);
      if (/^team$/i.test(bout) || !cur) { cur = { head: f, bouts: [] }; groups.push(cur); if (!/^team$/i.test(bout)) cur.bouts.push(f); }
      else cur.bouts.push(f);
    });
    fights = groups.filter(function (g) { return shiaiClean(g.head.red) || shiaiClean(g.head.white) || shiaiClean(g.head.redFrom) || shiaiClean(g.head.whiteFrom); }).map(function (g, i) {
      var m = single(g.head, i);
      m.order = i + 1;
      m.team = true;
      m.bouts = g.bouts.map(function (b, k) { var x = single(b, k); x.pos = shiaiClean(b.bout) || 'Fight ' + (k + 1); x.extra = SHIAI_PLAYOFF_RE.test(x.pos); if (x.extra) mustWin_(x); return x; });
      var regular = m.bouts.filter(function (b) { return !b.extra; }), extra = m.bouts.filter(function (b) { return b.extra; })[0];
      // As on the old team sheet: each bout gives its team 3 for a win, 2 for a draw and 1 per ippon.
      // The team with more points wins the match. The daihyosen, if fought, counts like a bout.
      m.rWins = 0; m.wWins = 0; m.rIpp = 0; m.wIpp = 0; m.draws = 0;
      var tally = function (b) { m.rIpp += b.rIpp; m.wIpp += b.wIpp; if (b.res === 'red') m.rWins++; else if (b.res === 'white') m.wWins++; else if (b.res === 'draw') m.draws++; };
      regular.forEach(function (b) { if (b.done) tally(b); });
      if (extra && extra.done && extra.res) tally(extra);
      var allDone = regular.length > 0 && regular.every(function (b) { return b.done; });
      var res = null;
      if (m.decision && /forfeit/i.test(m.decision)) {
        // A whole team forfeits: the winner takes every bout as a forfeit win.
        var full = regular.length || st.teamSize;
        m.rWins = 0; m.wWins = 0; m.draws = 0; m.rIpp = 0; m.wIpp = 0;
        if (/^both/i.test(m.decision)) res = 'draw';
        else if (/^red/i.test(m.decision)) { res = 'red'; m.rWins = full; m.rIpp = full * SHIAI_DEFAULTS.forfeitIppon; }
        else { res = 'white'; m.wWins = full; m.wIpp = full * SHIAI_DEFAULTS.forfeitIppon; }
      } else if (allDone) {
        var sR = m.rWins * st.winPts + m.draws * st.drawPts + m.rIpp * st.ipponPts, sW = m.wWins * st.winPts + m.draws * st.drawPts + m.wIpp * st.ipponPts;
        res = sR > sW ? 'red' : sW > sR ? 'white' : 'draw';
        // Knockout matches can't end level: the daihyosen decides it.
        if (res === 'draw' && !m.pool) { res = null; m.level = true; }
      }
      m.rScore = m.rWins * st.winPts + m.draws * st.drawPts + m.rIpp * st.ipponPts;
      m.wScore = m.wWins * st.winPts + m.draws * st.drawPts + m.wIpp * st.ipponPts;
      m.res = res;
      m.done = !!res;
      m.started = regular.some(function (b) { return b.done || b.rm.length || b.wm.length; });
      m.rm = []; m.wm = [];
      return m;
    });
  } else {
    fights = (raw.fights || []).filter(function (f) { return shiaiClean(f.red) || shiaiClean(f.white) || shiaiClean(f.redFrom) || shiaiClean(f.whiteFrom); }).map(single);
    fights.forEach(function (f) { if ((!f.pool || f.playoff) && !f.ghost) mustWin_(f); });
  }
  fights.sort(function (a, b) { return a.order - b.order; });
  fights.forEach(function (f, i) { f.order = i + 1; });
  var byCode = {};
  fights.forEach(function (f) { byCode[f.code] = f; });

  function outcome(f) { return f.res || null; }

  // Pools. Pool fights always have their names typed in by the draw.
  var poolNames = {};
  fighters.forEach(function (f) { if (f.pool) poolNames[f.pool] = true; });
  fights.forEach(function (f) { if (f.pool) poolNames[f.pool] = true; });
  // First the pools without ghost matches: that decides the pool places other fights are fed from.
  var pools = buildPools(false);
  // Pool fights fed from other pools (trials: the 3rd places pool), and ghost matches fed from pool places
  // (trials ladies: 1st v Men A3...), get their names from those places. Ghost matches use the round robin
  // places before ghost results are added, so a ghost result never changes who fought it.
  var fedPool = fights.filter(function (f) { return (f.pool || f.ghost) && (f.redFrom || f.whiteFrom); });
  if (fedPool.length) {
    var pb0 = {};
    pools.forEach(function (p) { pb0[p.pool] = p; });
    fedPool.forEach(function (f) { ['red', 'white'].forEach(function (s) { if (f[s + 'From']) { f[s + 'Typed'] = placeName(pb0, f[s + 'From']) || ''; if (f.ghost) f[s + 'Pre'] = f[s + 'Typed']; } }); });
  }
  // Pool fights fed from fight results (trials: the shadow pool of quarter-final losers): work the
  // knockout through from the pool places so far, then take the losers' names from it.
  var koFed = fights.filter(function (f) { return f.pool && /^(W|L):/i.test(f.redFrom + '|' + f.whiteFrom); });
  if (koFed.length) {
    var pb1 = {}, pv = {};
    buildPools(false).forEach(function (p) { pb1[p.pool] = p; });
    var nameOf = function (src) {
      var w = /^(W|L):(.+)$/i.exec(src);
      if (!w) return placeName(pb1, src);
      var x = pv[w[2].toUpperCase()];
      if (!x || !x.res || x.res === 'draw') return null;
      return (x.res === 'red') === (w[1].toUpperCase() === 'W') ? x.red : x.white;
    };
    fights.forEach(function (f) {
      if (f.pool || f.ghost) return;
      pv[f.code] = { red: f.redFrom ? nameOf(f.redFrom) : f.redTyped, white: f.whiteFrom ? nameOf(f.whiteFrom) : f.whiteTyped, res: outcome(f) };
    });
    koFed.forEach(function (f) { ['red', 'white'].forEach(function (s) { if (/^(W|L):/i.test(f[s + 'From'])) f[s + 'Typed'] = nameOf(f[s + 'From']) || ''; }); });
  }
  pools = buildPools(true);
  // The fighter at a pool place ('A3'), or one from another competition ('Men>A3'), or null while not decided.
  function placeName(pb, src) {
    var x = /^(.+)>(.+)$/.exec(src);
    if (x) return (raw.external || {})[shiaiKey(x[1]) + '>' + x[2].toUpperCase()] || null;
    var m = /^([A-Za-z]+)(\d+)$/.exec(src);
    if (!m) return null;
    var pl = pb[m[1].toUpperCase()], place = Number(m[2]);
    if (!pl || !pl.complete) return null;
    var at = pl.rows.filter(function (r) { return r.place === place; });
    return at.length === 1 && !at[0].tied ? at[0].name : null;
  }
  function buildPools(withGhost) { return Object.keys(poolNames).sort().map(function (p) {
    var members = fighters.filter(function (f) { return f.pool === p; }).map(function (f) { return f.name; });
    var pf = fights.filter(function (f) { return f.pool === p; });
    pf.forEach(function (f) {
      [f.redTyped, f.whiteTyped].forEach(function (n) { if (n && !members.some(function (m) { return shiaiKey(m) === shiaiKey(n); })) members.push(n); });
    });
    var rows = members.map(function (name) {
      var fr = byName[shiaiKey(name)];
      return { name: name, dojo: fr ? fr.dojo : '', members: fr ? fr.members : [], fought: 0, w: 0, d: 0, l: 0, ipp: 0, against: 0, points: 0, poW: 0, poL: 0, poF: 0, poIpp: 0 };
    });
    var row = function (n) { return rows.filter(function (r) { return shiaiKey(r.name) === shiaiKey(n); })[0]; };
    var main = pf.filter(function (f) { return !f.playoff; });
    main.forEach(function (f) {
      var o = outcome(f); if (!o) return;
      var r = row(f.redTyped), w = row(f.whiteTyped); if (!r || !w) return;
      r.fought++; w.fought++; r.ipp += f.rIpp; w.ipp += f.wIpp; r.against += f.wIpp; w.against += f.rIpp;
      if (f.team) { r.score = (r.score || 0) + f.rScore; w.score = (w.score || 0) + f.wScore; }
      if (o === 'red') { r.w++; w.l++; } else if (o === 'white') { w.w++; r.l++; } else { r.d++; w.d++; }
    });
    // Ghost matches (trials ladies) count like pool fights for the pool's own fighter; the opponent isn't in the pool.
    var gf = withGhost ? fights.filter(function (f) { return f.ghost && (row(f.redTyped) || row(f.whiteTyped)); }) : [];
    gf.forEach(function (f) {
      var o = outcome(f); if (!o) return;
      var r = row(f.redTyped), w = row(f.whiteTyped);
      if (r) { r.fought++; r.ipp += f.rIpp; r.against += f.wIpp; if (o === 'red') r.w++; else if (o === 'white') r.l++; else r.d++; }
      if (w) { w.fought++; w.ipp += f.wIpp; w.against += f.rIpp; if (o === 'white') w.w++; else if (o === 'red') w.l++; else w.d++; }
    });
    pf.filter(function (f) { return f.playoff; }).forEach(function (f) {
      var o = outcome(f); if (!o) return;
      var r = row(f.redTyped), w = row(f.whiteTyped); if (!r || !w) return;
      r.poIpp += f.rIpp; w.poIpp += f.wIpp; r.poF++; w.poF++;
      if (o === 'red') { r.poW++; w.poL++; } else if (o === 'white') { w.poW++; r.poL++; }
    });
    // Individual: 3 a win, 2 a draw, 1 per ippon. Teams: the bout points of every match added up.
    rows.forEach(function (r) { r.points = st.type === 'team' ? (r.score || 0) : r.w * st.winPts + r.d * st.drawPts + r.ipp * st.ipponPts; });
    rows.sort(function (a, b) { return b.points - a.points || b.poW - a.poW || b.poIpp - a.poIpp || a.name.localeCompare(b.name); });
    var same = function (a, b) { return a.points === b.points && a.poW === b.poW && a.poIpp === b.poIpp; };
    rows.forEach(function (r, i) {
      r.place = i && same(rows[i - 1], r) ? rows[i - 1].place : i + 1;
    });
    var complete = main.length > 0 && main.every(function (f) { return outcome(f); }) && gf.every(function (f) { return outcome(f); });
    // The shadow pool (national team trials) sends only its winner back into the bracket.
    var qual = p === SHIAI_THIRDS_POOL ? 1 : st.qualify;
    // Trials: places 1 to 3 in a pool all lead somewhere, so a tie at any of them needs a play-off.
    var tieTo = st.format === 'shadow' && p !== SHIAI_THIRDS_POOL ? Math.max(3, qual) : qual;
    // Trials ladies: every round robin place picks a ghost opponent, so any tie needs a play-off.
    if (st.format === 'ghost') tieTo = 99;
    // Trials men: the shadow pool ranks the quarter-final losers 5th to 8th, so every tie needs a play-off.
    if (p === SHIAI_SHADOW_POOL) { qual = 0; tieTo = 99; }
    var tiedPlaces = [];
    rows.forEach(function (r) {
      var group = rows.filter(function (x) { return x.place === r.place; });
      r.tied = group.length > 1 && r.place <= Math.max(1, tieTo);
      if (r.tied && tiedPlaces.indexOf(r.place) < 0) tiedPlaces.push(r.place);
      r.qualified = complete && !r.tied && r.place <= qual;
    });
    var tiedNames = complete ? rows.filter(function (r) { return r.tied; }).map(function (r) { return r.name; }) : [];
    return {
      pool: p, name: shiaiPoolName(p), complete: complete, played: main.concat(gf).filter(function (f) { return outcome(f); }).length, total: main.length + gf.length,
      // Not while play-off fights for this pool are still to be fought: they may settle it.
      playoffNeeded: complete && tiedNames.length > 0 && !pf.some(function (f) { return f.playoff && !outcome(f); }), tiedNames: tiedNames,
      rows: rows.map(function (r) { return { place: r.place, name: r.name, dojo: r.dojo, members: r.members, fought: r.fought + r.poF, w: r.w + r.poW, d: r.d, l: r.l + r.poL, playoffW: r.poW, ipp: r.ipp, against: r.against, points: r.points, tied: complete && r.tied, qualified: r.qualified }; }),
    };
  }); }
  var poolBy = {};
  pools.forEach(function (p) { poolBy[p.pool] = p; });

  // Resolve a source like 'A1' or 'W:QF1' to a name, or null while it is not decided.
  function resolve(src) {
    var w = /^(W|L):(.+)$/i.exec(src);
    if (w) {
      var f = byCode[w[2].toUpperCase()];
      if (!f || !f.result || f.result === 'draw') return null;
      var won = w[1].toUpperCase() === 'W';
      return (f.result === 'red') === won ? f.redName : f.whiteName;
    }
    return placeName(poolBy, src);
  }
  fights.forEach(function (f) {
    ['red', 'white'].forEach(function (side) {
      var from = f[side + 'From'], typed = f[side + 'Typed'];
      var name = from ? (f[side + 'Pre'] !== undefined ? f[side + 'Pre'] : resolve(from)) : typed;
      f[side + 'Name'] = name || '';
      f[side + 'Label'] = name || shiaiSourceLabel(from) || 'To be decided';
      f[side + 'Pending'] = !name;
    });
    var o = outcome(f);
    f.result = o;
  });

  // Now / next per court: the first fights not yet done.
  var courts = {};
  fights.forEach(function (f) { courts[f.court] = true; });
  // A finished pool with a deciding tie and no play-off fights yet: its play-off is what comes next
  // on that court, so the board holds a "waiting for play-off" card there instead.
  var waiting = pools.filter(function (p) { return p.playoffNeeded; }).map(function (p) {
    var pf = fights.filter(function (f) { return f.pool === p.pool; });
    var lastF = pf[pf.length - 1];
    return { pool: p.pool, names: p.tiedNames, court: lastF ? lastF.court : 1, after: lastF ? lastF.order : 0, status: 'later' };
  });
  Object.keys(courts).forEach(function (c) {
    var left = fights.filter(function (f) { return String(f.court) === c && !f.done; });
    var w = waiting.filter(function (x) { return String(x.court) === c && (!left[0] || left[0].order > x.after); })[0];
    if (w) { w.status = 'now'; if (left[0]) left[0].status = 'next'; return; }
    if (left[0]) left[0].status = 'now';
    if (left[1]) left[1].status = 'next';
  });

  // Results
  var ko = fights.filter(function (f) { return !f.pool && !f.playoff && !f.ghost; });
  var final = byCode.FINAL;
  var results = null;
  var winnerOf = function (f) { return f.result === 'red' ? f.redName : f.result === 'white' ? f.whiteName : ''; };
  var loserOf = function (f) { return f.result === 'red' ? f.whiteName : f.result === 'white' ? f.redName : ''; };
  if (final && final.result && final.result !== 'draw') {
    var thirds = ko.filter(function (f) { return f.stage === 'Semi-final'; }).map(loserOf).filter(Boolean);
    var bronze = byCode['3RD'];
    // With a 3rd place fight there is one 3rd (and a 4th) instead of two.
    if (bronze) thirds = bronze.result && bronze.result !== 'draw' ? [winnerOf(bronze)] : [];
    results = { first: winnerOf(final), second: loserOf(final), thirds: thirds, fourth: bronze && bronze.result && bronze.result !== 'draw' ? loserOf(bronze) : '' };
  } else if (!ko.length && pools.length === 1 && pools[0].complete && !pools[0].playoffNeeded) {
    var rr = pools[0].rows;
    results = { first: rr[0] ? rr[0].name : '', second: rr[1] ? rr[1].name : '', thirds: rr[2] ? [rr[2].name] : [] };
  }
  // Trials men: a ranking of everyone. 1st to 4th from the final and 3rd place fight, then the shadow
  // pool (quarter-final losers), then other knockout losers by round, then those who didn't qualify
  // from the pools by pool place and points. Places only show once they are decided.
  var ranking = null;
  if (st.format === 'shadow' && st.type !== 'team') {
    ranking = [];
    var ranked = {}, next = 1;
    var put = function (names, place) { names = names.filter(function (n) { return n && !ranked[shiaiKey(n)]; }); names.forEach(function (n) { ranked[shiaiKey(n)] = true; ranking.push({ place: place, name: n }); }); return names.length; };
    var decided = function (f) { return f && f.result && f.result !== 'draw'; };
    var bronze3 = byCode['3RD'];
    if (decided(final)) { put([winnerOf(final)], 1); put([loserOf(final)], 2); }
    next = 3;
    if (bronze3) { if (decided(bronze3)) { put([winnerOf(bronze3)], 3); put([loserOf(bronze3)], 4); } next = 5; }
    else { var sfl = ko.filter(function (f) { return /^SF\d+$/.test(f.code); }); if (sfl.length && sfl.every(decided)) put(sfl.map(loserOf), 3); next = 3 + sfl.length; }
    var spool = poolBy[SHIAI_SHADOW_POOL];
    if (spool) {
      if (spool.complete && !spool.playoffNeeded) spool.rows.forEach(function (r) { put([r.name], next - 1 + r.place); });
      var srcs = {};
      fights.forEach(function (f) { if (f.pool === SHIAI_SHADOW_POOL && !f.playoff) { if (f.redFrom) srcs[f.redFrom] = 1; if (f.whiteFrom) srcs[f.whiteFrom] = 1; } });
      next += Object.keys(srcs).length;
    }
    // Other knockout losers (no shadow pool, or earlier rounds), sharing a place per round.
    ['QF', 'R16', 'R32'].forEach(function (rc) {
      var rf = ko.filter(function (f) { return new RegExp('^' + rc + '-?\\d+$').test(f.code); });
      // The shadow pool already ranks the quarter-final losers.
      if (!rf.length || (rc === 'QF' && spool)) return;
      var losers = rf.map(function (f) { return decided(f) ? loserOf(f) : ''; }).filter(function (n) { return n && !ranked[shiaiKey(n)]; });
      if (rf.every(decided) && losers.length) put(losers, next);
      next += rf.length;
    });
    // Those who didn't reach the knockout: by pool place, then points and ippon.
    var outs = [];
    pools.forEach(function (p) { if (p.pool === SHIAI_SHADOW_POOL || p.pool === SHIAI_THIRDS_POOL || !p.complete || p.playoffNeeded) return; p.rows.forEach(function (r) { if (!r.qualified) outs.push(r); }); });
    var allPools = pools.filter(function (p) { return p.pool !== SHIAI_SHADOW_POOL && p.pool !== SHIAI_THIRDS_POOL; }).every(function (p) { return p.complete && !p.playoffNeeded; });
    if (allPools) {
      outs.sort(function (a, b) { return a.place - b.place || b.points - a.points || b.ipp - a.ipp; });
      var base = Math.max(next, ranking.length + 1);
      outs.forEach(function (r, i) {
        var prev = outs[i - 1], same = prev && prev.place === r.place && prev.points === r.points && prev.ipp === r.ipp;
        put([r.name], same ? ranking[ranking.length - 1].place : base + i);
      });
    }
    ranking.sort(function (a, b) { return a.place - b.place; });
  }
  var spirit = [];
  if (st.showSpirit) {
    var tally = {};
    (raw.spirit || []).map(shiaiClean).filter(Boolean).forEach(function (n) { var k = shiaiKey(n); tally[k] = tally[k] || { name: n, votes: 0 }; tally[k].votes++; });
    spirit = Object.keys(tally).map(function (k) { return tally[k]; }).sort(function (a, b) { return b.votes - a.votes || a.name.localeCompare(b.name); });
  }
  // Fighting spirit awards: the top N by votes (anyone level with the last place shares it).
  var cutVotes = spirit.length ? spirit[Math.min(st.spiritAwards || 1, spirit.length) - 1].votes : 0;
  var spiritWinners = spirit.filter(function (x) { return x.votes >= cutVotes && x.votes > 0; });
  // Picked by hand in the admin app: these replace the vote count.
  var chosen = (raw.spiritChosen || []).map(shiaiClean).filter(Boolean);
  if (st.showSpirit && chosen.length) spiritWinners = chosen.map(function (n) { return { name: n, votes: null, chosen: true }; });

  // Has each team's fighting order been entered? A side is in once every regular bout it can fill
  // has a name. The board only shows the bouts once both are in (or the match has started).
  function teamOrders_(f) {
    var regular = f.bouts.filter(function (b) { return !b.extra; });
    var side = function (key, name, pending) {
      if (pending) return false;
      var need = Math.min(regular.length, membersOf(name).length || regular.length);
      return need > 0 && regular.filter(function (b) { return shiaiClean(b[key]); }).length >= need;
    };
    var red = side('redTyped', f.redName, f.redPending), white = side('whiteTyped', f.whiteName, f.whitePending);
    var started = f.done || f.forfeit || f.bouts.some(function (b) { return b.done || b.rm.length || b.wm.length; });
    return { red: red, white: white, both: (red && white) || started };
  }
  var dojoOf = function (n) { var f = byName[shiaiKey(n)]; return f ? f.dojo : ''; };
  var membersOf = function (n) { var f = byName[shiaiKey(n)]; return f && f.members ? f.members : []; };
  return {
    title: st.title,
    type: st.type,
    courts: Object.keys(courts).length,
    format: st.format,
    settings: { format: st.format, winPts: st.winPts, drawPts: st.drawPts, ipponPts: st.ipponPts, qualify: st.qualify, hantei: st.hantei, enchoMin: st.enchoMin, teamSize: st.teamSize },
    fighters: fighters.map(function (f) { return { name: f.name, dojo: f.dojo, pool: f.pool, members: f.members }; }),
    fights: fights.map(function (f) {
      return {
        order: f.order, code: f.code, stage: f.stage || (f.pool ? 'Pool ' + f.pool : ''), court: f.court, pool: f.pool, ko: !f.pool && !f.playoff && !f.ghost, playoff: f.playoff, ghost: !!f.ghost,
        red: { name: f.redName, label: f.redLabel, pending: f.redPending, from: f.redFrom, dojo: dojoOf(f.redName), members: membersOf(f.redName), marks: f.team ? [] : shiaiSideMarks(f, 'red'), ippon: f.rIpp },
        white: { name: f.whiteName, label: f.whiteLabel, pending: f.whitePending, from: f.whiteFrom, dojo: dojoOf(f.whiteName), members: membersOf(f.whiteName), marks: f.team ? [] : shiaiSideMarks(f, 'white'), ippon: f.wIpp },
        decision: f.decision, done: f.done, result: f.result, status: f.status || (f.done ? 'done' : 'later'), row: f.row, hantei: !!f.hantei, forfeit: !!f.forfeit, encho: !!(f.encho || f.hantei),
        scores: f.team ? { red: f.rScore, white: f.wScore } : null,
        shinpan: f.shinpan,
        team: !!f.team, level: !!f.level,
        wins: f.team ? { red: f.rWins, white: f.wWins } : null,
        bouts: f.team ? f.bouts.map(function (b) {
          return { pos: b.pos, extra: b.extra, done: b.done, result: b.res, decision: b.decision, row: b.row, level: !!b.level, hantei: !!b.hantei, forfeit: !!b.forfeit, encho: !!(b.encho || b.hantei),
            red: { name: b.redTyped || '', marks: shiaiSideMarks(b, 'red'), ippon: b.rIpp }, white: { name: b.whiteTyped || '', marks: shiaiSideMarks(b, 'white'), ippon: b.wIpp } };
        }) : null,
        orders: f.team ? teamOrders_(f) : null,
      };
    }),
    pools: pools,
    waiting: waiting,
    results: results,
    ranking: ranking,
    spirit: spirit,
    spiritWinners: spiritWinners,
    spiritAwards: st.spiritAwards || 1,
    spiritVotes: st.spiritVotes || 2,
  };
}

// Time estimate formulas for the Competitions tab. tab = fights tab name, L = the competition's column
// letter, R = row numbers of the settings. Counts the fights on the tab: fights (team bouts) before the
// semi-finals take the first time, the semi-finals and final the second. Courts run side by side.
function shiaiTimingFormulas(tab, team, L, R) {
  var q = "'" + tab.replace(/'/g, "''") + "'!";
  var B = q + '$B$2:$B$2000', E = q + '$E$2:$E$2000';
  var notBout = team ? ',' + E + ',"<>Team",' + E + ',"<>' + SHIAI_PLAYOFF_BOUT + '"' : '';
  var count = function (crit) { return 'COUNTIFS(' + B + ',' + crit + notBout + ')'; };
  var late = count('"SF*"') + '+' + count('"FINAL"');
  var courts = 'MAX(1,N(' + L + R.courts + '))';
  return {
    early: '=' + count('"<>"') + '-(' + late + ')',
    late: '=' + late,
    time: '=(ROUNDUP(' + L + R.nEarly + '/' + courts + ',0)*' + L + R.early + '+ROUNDUP(' + L + R.nLate + '/' + courts + ',0)*' + L + R.late + ')/1440',
    finish: '=IF(' + L + R.start + '="","",' + L + R.start + '+' + L + R.time + ')',
  };
}

// Shinpan rotation: three referee a match (shushin first, then two fukushin). Every two matches the
// longest-serving one steps out and the next on the list steps in, so the list cycles in order.
// block = which pair of matches this is, counted through the whole day.
var SHIAI_MATCHES_PER_ROTATION = 2;
function shiaiShinpanFor(names, block) {
  var n = names.length, out = ['', '', ''];
  for (var k = 0; k < Math.min(3, n); k++) out[k] = names[(block + k) % n];
  return out;
}

// Shinpan plan. matches: [{code, court}] in fight order (one per team match). people:
// [{name, grade, weight}] in list order; grade like '5 dan', weight a number (default 0).
// hist (optional, shared across competitions run in order): what each shinpan already did today,
// so work is shared out and the sets differ between competitions. Returns [shushin, fukushin,
// fukushin] per match.
//  - Rank = weight first, then grade. Tiers = the different weight/grade levels, lowest to highest.
//  - Final: the top-ranked three. Semi-finals: the next three. A final or semi already done in an
//    earlier competition counts like dropping two places, so the sets vary.
//  - Quarter-finals: all three change every 2 fights; at least one from the top two tiers.
//  - Pools, play-offs and early rounds: all three change every 3rd fight, moving round one seat
//    each fight. Any mix of tiers is fine (low, middle, high) as long as the three together are
//    not too junior: someone from the upper half, and not all from the bottom; at most one from
//    the top two tiers. Least used first,
//    counting earlier competitions, and pairs that have worked together least.
//  - Nobody referees the 3 fights just before a stage they are picked for, when there are others.
var SHIAI_POOL_BLOCK = 3, SHIAI_QF_BLOCK = 2;
function shiaiDan(g) { var m = String(g == null ? '' : g).match(/\d+/); return m ? Number(m[0]) : 0; }
function shiaiShinpanPlan(matches, people, courts, hist) {
  courts = Math.max(1, Number(courts) || 1);
  hist = hist || {};
  var H = function (k, p) { return (hist[k] && hist[k][p.name]) || 0; };
  var out = matches.map(function () { return ['', '', '']; });
  var ppl = (people || []).filter(function (p) { return p && String(p.name || '').trim(); })
    .map(function (p, i) { return { name: String(p.name).trim(), g: shiaiDan(p.grade), w: Number(p.weight) || 0, i: i }; });
  if (!ppl.length) return out;
  ppl.forEach(function (p) { p.used = H('used', p); });
  var byRank = function (a, b) { return b.w - a.w || b.g - a.g || a.i - b.i; };
  ppl.sort(byRank).forEach(function (p, r) { p.r = r; });
  // Tier level from 0 (lowest) to 1 (highest).
  var keys = [];
  ppl.forEach(function (p) { p.key = p.w * 100 + p.g; if (keys.indexOf(p.key) < 0) keys.push(p.key); });
  keys.sort(function (a, b) { return a - b; });
  ppl.forEach(function (p) { p.lv = keys.length > 1 ? keys.indexOf(p.key) / (keys.length - 1) : 1; p.top2 = keys.indexOf(p.key) >= keys.length - 2; p.sr = p.lv >= 0.5; });
  ppl.sort(function (a, b) { return a.i - b.i; });
  var kind = function (code) { code = String(code || '').trim(); return /^final$/i.test(code) ? 'final' : /^sf\d*$/i.test(code) ? 'sf' : /^qf\d*$/i.test(code) ? 'qf' : 'pool'; };
  var kinds = matches.map(function (m) { return kind(m.code); });
  var start = {};
  kinds.forEach(function (k, i) { if (!(k in start)) start[k] = i; });
  var count = function (k) { return kinds.filter(function (x) { return x === k; }).length; };
  var eliteSet = function (from, key) {
    // Choose among the weighted shinpan (or 4 dan and up when nobody has a weight); if fewer than
    // three are left, among the top four by rank.
    var anyW = ppl.some(function (p) { return p.w > 0; });
    var srs = from.filter(function (p) { return anyW ? p.w > 0 : p.g >= 4; });
    var top = srs.length >= 3 ? srs : from.slice().sort(function (a, b) { return a.r - b.r; }).slice(0, 4);
    return top.slice().sort(function (a, b) { return (a.r + 2 * H(key, a)) - (b.r + 2 * H(key, b)) || a.r - b.r; }).slice(0, 3);
  };
  var seat = function (set, key) {
    var s = set.slice().sort(function (a, b) { return (b.sr - a.sr) || H(key, a) - H(key, b) || a.r - b.r; })[0];
    return [s].concat(set.filter(function (p) { return p !== s; }).sort(function (a, b) { return a.r - b.r; }));
  };
  var finSet = null, sfSet = null;
  if ('final' in start) finSet = seat(eliteSet(ppl, 'final'), 'finalS');
  if ('sf' in start) {
    var left = ppl.filter(function (p) { return !finSet || finSet.indexOf(p) < 0; });
    sfSet = eliteSet(left, 'sf');
    var back = (finSet || []).slice().sort(function (a, b) { return b.r - a.r; });
    while (sfSet.length < 3 && back.length) sfSet.push(back.shift());
    sfSet = seat(sfSet, 'sfS');
  }
  (finSet || []).forEach(function (p) { p.used += count('final'); });
  (sfSet || []).forEach(function (p) { p.used += count('sf'); });
  var courtList = function (c) {
    if (courts < 2) return ppl;
    var mine = ppl.filter(function (p) { return p.i % courts === (c - 1) % courts; });
    return mine.length >= 3 ? mine : ppl;
  };
  // How often two shinpan have stood together (today, earlier competitions included).
  var pairs = {};
  var pk = function (a, b) { return a.name < b.name ? a.name + '|' + b.name : b.name + '|' + a.name; };
  Object.keys(hist.pairs || {}).forEach(function (k) { pairs[k] = hist.pairs[k]; });
  var together = function (set, n) { for (var a = 0; a < set.length; a++) for (var b = a + 1; b < set.length; b++) { var k = pk(set[a], set[b]); pairs[k] = (pairs[k] || 0) + n; } };
  // Best three from `cands`: `ok` must hold if any three can meet it; then fewest from the last
  // set and resting lists, least used, fewest repeat pairings, a spread of tiers.
  var choose = function (cands, ok, prev, rest, soft) {
    if (cands.length <= 3) return cands.slice();
    var pool = cands.slice().sort(function (a, b) { return a.used - b.used || a.i - b.i; }).slice(0, 16);
    var best = null, bestCost = Infinity;
    for (var a = 0; a < pool.length; a++) for (var b = a + 1; b < pool.length; b++) for (var c = b + 1; c < pool.length; c++) {
      var t = [pool[a], pool[b], pool[c]], cost = ok(t) ? 0 : 1e6;
      t.forEach(function (p) {
        cost += p.used * 10;
        if (prev.indexOf(p) >= 0) cost += 300;
        if (rest.indexOf(p) >= 0) cost += 3000;
        if (soft && soft.indexOf(p) >= 0) cost += 60;
      });
      cost += 6 * ((pairs[pk(t[0], t[1])] || 0) + (pairs[pk(t[0], t[2])] || 0) + (pairs[pk(t[1], t[2])] || 0));
      if (t[0].key === t[1].key || t[0].key === t[2].key || t[1].key === t[2].key) cost += 4;
      if (cost < bestCost) { bestCost = cost; best = t; }
    }
    return best;
  };
  var sum = function (t) { return t.reduce(function (s, p) { return s + p.lv; }, 0); };
  var max = function (t) { return Math.max.apply(null, t.map(function (p) { return p.lv; })); };
  // Early rounds: not too junior, and at most one from the top two tiers.
  var poolOk = function (t) { return max(t) >= 0.5 && sum(t) >= 0.99 && t.filter(function (p) { return p.top2; }).length <= 1; };
  var qfOk = function (t) { return t.some(function (p) { return p.top2; }) && sum(t) >= 1.3; };
  var byLevel = function (a, b) { return b.lv - a.lv || a.r - b.r; };
  var qfFirst = null;
  var resting = function (idx, span) {
    var next = ['qf', 'sf', 'final'].filter(function (k) { return k in start && start[k] > idx; })
      .sort(function (x, y) { return start[x] - start[y]; })[0];
    if (!next || start[next] > idx + span) return [];
    return (next === 'qf' ? qfFirst : next === 'sf' ? sfSet : finSet) || [];
  };
  var elite = (finSet || []).concat(sfSet || []);
  // Quarter-final shinpan: the semi-final set rests (the semis come straight after), and the
  // final set is used only when needed.
  var qfChoose = function (list, prev) { return choose(list, qfOk, prev, sfSet || [], finSet || []).sort(byLevel); };
  if ('qf' in start) qfFirst = qfChoose(ppl, []);
  var st = {};
  matches.forEach(function (m, idx) {
    var c = Math.max(1, Number(m.court) || 1), k = kinds[idx];
    var s = st[c] = st[c] || { pool: 0, qf: 0, trio: null, qfSet: null };
    var avail = courtList(c), set;
    if (k === 'pool') {
      if (s.pool % SHIAI_POOL_BLOCK === 0 || !s.trio) {
        var n = Math.min(SHIAI_POOL_BLOCK, kinds.slice(idx).filter(function (x) { return x === 'pool'; }).length);
        s.trio = choose(avail, poolOk, s.trio || [], resting(idx, SHIAI_POOL_BLOCK), elite).sort(byLevel);
        s.trio.forEach(function (p) { p.used += n; });
        together(s.trio, n);
      } else s.trio = [s.trio[2], s.trio[0], s.trio[1]];
      s.pool++;
      set = s.trio;
    } else if (k === 'qf') {
      if (s.qf % SHIAI_QF_BLOCK === 0 || !s.qfSet) {
        s.qfSet = !s.qf && qfFirst ? qfFirst : qfChoose(avail, s.qfSet || []);
        s.qfSet.forEach(function (p) { p.used += SHIAI_QF_BLOCK; });
        together(s.qfSet, SHIAI_QF_BLOCK);
      }
      s.qf++;
      set = s.qfSet;
    } else set = k === 'sf' ? sfSet : finSet;
    out[idx] = [0, 1, 2].map(function (j) { return set[j] ? set[j].name : ''; });
  });
  return out;
}
// Shinpan who also fight (trials). matches: [{fighters:[names]}] in running order across every
// competition on the court; people: [{name, grade, weight}]. Each match gets the three highest-ranked
// shinpan (weight, then grade, then list order) who are free, shushin first. A shinpan who fights is
// not free within `gap` matches of their own fight: two matches between judging and fighting (to put
// on bogu), and two after fighting before judging again. Unknown fighters (names still to come from
// results) don't block anyone; the plan is made again as names fill in.
var SHIAI_PLAYER_GAP = 2;
function shiaiPlayerShinpanPlan(matches, people, gap) {
  gap = gap == null ? SHIAI_PLAYER_GAP : gap;
  var ppl = (people || []).filter(function (p) { return p && String(p.name || '').trim(); })
    .map(function (p, i) { return { name: String(p.name).trim(), g: shiaiDan(p.grade), w: Number(p.weight) || 0, i: i, comps: p.comps }; })
    .sort(function (a, b) { return b.w - a.w || b.g - a.g || a.i - b.i; });
  var at = {};
  matches.forEach(function (m, i) { (m.fighters || []).forEach(function (n) { var k = shiaiKey(n); if (k) (at[k] = at[k] || []).push(i); }); });
  return matches.map(function (m, i) {
    var out = [];
    ppl.forEach(function (p) {
      if (out.length >= 3 || (m.comp && p.comps && !p.comps[m.comp])) return;
      if (!(at[shiaiKey(p.name)] || []).some(function (j) { return Math.abs(j - i) <= gap; })) out.push(p.name);
    });
    while (out.length < 3) out.push('');
    return out;
  });
}
// Running order when competitions share one court (trials). lists: one list of computed fights per
// competition, in Competitions tab order. Pools (and play-offs) first, then ghost matches, then the
// knockout. mode 'alternate' takes one fight from each competition in turn within each part;
// 'blocks' runs each competition's part in one go. Returns [[list, fight]] index pairs.
function shiaiRunOrder(lists, mode) {
  var fed = function (f) { return /^(W|L):/i.test(((f.red || {}).from || '') + '|' + ((f.white || {}).from || '')); };
  var part = function (f) { return f.ghost ? 1 : (f.pool || f.playoff) && !fed(f) ? 0 : 2; };
  var out = [];
  [0, 1, 2].forEach(function (ph) {
    var q = lists.map(function (l, li) { var a = []; (l || []).forEach(function (f, fi) { if (part(f) === ph) a.push([li, fi]); }); return a; });
    if (mode === 'blocks') { q.forEach(function (a) { out = out.concat(a); }); return; }
    for (var k = 0, more = true; more; k++) { more = false; q.forEach(function (a) { if (k < a.length) { out.push(a[k]); more = true; } }); }
  });
  return out;
}
// Adds this competition's shinpan to `hist` for the next competition's plan: matches refereed,
// pairings, and who had the semi-finals and final.
function shiaiShinpanHistory(hist, matches, plan) {
  hist = hist || {};
  ['final', 'finalS', 'sf', 'sfS', 'used', 'pairs'].forEach(function (k) { hist[k] = hist[k] || {}; });
  var seen = {};
  matches.forEach(function (m, i) {
    var names = (plan[i] || []).filter(Boolean);
    names.forEach(function (n) { hist.used[n] = (hist.used[n] || 0) + 1; });
    for (var a = 0; a < names.length; a++) for (var b = a + 1; b < names.length; b++) {
      var key = names[a] < names[b] ? names[a] + '|' + names[b] : names[b] + '|' + names[a];
      hist.pairs[key] = (hist.pairs[key] || 0) + 1;
    }
    var code = String(m.code || '').trim(), k = /^final$/i.test(code) ? 'final' : /^sf\d*$/i.test(code) ? 'sf' : '';
    if (!k || seen[k] || !plan[i] || !plan[i][0]) return;
    seen[k] = 1;
    plan[i].forEach(function (n) { if (n) hist[k][n] = (hist[k][n] || 0) + 1; });
    hist[k + 'S'][plan[i][0]] = (hist[k + 'S'][plan[i][0]] || 0) + 1;
  });
  return hist;
}

// The pool table that sits beside the fights on the admin sheet: one block per pool, with
// what's left to fight and whether a play-off is needed. Returns rows of 9 cells and a style per row.
var SHIAI_PANEL_HEAD = ['Place', 'Fighter', 'Fought', 'Won', 'Drawn', 'Lost', 'Ippon', 'Points', 'Status'];
function shiaiPoolPanel(state) {
  var rows = [], styles = [];
  var team = state.type === 'team';
  var push = function (r, s) { while (r.length < 9) r.push(''); rows.push(r); styles.push(s); };
  var ordinal = function (n) { return n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : n + 'th'; };
  if (!state.pools.length) { push(['No pools yet. Generate the draw first.'], 'note'); return { rows: rows, styles: styles }; }
  state.pools.forEach(function (p) {
    var left = p.total - p.played;
    var status = !p.total ? 'no fights' : p.playoffNeeded ? 'PLAY-OFF NEEDED' : p.complete ? 'finished' : p.played + ' of ' + p.total + (p.total === 1 ? ' fight' : ' fights') + ' done, ' + left + ' to go';
    push([p.name || 'Pool ' + p.pool, status], p.playoffNeeded ? 'alert-title' : p.complete ? 'done-title' : 'title');
    var head = SHIAI_PANEL_HEAD.slice(); if (team) head[1] = 'Team';
    push(head, 'head');
    p.rows.forEach(function (r) {
      var st = r.tied ? 'Tied: play-off' : r.qualified ? 'Through' : p.complete ? 'Out' : '';
      push([p.played ? r.place : '', r.name, r.fought, r.w, r.d, r.l, r.ipp, r.points, st], r.tied ? 'tied' : r.qualified ? 'through' : 'row');
    });
    if (p.playoffNeeded) {
      var places = {};
      p.rows.filter(function (r) { return r.tied; }).forEach(function (r) { (places[r.place] = places[r.place] || []).push(r.name); });
      Object.keys(places).forEach(function (pl) {
        var nm = places[pl]; push([nm.slice(0, -1).join(', ') + ' and ' + nm[nm.length - 1] + ' are level for ' + ordinal(Number(pl)) + '. Use Shiai > Add play-off fights.'], 'alert');
      });
    } else if (p.complete) {
      var through = p.rows.filter(function (r) { return r.qualified; }).map(function (r) { return ordinal(r.place) + ' ' + r.name; });
      if (through.length) push(['Through: ' + through.join(', ')], 'note');
    }
    push([], 'gap');
  });
  return { rows: rows, styles: styles };
}

/* ===================== SHEET SIDE =====================
   Tabs:
     Competitions      - one column per competition (Kids, Teams, Juniors...) with its settings
     Entries           - one row per fighter: Competition, Name, Dojo, Grade, Pool, Team (team events only), Age (for your reference)
     Shinpan           - referees, for the dropdowns
     Fighting Spirit   - votes, per competition
     <Name> Fights     - made by "Generate draw"; scorers work here
     <Name> Standings  - kept up to date by the script
   Scorers only type marks, Decision and Done on a Fights tab. Everything else updates by itself.
======================================================== */

/* ---------- Which taikai ----------
   The sheet this script is bound to is the home taikai. Other taikai each live in their own
   spreadsheet, listed on the home sheet's Taikai tab. The admin app sets SS_ for one call at a time. */
var SS_ = null, TK_ = null;
function ss_() { return SS_ || SpreadsheetApp.getActive(); }
function home_() { return SpreadsheetApp.getActive(); }
function sid_(sh) { return SS_ ? SS_.getId() + ':' + sh.getSheetId() : sh.getSheetId(); }
// Document properties for the home sheet; for other taikai, script properties under that sheet's id.
function docProps_() {
  if (!SS_) return PropertiesService.getDocumentProperties();
  var p = PropertiesService.getScriptProperties(), pre = 'ss|' + SS_.getId() + '|';
  return {
    getProperty: function (k) { return p.getProperty(pre + k); },
    setProperty: function (k, v) { p.setProperty(pre + k, v); return this; },
    deleteProperty: function (k) { p.deleteProperty(pre + k); return this; },
  };
}

var TAB = { comps: 'Competitions', entries: 'Entries', shinpan: 'Shinpan', spirit: 'Fighting Spirit', board: 'Board', schedule: 'Schedule' };
// The day's timetable. Competition names link a slot to that competition: its Start time on the
// Competitions tab follows the slot, and the board marks the slot as on while it is being fought.
var SCHEDULE_DATE = '2026-11-29';
var SCHEDULE_DEFAULT = [
  ['09:30', 'Arrive', ''], ['10:00', 'Opening ceremony', ''], ['10:15', 'Warm up', ''], ['10:30', 'Kids shiai', 'Kids'],
  ['11:30', 'Team shiai', 'Teams'], ['12:30', 'Junior champs', 'Juniors'], ['13:45', 'Closing ceremony', ''],
];
var COMP_SETTINGS = [
  ['Type', 'type', 'Individual', 'Individual or Team'],
  ['Format', 'format', 'Standard', 'Standard, Shadow pool (trials men) or Ghost matches (trials ladies)'],
  ['Courts (shiaijo)', 'courts', 1, ''],
  ['Pool size', 'poolSize', 3, 'Only used for entries with no pool'],
  ['Qualify per pool', 'qualify', 2, '0 = no knockout'],
  ['Points for a win', 'winPts', 3, ''],
  ['Points for a draw', 'drawPts', 2, ''],
  ['Points per ippon', 'ipponPts', 1, ''],
  ['Fights per team match', 'teamSize', 3, 'Team events only. A daihyosen is added after these.'],
  ['Show fighting spirit on web app', 'showSpirit', 'No', 'Yes or No'],
  ['Fighting spirit votes per shinpan', 'spiritVotes', 2, 'How many votes each shinpan gives'],
  ['Fighting spirit awards', 'spiritAwards', 1, 'How many fighting spirit awards are given'],
  ['Encho minutes', 'enchoMin', '', 'Blank = until someone scores'],
  ['Hantei after encho', 'hantei', 'No', 'Yes or No. Knockout and play-off fights only.'],
];
var MARKS = ['M', 'K', 'D', 'T', 'H', '∆'];
// Timing lives on the Competitions tab only (the web app never shows it).
var TIMING_SETTINGS = [
  ['Minutes per fight before semi-finals', 3, 'Pool fights, play-offs and quarter-finals. In team events, per fight.'],
  ['Minutes per fight from semi-finals', 5, 'Semi-finals and final'],
  ['Start time', '', 'Type a time like 9:00 to get a finish time'],
];
var TIMING_ROWS = ['Time estimate', 'Fights before semi-finals', 'Fights from semi-finals', 'Estimated time', 'Estimated finish'];
var MAX_COMPS = 8;

// Column layout of a Fights tab. Team tabs have an extra Bout column after Court.
function layout_(type) {
  var t = type === 'team' ? 1 : 0;
  // Laid out like the original score sheets: Red, Red's marks, Forfeit, White's marks, Forfeit, White,
  // Fight complete, Result. Five mark boxes a side.
  var L = { team: !!t, nm: 5, order: 1, code: 2, stage: 3, court: 4, bout: t ? 5 : 0, red: 5 + t, rm: 6 + t, rF: 11 + t, wm: 12 + t, wF: 17 + t, white: 18 + t, done: 19 + t, winner: 20 + t, shinpan: 21 + t, rIpp: 24 + t, wIpp: 25 + t, pool: 26 + t, redFrom: 27 + t, whiteFrom: 28 + t, hantei: 29 + t, encho: 30 + t };
  L.n = 30 + t;
  L.panel = L.n + 2; // pool tables start here, after one empty column
  L.headers = ['#', 'Fight', 'Stage', 'Court'].concat(t ? ['Position'] : [], ['Red', '', '', '', '', '', 'Forfeit', '', '', '', '', '', 'Forfeit', 'White', 'Fight complete', 'Result', 'Shushin', 'Fukushin', 'Fukushin', 'Red ippon', 'White ippon', 'Pool', 'Red from', 'White from', 'Hantei', 'Encho']);
  return L;
}
function colLetter_(n) { var s = ''; while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }

function onOpen() {
  var ui = SpreadsheetApp.getUi();
  var draw = ui.createMenu('Generate draw');
  var comps = [];
  try { comps = readComps_(); } catch (e) {}
  orderTabs_();
  boardOrderOnce_();
  comps.slice(0, MAX_COMPS).forEach(function (c, i) { draw.addItem(c.name, 'drawComp' + (i + 1)); });
  if (!comps.length) draw.addItem('Add competitions on the Competitions tab first', 'setupSheets');
  ui.createMenu('Shiai')
    .addSubMenu(draw)
    .addItem('Add play-off fights', 'addPlayoffs')
    .addItem('Redo shinpan rotation from the next fight', 'rotateShinpanMenu')
    .addItem('Refresh standings', 'refreshNow')
    .addItem('Update public board', 'refreshBoard')
    .addSeparator()
    .addItem('Set up sheets', 'setupSheets')
    .addItem('Set up schedule', 'setupScheduleMenu')
    .addItem('Tidy Fights formatting', 'formatAllMenu')
    .addToUi();
}
function drawComp1() { generateDraw_(0); } function drawComp2() { generateDraw_(1); } function drawComp3() { generateDraw_(2); } function drawComp4() { generateDraw_(3); }
function drawComp5() { generateDraw_(4); } function drawComp6() { generateDraw_(5); } function drawComp7() { generateDraw_(6); } function drawComp8() { generateDraw_(7); }

// Runs for every edit by a person.
function onEdit(e) {
  try {
    var name = e && e.range ? e.range.getSheet().getName() : '';
    if (name === TAB.board) return;
    var comps = readComps_();
    var hit = comps.filter(function (c) { return fightsTab_(c) === name; })[0];
    if (hit) refreshComp_(hit);
    else if ([TAB.entries, TAB.comps, TAB.spirit].indexOf(name) >= 0) comps.forEach(refreshComp_);
    publishBoard_();
  } catch (err) { /* never block a scorer's edit */ }
}

function refreshNow() { readComps_().forEach(refreshComp_); publishBoard_(); ss_().toast('Standings and knockout names updated.'); }
function formatAllMenu() { readComps_().forEach(function (c) { var sh = sheet_(fightsTab_(c)); if (sh) formatFights_(sh, c); }); ss_().toast('Fights tabs tidied.'); }

function sheet_(name) { return ss_().getSheetByName(name); }
function fightsTab_(c) { return c.name + ' Fights'; }
// Keeps each competition's Fights and Standings tabs in the same order as the Competitions tab
// (Kids, Teams, Juniors). Does nothing when they are already in order.
function orderTabs_() {
  try {
    var ss = ss_();
    if (typeof ss.moveActiveSheet !== 'function') return;
    var want = [];
    readComps_().forEach(function (c) { [fightsTab_(c), standingsTab_(c)].forEach(function (n) { var t = ss.getSheetByName(n); if (t) want.push(t); }); });
    if (want.length < 2) return;
    var idx = want.map(function (t) { return t.getIndex(); });
    var slots = idx.slice().sort(function (a, b) { return a - b; });
    if (idx.every(function (v, i) { return v === slots[i]; })) return;
    var active = ss.getActiveSheet();
    want.forEach(function (t, i) { ss.setActiveSheet(t); ss.moveActiveSheet(slots[i]); });
    if (active) ss.setActiveSheet(active);
  } catch (e) {}
}
function standingsTab_(c) { return c.name + ' Standings'; }

// A new Google Sheets tab has 26 columns; writing past them fails, so make room first.
function ensureCols_(sh, n) { if (sh.getMaxColumns() < n) sh.insertColumnsAfter(sh.getMaxColumns(), n - sh.getMaxColumns()); }
function makeTab_(name, headers, widths, minCols) {
  var ss = ss_();
  var sh = ss.getSheetByName(name);
  if (sh) ensureCols_(sh, Math.max(headers.length, minCols || 0));
  if (!sh) {
    sh = ss.insertSheet(name);
    ensureCols_(sh, Math.max(headers.length, minCols || 0));
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold').setBackground('#1f2a44').setFontColor('#ffffff');
    sh.setFrozenRows(1);
    (widths || []).forEach(function (w, i) { sh.setColumnWidth(i + 1, w); });
  }
  return sh;
}

function setupSheets() { setupSheets_(); onOpen(); }
// tpl (optional, for a new taikai): { event, comps: [{ name, values: { settingKey: value } }] }
function setupSheets_(tpl) {
  var ss = ss_();
  var c = ss.getSheetByName(TAB.comps);
  if (!c) {
    c = ss.insertSheet(TAB.comps, 0);
    var cs = tpl ? tpl.comps : [{ name: 'Kids' }, { name: 'Teams', values: { type: 'Team' } }, { name: 'Juniors' }];
    c.getRange(1, 1, 1, 2).setValues([['Event name', tpl ? tpl.event : 'Shiai']]).setFontWeight('bold');
    c.getRange(3, 1, 1, cs.length + 1).setValues([['Setting'].concat(cs.map(function (x) { return x.name; }))]).setFontWeight('bold').setBackground('#1f2a44').setFontColor('#ffffff');
    c.getRange(4, 1, COMP_SETTINGS.length, cs.length + 1).setValues(COMP_SETTINGS.map(function (r) {
      return [r[0]].concat(cs.map(function (x) { var v = (x.values || {})[r[1]]; return v == null ? r[2] : v; }));
    }));
    c.setColumnWidth(1, 240);
  }
  makeTab_(TAB.entries, ['Competition', 'Name', 'Dojo', 'Grade', 'Pool', 'Team', 'Age'], [120, 220, 160, 70, 60, 140, 50]);
  makeTab_(TAB.shinpan, ['Shinpan', 'Grade', 'Weight'], [220, 80, 70]);
  makeTab_(TAB.spirit, ['Competition', 'Shinpan', 'Vote 1', 'Vote 2'], [120, 220, 220, 220]);
  readComps_().forEach(function (comp) {
    var lay = layout_(comp.settings.type);
    var sh = makeTab_(fightsTab_(comp), lay.headers, null, lay.panel + 10);
    makeTab_(standingsTab_(comp), ['Pool', 'Place', comp.settings.type === 'team' ? 'Team' : 'Fighter', 'Dojo', 'Fought', 'Won', 'Drawn', 'Lost', 'Ippon', 'Points', 'Note'], [60, 60, 220, 200, 60, 60, 60, 60, 60, 60, 260]);
    formatFights_(sh, comp);
  });
  timingRows_();
  if (tpl) ensureSchedule_(tpl.date, tpl.schedule); else ensureSchedule_();
  orderTabs_();
}

// Adds the timing settings and the time estimate rows to the Competitions tab if they are missing,
// and (re)writes the estimate formulas for every competition column.
function timingRows_() {
  var sh = sheet_(TAB.comps);
  if (!sh) return;
  var v = sh.getDataRange().getValues();
  var h = -1;
  v.forEach(function (r, i) { if (h < 0 && String(r[0]).trim().toLowerCase() === 'setting') h = i; });
  if (h < 0) return;
  var cols = [], notes = 0;
  v[h].forEach(function (x, c) {
    var name = String(x).trim();
    if (!c || !name) return;
    if (/^notes?$/i.test(name)) notes = c + 1; else cols.push({ col: c + 1, name: name });
  });
  var labels = v.map(function (r) { return String(r[0]).trim().toLowerCase(); });
  var rowOf = function (label) { var i = labels.indexOf(label.toLowerCase()); return i < 0 ? 0 : i + 1; };
  var add = function (label, value, note, bold) {
    var r = sh.getLastRow() + 1;
    sh.getRange(r, 1).setValue(label).setFontWeight('bold');
    if (value !== null) cols.forEach(function (c) { sh.getRange(r, c.col).setValue(value); });
    if (note && notes) sh.getRange(r, notes).setValue(note).setFontColor('#777777');
    if (bold) sh.getRange(r, 1).setFontColor('#1f2a44');
    labels[r - 1] = label.toLowerCase();
    return r;
  };
  TIMING_SETTINGS.forEach(function (t) { if (!rowOf(t[0])) add(t[0], t[1], t[2]); });
  if (!rowOf(TIMING_ROWS[0])) { sh.getRange(sh.getLastRow() + 2, 1).setValue(TIMING_ROWS[0]).setFontWeight('bold').setFontSize(12); labels[sh.getLastRow() - 1] = TIMING_ROWS[0].toLowerCase(); }
  TIMING_ROWS.slice(1).forEach(function (t) { if (!rowOf(t)) add(t, null, ''); });
  var R = {
    type: rowOf('Type'), courts: rowOf('Courts (shiaijo)'), early: rowOf(TIMING_SETTINGS[0][0]), late: rowOf(TIMING_SETTINGS[1][0]), start: rowOf(TIMING_SETTINGS[2][0]),
    nEarly: rowOf(TIMING_ROWS[1]), nLate: rowOf(TIMING_ROWS[2]), time: rowOf(TIMING_ROWS[3]), finish: rowOf(TIMING_ROWS[4]),
  };
  var f = shiaiTimingFormulas;
  cols.forEach(function (c) {
    var L = colLetter_(c.col);
    var team = /^team/i.test(String(sh.getRange(R.type, c.col).getValue()));
    var fx = f(c.name + ' Fights', team, L, R);
    sh.getRange(R.nEarly, c.col).setFormula(fx.early);
    sh.getRange(R.nLate, c.col).setFormula(fx.late);
    sh.getRange(R.time, c.col).setFormula(fx.time).setNumberFormat('[h]:mm');
    sh.getRange(R.finish, c.col).setFormula(fx.finish).setNumberFormat('h:mm');
    sh.getRange(R.start, c.col).setNumberFormat('h:mm');
    [R.nEarly, R.nLate, R.time, R.finish].forEach(function (r) { sh.getRange(r, c.col).setBackground('#eef1f7').setHorizontalAlignment('center'); });
  });
  if (notes && cols.length) {
    sh.getRange(R.time, notes).setFormula('="All competitions one after another: "&TEXT(SUM(' + colLetter_(cols[0].col) + R.time + ':' + colLetter_(cols[cols.length - 1].col) + R.time + '),"[h]:mm")').setFontColor('#777777');
    sh.getRange(R.nEarly, notes).setValue('Counted from the Fights tab. Courts run side by side.').setFontColor('#777777');
  }
}

// Makes the Schedule tab if it is missing, and points each competition's Start time at its slot.
function ensureSchedule_(date, items) {
  var ss = ss_();
  var sh = ss.getSheetByName(TAB.schedule);
  if (sh && sh.getLastRow() > 0) return false;
  sh = sh || ss.insertSheet(TAB.schedule);
  items = items || SCHEDULE_DEFAULT;
  sh.getRange(1, 1, 30, 3).setNumberFormat('@');
  sh.getRange(1, 1, 1, 3).setValues([['Date', date || SCHEDULE_DATE, 'Shown on the board. Set the Arrive and Start times below; the competitions follow from Start by the estimates.']]);
  sh.getRange(1, 1).setFontWeight('bold'); sh.getRange(1, 3).setFontColor('#777777');
  sh.getRange(3, 1, 1, 3).setValues([['Time', 'What', 'Competition']]).setFontWeight('bold').setBackground('#1f2a44').setFontColor('#ffffff');
  if (items.length) sh.getRange(4, 1, items.length, 3).setValues(items);
  sh.setColumnWidth(1, 80); sh.setColumnWidth(2, 220); sh.setColumnWidth(3, 140);
  // Start time on the Competitions tab follows the Schedule.
  var c = sheet_(TAB.comps);
  if (c) {
    var v = c.getDataRange().getValues(), h = -1, sr = -1;
    v.forEach(function (r, i) { var k = String(r[0]).trim().toLowerCase(); if (h < 0 && k === 'setting') h = i; if (k === 'start time') sr = i; });
    if (h >= 0 && sr >= 0) v[h].forEach(function (x, col) {
      var name = String(x).trim();
      if (!col || !name || /^notes?$/i.test(name)) return;
      var L = colLetter_(col + 1);
      c.getRange(sr + 1, col + 1).setFormula('=IFERROR(TIMEVALUE(INDEX(Schedule!$A:$A,MATCH(' + L + '$' + (h + 1) + ',Schedule!$C:$C,0))),"")').setNumberFormat('h:mm');
    });
  }
  return true;
}
function readSchedule_() {
  var sh = sheet_(TAB.schedule);
  if (!sh || sh.getLastRow() < 4) return null;
  var tz = 'Africa/Johannesburg';
  try { tz = ss_().getSpreadsheetTimeZone() || tz; } catch (e) {}
  var fmt = function (v, f) { return v instanceof Date && typeof Utilities !== 'undefined' ? Utilities.formatDate(v, tz, f) : String(v == null ? '' : v).trim(); };
  var v = sh.getRange(1, 1, sh.getLastRow(), Math.max(4, Math.min(sh.getLastColumn(), 4))).getValues();
  var rows = [], start = 3, date = '', flow = false;
  v.forEach(function (r, i) {
    var k = String(r[0]).trim().toLowerCase();
    if (k === 'time') { start = i + 1; flow = /^minutes?$/i.test(String(r[3] || '').trim()); }
    if (k === 'date' && !date) date = fmt(r[1], 'yyyy-MM-dd');
  });
  for (var i = start; i < v.length; i++) {
    var t = fmt(v[i][0], 'HH:mm'), what = String(v[i][1] || '').trim(), comp = String(v[i][2] || '').trim(), m = v[i][3];
    if (/^\d:\d\d/.test(t)) t = '0' + t;
    if (!what && !comp) continue;
    rows.push({ time: t, what: what || comp, comp: comp, minutes: m === '' || m == null ? null : Number(m) || 0 });
  }
  var items = rows;
  try { items = flow ? scheduleFlow_(rows, tz, date) : scheduleTimes_(rows, tz, date); } catch (e) { items = rows.filter(function (r) { return r.time; }); }
  return items.length ? { date: date, tz: tz, items: items, plan: schedulePlan_(flow, rows, items) } : null;
}
// The list the admin schedule editor shows: [{ what, comp, minutes, time }] in order. time is a fixed
// start ('' = follows on from the item before). A sheet still in the old layout (an Arrive time, a
// Start time, competitions in Competitions tab order) is turned into the same list from its times.
function schedulePlan_(flow, rows, items) {
  var mins = function (t) { var m = String(t || '').match(/^(\d{1,2}):(\d\d)/); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
  var plan;
  if (flow) {
    plan = rows.map(function (r) { return { what: r.what, comp: r.comp, minutes: r.comp ? null : r.minutes || 0, time: r.time || '' }; });
  } else {
    plan = items.map(function (it, i) {
      var nx = items[i + 1], gap = nx && mins(nx.time) !== null && mins(it.time) !== null ? Math.max(0, mins(nx.time) - mins(it.time)) : 0;
      return { what: it.what, comp: it.comp || '', minutes: it.comp ? null : gap, time: i === 0 ? it.time : '' };
    });
  }
  // Every competition is on the list (missing ones at the end).
  readComps_().forEach(function (c) { if (!plan.some(function (p) { return shiaiKey(p.comp) === shiaiKey(c.name); })) plan.push({ what: c.name, comp: c.name, minutes: null, time: '' }); });
  return plan;
}
// Saves the schedule from the admin editor. items: [{ what, comp, minutes, time }] in order; the first
// needs a time. Each item starts when the one before ends (or at its own time, if later).
function adminSaveSchedule(items) {
  var norm = function (t) { t = String(t || '').trim(); if (!t) return ''; var m = t.match(/^(\d{1,2})[:h.](\d\d)$/); if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error('Type times like 9:00 ("' + t + '").'); return ('0' + m[1]).slice(-2) + ':' + m[2]; };
  var comps = readComps_();
  var rows = (items || []).filter(function (it) { return String(it.what || it.comp || '').trim(); }).map(function (it) {
    var comp = String(it.comp || '').trim();
    if (comp && !comps.some(function (c) { return shiaiKey(c.name) === shiaiKey(comp); })) comp = '';
    return [norm(it.time), String(it.what || comp).trim(), comp, comp ? '' : Math.max(0, Math.round(Number(it.minutes) || 0))];
  });
  if (!rows.length) throw new Error('The schedule is empty.');
  if (!rows[0][0]) throw new Error('Give the first item (' + rows[0][1] + ') a time: the day starts there.');
  var lock = LockService.getDocumentLock(); lock.waitLock(30000);
  try {
    ensureSchedule_(null, []);
    var sh = sheet_(TAB.schedule);
    var head = 3, v = sh.getRange(1, 1, Math.max(3, sh.getLastRow()), 1).getValues();
    v.forEach(function (r, i) { if (String(r[0]).trim().toLowerCase() === 'time') head = i + 1; });
    var old = Math.max(0, sh.getLastRow() - head);
    if (old) sh.getRange(head + 1, 1, old, 4).clearContent();
    sh.getRange(head, 1, 1, 4).setValues([['Time', 'What', 'Competition', 'Minutes']]).setFontWeight('bold').setBackground('#1f2a44').setFontColor('#ffffff');
    if (sh.getMaxRows() < head + rows.length) sh.insertRowsAfter(sh.getMaxRows(), head + rows.length - sh.getMaxRows());
    sh.getRange(head + 1, 1, rows.length, 4).setNumberFormat('@').setValues(rows.map(function (r) { return [r[0], r[1], r[2], String(r[3])]; }));
    sh.getRange(1, 3).setValue('Shown on the board. Edit in the admin app: each item starts when the one before ends (or at its Time, if later).');
  } finally { lock.releaseLock(); }
  // The order of competitions on the court can change, so shinpan who also fight are placed again.
  MEMO_ = null;
  if (playerShinpan_()) playerRotate_();
  return finish_();
}
// Schedule in the editor's layout: items in order, each starting when the one before ends, or at its own
// fixed time if that is later. Events last their Minutes; competitions last their fights times Minutes per
// fight (shared over courts), worked out again on the day as fights finish. Competitions sharing one court
// (shinpan who also fight) start together where the first of them is on the list.
function scheduleFlow_(rows, tz, date) {
  var mins = function (t) { var m = String(t || '').match(/^(\d{1,2}):(\d\d)/); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
  var hhmm = function (m) { m = Math.round(m) % 1440; return ('0' + Math.floor(m / 60)).slice(-2) + ':' + ('0' + (m % 60)).slice(-2); };
  var comps = readComps_(), raw = readCompSettingRows_(), entryRows = readEntryRows_();
  var d = new Date(), today = '', nowM = d.getHours() * 60 + d.getMinutes();
  if (typeof Utilities !== 'undefined') { try { today = Utilities.formatDate(d, tz, 'yyyy-MM-dd'); nowM = mins(Utilities.formatDate(d, tz, 'HH:mm')); } catch (e) {} }
  var live = !date || date === today;
  var length = function (comp) {
    var set = raw[comp.name] || {};
    var early = Number(set['Minutes per fight before semi-finals']) || 3, late = Number(set['Minutes per fight from semi-finals']) || 5;
    var courts = Math.max(1, Number(comp.settings.courts) || 1);
    return function (f) { var n = f.team ? Math.max(1, (f.bouts || []).filter(function (b) { return !b.extra; }).length) : 1; return n * (/^(SF|FINAL)/i.test(f.code || '') ? late : early) / courts; };
  };
  var endOf = function (start, list) {
    var left = 0, total = 0, any = false;
    list.forEach(function (x) { total += x.len; if (x.done) any = true; else left += x.len; });
    return live && any && nowM !== null ? Math.max(nowM, start) + left : start + total;
  };
  var compOf = function (n) { return comps.filter(function (c) { return shiaiKey(c.name) === shiaiKey(n); })[0]; };
  var list = rows.slice();
  comps.forEach(function (c) { if (!list.some(function (r) { return r.comp && shiaiKey(r.comp) === shiaiKey(c.name); })) list.push({ time: '', what: c.name, comp: c.name }); });
  var R = playerShinpan_() ? runPlan_() : null, inRun = {};
  if (R) R.comps.forEach(function (c, ci) { inRun[c.name] = ci; });
  var placed = {}, clock = null, out = [];
  list.forEach(function (r) {
    var fixed = mins(r.time), start = clock === null ? fixed : fixed === null ? clock : Math.max(clock, fixed);
    if (start === null) start = 0;
    var c = r.comp ? compOf(r.comp) : null;
    if (!c) {
      var m = Number(r.minutes) || 0;
      var ev = { time: hhmm(start), what: r.what, comp: '' };
      if (m) ev.end = hhmm(start + m);
      out.push(ev); clock = start + m; return;
    }
    var it = { time: hhmm(start), what: r.what || c.name, comp: c.name }, seq = null;
    if (c.name in inRun) {
      // Competitions taking turns on the court (next to each other on the list) all go here together.
      var ci0 = inRun[c.name], grp = (R.groups || [R.comps.map(function (x, k) { return k; })]).filter(function (g) { return g.indexOf(ci0) >= 0; })[0];
      if (placed[ci0]) return;
      var lens = R.comps.map(length);
      var gseq = R.order.filter(function (x) { return grp.indexOf(x[0]) >= 0; }).map(function (x) { var f = R.lists[x[0]][x[1]]; return { ci: x[0], len: lens[x[0]](f), done: f.done }; });
      var label = function (rc) { var lr = list.filter(function (y) { return y.comp && shiaiKey(y.comp) === shiaiKey(rc.name); })[0]; return (lr && lr.what) || rc.name; };
      grp.forEach(function (ci) {
        placed[ci] = true;
        var rc = R.comps[ci], n = -1;
        gseq.forEach(function (x, k) { if (x.ci === ci) n = k; });
        var sq = gseq.slice(0, n + 1), gi = { time: hhmm(start), what: label(rc), comp: rc.name };
        if (grp.length > 1) gi.shared = grp.filter(function (x) { return x !== ci; }).map(function (x) { return R.comps[x].name; });
        if (sq.length && sq.every(function (x) { return x.done; })) gi.finished = true; else if (sq.length) gi.end = hhmm(endOf(start, sq));
        out.push(gi);
      });
      clock = gseq.length ? endOf(start, gseq) : start;
      return;
    }
    var fights = sheet_(fightsTab_(c)) ? shiaiCompute(readRaw_(c, entryRows)).fights : [], len = length(c);
    seq = fights.map(function (f) { return { len: len(f), done: f.done }; });
    var e2 = endOf(start, seq);
    if (seq.length && seq.every(function (x) { return x.done; })) it.finished = true; else if (seq.length) it.end = hhmm(e2);
    out.push(it); clock = e2;
  });
  return out;
}
// The day's timetable worked out from the estimates. On the Schedule tab you type an Arrive time and a
// Start time (a row whose What is "Start"; without one, the first competition row's time is used). The
// competitions follow one after another from the start time, in the order of the Competitions tab:
// each starts when the one before is estimated to end, and lasts its fights times Minutes per fight
// (shared over its courts). On the day, once fights are done, a competition's end is worked out from now
// and the fights it has left. When shinpan also fight, those competitions share one court in one running
// order: they start together and each ends after every fight before its last one in that order.
// Other rows (Arrive, ceremonies) keep the time typed for them.
function scheduleTimes_(rows, tz, date) {
  var mins = function (t) { var m = String(t || '').match(/^(\d{1,2}):(\d\d)/); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
  var hhmm = function (m) { m = Math.round(m) % 1440; return ('0' + Math.floor(m / 60)).slice(-2) + ':' + ('0' + (m % 60)).slice(-2); };
  var comps = readComps_(), raw = readCompSettingRows_(), entryRows = readEntryRows_();
  var d = new Date(), today = '', nowM = d.getHours() * 60 + d.getMinutes();
  if (typeof Utilities !== 'undefined') { try { today = Utilities.formatDate(d, tz, 'yyyy-MM-dd'); nowM = mins(Utilities.formatDate(d, tz, 'HH:mm')); } catch (e) {} }
  var live = !date || date === today;
  var isStart = function (r) { return !r.comp && /^start/i.test(r.what); };
  var startRow = rows.filter(isStart)[0];
  var firstComp = rows.filter(function (r) { return r.comp && mins(r.time) !== null; })[0];
  var S = startRow && mins(startRow.time) !== null ? mins(startRow.time) : firstComp ? mins(firstComp.time) : null;
  var out = rows.filter(function (r) { return !r.comp && !isStart(r) && mins(r.time) !== null; });
  if (S === null) return out;
  var rowOf = {};
  rows.forEach(function (r) { if (r.comp) rowOf[shiaiKey(r.comp)] = r; });
  var length = function (comp) {
    var set = raw[comp.name] || {};
    var early = Number(set['Minutes per fight before semi-finals']) || 3, late = Number(set['Minutes per fight from semi-finals']) || 5;
    var courts = Math.max(1, Number(comp.settings.courts) || 1);
    return function (f) { var n = f.team ? Math.max(1, (f.bouts || []).filter(function (b) { return !b.extra; }).length) : 1; return n * (/^(SF|FINAL)/i.test(f.code || '') ? late : early) / courts; };
  };
  // Estimated end from a start and the fights [{len, done}] up to this competition's last one.
  var endOf = function (start, list) {
    var left = 0, total = 0, any = false;
    list.forEach(function (x) { total += x.len; if (x.done) any = true; else left += x.len; });
    return live && any ? Math.max(nowM, start) + left : start + total;
  };
  var item = function (c, start, end, list) {
    var r = rowOf[shiaiKey(c.name)] || {};
    var it = { time: hhmm(start), what: r.what || c.name, comp: c.name };
    if (c.name in inRun && R.comps.length > 1) it.shared = R.comps.filter(function (x) { return x.name !== c.name; }).map(function (x) { return x.name; });
    if (list.length && list.every(function (x) { return x.done; })) it.finished = true;
    else if (list.length) it.end = hhmm(end);
    return it;
  };
  var R = playerShinpan_() ? runPlan_() : null;
  var inRun = {};
  if (R) R.comps.forEach(function (c, ci) { inRun[c.name] = ci; });
  var clock = S, runDone = false;
  comps.forEach(function (c) {
    if (c.name in inRun) {
      if (runDone) return;
      runDone = true;
      // The competitions sharing the court start together.
      var lens = R.comps.map(length), from = clock, last = from;
      var seq = R.order.map(function (x) { var f = R.lists[x[0]][x[1]]; return { ci: x[0], len: lens[x[0]](f), done: f.done }; });
      R.comps.forEach(function (rc, ci) {
        var n = -1; seq.forEach(function (x, k) { if (x.ci === ci) n = k; });
        var list = seq.slice(0, n + 1), end = list.length ? endOf(from, list) : from;
        out.push(item(rc, from, end, list));
        last = Math.max(last, end);
      });
      clock = last;
      return;
    }
    var fights = sheet_(fightsTab_(c)) ? shiaiCompute(readRaw_(c, entryRows)).fights : [];
    var len = length(c), list = fights.map(function (f) { return { len: len(f), done: f.done }; });
    var end = endOf(clock, list);
    out.push(item(c, clock, end, list));
    clock = end;
  });
  // Rows typed after the competitions (a closing ceremony) follow the last estimated end.
  var lastComp = -1; rows.forEach(function (r, i) { if (r.comp) lastComp = i; });
  out.forEach(function (it) { if (!it.comp && lastComp >= 0 && rows.indexOf(it) > lastComp) it.time = hhmm(clock); });
  out.sort(function (a, b) { return mins(a.time) - mins(b.time); });
  return out;
}
function readEvent_() {
  var sh = sheet_(TAB.comps);
  return sh ? String(sh.getRange(1, 2).getValue() || '').trim() : '';
}

// Competitions tab: the row starting "Setting" names the competitions; rows below hold settings.
/* Read memo: only switched on during read-only phases (building the reply and the board), so a
   save never sees stale rows. */
var MEMO_ = null;
function memo_(key, fn) {
  if (!MEMO_) return fn();
  if (!(key in MEMO_)) MEMO_[key] = fn();
  return MEMO_[key];
}
function reading_(fn) {
  var was = MEMO_; MEMO_ = MEMO_ || {};
  try { return fn(); } finally { MEMO_ = was; }
}

function readComps_() { return memo_('comps', readCompsNow_); }
function readCompsNow_() {
  var sh = sheet_(TAB.comps);
  if (!sh || sh.getLastRow() < 2) return [];
  var v = sh.getRange(1, 1, sh.getLastRow(), Math.max(2, sh.getLastColumn())).getValues();
  var h = -1;
  v.forEach(function (r, i) { if (h < 0 && String(r[0]).trim().toLowerCase() === 'setting') h = i; });
  if (h < 0) return [];
  var keyOf = {};
  COMP_SETTINGS.forEach(function (r) { keyOf[r[0].toLowerCase()] = r[1]; });
  keyOf['bouts per team match'] = 'teamSize';
  // Kendo says fight, not bout: rename the old label on the sheet the first time it is seen.
  for (var b = h + 1; b < v.length; b++) if (/^bouts per team match$/i.test(String(v[b][0]).trim())) { sh.getRange(b + 1, 1).setValue('Fights per team match'); v[b][0] = 'Fights per team match'; }
  // The day runs Kids, Teams, Juniors: move Teams before Juniors once on a sheet set up the old way.
  var props = docProps_();
  if (!props.getProperty('order|kids-teams-juniors')) {
    var names = v[h].map(function (x) { return String(x).trim().toLowerCase(); });
    var jc = names.indexOf('juniors'), tc = names.indexOf('teams');
    props.setProperty('order|kids-teams-juniors', '1');
    if (jc > 0 && tc > jc && typeof sh.moveColumns === 'function') {
      try {
        var col = colLetter_(tc + 1);
        sh.moveColumns(sh.getRange(col + ':' + col), jc + 1);
        v = sh.getRange(1, 1, sh.getLastRow(), Math.max(2, sh.getLastColumn())).getValues();
        timingRows_();
      } catch (e) {}
    }
  }
  var comps = [];
  for (var c = 1; c < v[h].length; c++) {
    var name = String(v[h][c]).trim();
    if (!name || /^notes?$/i.test(name)) continue;
    var s = { title: name };
    for (var i = h + 1; i < v.length; i++) { var k = keyOf[String(v[i][0]).trim().toLowerCase()]; if (k) s[k] = v[i][c]; }
    s = Object.assign(shiaiSettings(s), { showSpirit: s.showSpirit });
    comps.push({ name: name, settings: s });
  }
  return comps;
}

function readEntryRows_() { return memo_('entries', readEntryRowsNow_); }
function readEntryRowsNow_() {
  var sh = sheet_(TAB.entries);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 6).getValues();
}

// Entrants for a competition: fighters, or teams built from their members' rows.
function entrants_(comp, rows) {
  rows = rows || readEntryRows_();
  var mine = rows.filter(function (r) { return shiaiKey(r[0]) === shiaiKey(comp.name) && String(r[1]).trim(); });
  if (comp.settings.type !== 'team') return mine.map(function (r) { return { name: r[1], dojo: r[2], grade: r[3], pool: r[4] }; });
  var teams = {}, order = [];
  mine.forEach(function (r) {
    var t = shiaiClean(r[5]); if (!t) return;
    var k = shiaiKey(t);
    if (!teams[k]) { teams[k] = { name: t, dojos: [], pool: '', members: [] }; order.push(k); }
    teams[k].members.push(shiaiClean(r[1]));
    if (shiaiClean(r[2]) && teams[k].dojos.indexOf(shiaiClean(r[2])) < 0) teams[k].dojos.push(shiaiClean(r[2]));
    if (!teams[k].pool && shiaiClean(r[4])) teams[k].pool = shiaiClean(r[4]);
  });
  return order.map(function (k) { var t = teams[k]; return { name: t.name, dojo: t.dojos.join(', '), pool: t.pool, members: t.members }; });
}

function readFightRows_(comp) { return memo_('rows|' + comp.name, function () { return readFightRowsNow_(comp); }); }
function readFightRowsNow_(comp) {
  var sh = sheet_(fightsTab_(comp));
  var L = layout_(comp.settings.type);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, L.n).getValues();
}

function marksOf_(L, r) { return r.slice(L.rm - 1, L.rm - 1 + L.nm).concat(r.slice(L.wm - 1, L.wm - 1 + L.nm)); }
function hasMarks_(L, r) { return marksOf_(L, r).some(function (v) { return String(v).trim(); }); }
function isHead_(L, r) { return !L.team || String(r[L.bout - 1]).trim().toLowerCase() === 'team'; }

function decisionOfRow_(L, r) {
  var rf = r[L.rF - 1] === true, wf = r[L.wF - 1] === true, h = String(r[L.hantei - 1] || '').trim().toLowerCase();
  if (rf && wf) return 'Both forfeit';
  if (rf) return 'White wins by forfeit';
  if (wf) return 'Red wins by forfeit';
  if (h === 'red') return 'Red wins by hantei';
  if (h === 'white') return 'White wins by hantei';
  return '';
}

function rowToFight_(L) {
  return function (r, i) {
    return {
      order: i + 1, code: r[L.code - 1], stage: r[L.stage - 1], court: r[L.court - 1], bout: L.bout ? r[L.bout - 1] : '',
      red: r[L.red - 1], rm: r.slice(L.rm - 1, L.rm - 1 + L.nm), wm: r.slice(L.wm - 1, L.wm - 1 + L.nm), white: r[L.white - 1],
      // A ticked Forfeit means that side forfeits, so the other side wins (and the fight is over).
      decision: decisionOfRow_(L, r), row: i + 2,
      done: r[L.done - 1] === true || r[L.rF - 1] === true || r[L.wF - 1] === true, shinpan: r.slice(L.shinpan - 1, L.shinpan + 2),
      pool: r[L.pool - 1], redFrom: r[L.redFrom - 1], whiteFrom: r[L.whiteFrom - 1], encho: r[L.encho - 1] === true,
    };
  };
}

// A row on the Fighting Spirit tab with this in the Shinpan column holds winners picked by hand.
var SPIRIT_CHOSEN = 'Chosen winners';
function readSpiritChosen_(comp) {
  var sh = sheet_(TAB.spirit);
  if (!sh || sh.getLastRow() < 2) return [];
  var out = [];
  sh.getRange(2, 1, sh.getLastRow() - 1, Math.max(3, sh.getLastColumn())).getValues().forEach(function (r) {
    if (shiaiKey(r[0]) === shiaiKey(comp.name) && String(r[1]).trim() === SPIRIT_CHOSEN) r.slice(2).forEach(function (v) { if (String(v).trim()) out.push(String(v).trim()); });
  });
  return out;
}
function readSpirit_(comp) { return memo_('spirit|' + comp.name, function () { return readSpiritNow_(comp); }); }
function readSpiritNow_(comp) {
  var sh = sheet_(TAB.spirit);
  if (!sh || sh.getLastRow() < 2) return [];
  var out = [];
  sh.getRange(2, 1, sh.getLastRow() - 1, Math.max(3, sh.getLastColumn())).getValues().forEach(function (r) {
    if (shiaiKey(r[0]) !== shiaiKey(comp.name) || String(r[1]).trim() === SPIRIT_CHOSEN) return;
    r.slice(2).forEach(function (v) { if (String(v).trim()) out.push(v); });
  });
  return out;
}

// Trials ladies: ghost matches by round robin place. 1st v Men pool A 3rd, 2nd v Men pool B 3rd,
// 3rd v Men pool A 4th, 4th v Men pool B 4th. Names fill in as the pools finish.
var GHOST_PLACES = [1, 2, 3, 4];
var GHOST_MEN_PLACES = [3, 4];
function shadowComp_(comp) { return readComps_().filter(function (c) { return c.name !== comp.name && c.settings.format === 'shadow'; })[0] || null; }
function ghostPairs_(comp, entryRows) {
  if (comp.settings.format !== 'ghost') return [];
  var men = shadowComp_(comp);
  if (!men) throw new Error('Ghost matches need a competition with Format: Shadow pool (the men) for their opponents.');
  var sizes = {};
  entrants_(men, entryRows).forEach(function (e) { var p = shiaiClean(e.pool).toUpperCase(); if (p) sizes[p] = (sizes[p] || 0) + 1; });
  var letters = Object.keys(sizes).sort(), opp = [];
  GHOST_MEN_PLACES.forEach(function (pl) { letters.forEach(function (l) { if (sizes[l] >= pl) opp.push(men.name + '>' + l + pl); }); });
  if (!opp.length) throw new Error('Make the ' + men.name + ' draw first: the ghost matches are against the ' + men.name + "'s pool 3rd and 4th places.");
  return GHOST_PLACES.slice(0, opp.length).map(function (pl, i) { return [pl, opp[i]]; });
}
// Names from other competitions that this one's fights use: { 'men>A3': 'Name' } for every decided pool place.
function external_(comp, entryRows) {
  var out = {};
  if (comp.settings.format !== 'ghost') return out;
  readComps_().forEach(function (c) {
    if (c.name === comp.name || c.settings.format === 'ghost') return;
    shiaiCompute(readRaw_(c, entryRows)).pools.forEach(function (p) {
      if (!p.complete) return;
      p.rows.forEach(function (r) {
        if (r.tied || p.rows.filter(function (x) { return x.place === r.place; }).length > 1) return;
        out[shiaiKey(c.name) + '>' + p.pool + r.place] = r.name;
      });
    });
  });
  return out;
}
function readRaw_(comp, entryRows) { return memo_('raw|' + comp.name, function () { return readRawNow_(comp, entryRows); }); }
function readRawNow_(comp, entryRows) {
  var L = layout_(comp.settings.type);
  return { settings: comp.settings, fighters: entrants_(comp, entryRows), fights: readFightRows_(comp).map(rowToFight_(L)), spirit: readSpirit_(comp), spiritChosen: readSpiritChosen_(comp), external: external_(comp, entryRows) };
}

function blankRow_(L, f) {
  var r = new Array(L.n).fill('');
  r[L.order - 1] = f.order || ''; r[L.code - 1] = f.code; r[L.stage - 1] = f.stage || ''; r[L.court - 1] = f.court || '';
  if (L.bout) r[L.bout - 1] = f.bout || '';
  r[L.red - 1] = f.red || ''; r[L.white - 1] = f.white || ''; r[L.done - 1] = false; r[L.rF - 1] = false; r[L.wF - 1] = false;
  if (f.shinpan) for (var k = 0; k < 3; k++) r[L.shinpan - 1 + k] = f.shinpan[k] || '';
  r[L.pool - 1] = f.pool || ''; r[L.redFrom - 1] = f.redFrom || ''; r[L.whiteFrom - 1] = f.whiteFrom || '';
  return r;
}

function generateDraw_(idx) {
  var ui = SpreadsheetApp.getUi();
  var comp = readComps_()[idx];
  if (!comp) { ui.alert('That competition is no longer on the Competitions tab. Reload the sheet to refresh the menu.'); return; }
  var L = layout_(comp.settings.type);
  var entryRows = readEntryRows_();
  var entrants = entrants_(comp, entryRows);
  var what = L.team ? 'teams' : 'fighters';
  if (entrants.length < 2) { ui.alert('Add at least two ' + what + ' for ' + comp.name + ' on the Entries tab first (Competition column = "' + comp.name + '"' + (L.team ? ', with a Team name' : '') + ').'); return; }
  var existing = readFightRows_(comp);
  var started = existing.some(function (r) { return r[L.done - 1] === true || hasMarks_(L, r); });
  var msg = started
    ? comp.name + ' already has scores. A new draw replaces every ' + comp.name + ' fight and its scores. Continue?'
    : 'Make the ' + comp.name + ' draw for ' + entrants.length + ' ' + what + '? Any without a pool get one.';
  if (ui.alert('Generate draw: ' + comp.name, msg, ui.ButtonSet.OK_CANCEL) !== ui.Button.OK) return;
  var n = doDraw_(comp);
  publishBoard_();
  var sh = sheet_(fightsTab_(comp));
  sh.activate();
  ui.alert('Draw ready', comp.name + ': ' + n + (L.team ? ' team matches' : ' fights') + ' on the "' + fightsTab_(comp) + '" tab.', ui.ButtonSet.OK);
}

// With no record of the pool size used last time: the pools are stale when they don't match the
// number or size of pools a fresh draw would make (for example 2 pools of 3 after asking for 5).
function poolsStale_(entrants, settings) {
  var have = {};
  entrants.forEach(function (e) { if (shiaiClean(e.pool)) have[shiaiClean(e.pool).toUpperCase()] = (have[shiaiClean(e.pool).toUpperCase()] || 0) + 1; });
  var letters = Object.keys(have);
  if (!letters.length) return false;
  var fresh = {};
  shiaiAssignPools(entrants.map(function (e) { return Object.assign({}, e, { pool: '' }); }), settings.poolSize).forEach(function (f) { fresh[f.pool] = (fresh[f.pool] || 0) + 1; });
  var size = Math.max(2, Number(settings.poolSize) || 3);
  return Object.keys(fresh).length !== letters.length || letters.some(function (l) { return have[l] > size; });
}
// Makes a competition's draw from its Entries and writes the Fights tab. Returns the number of matches.
function doDraw_(comp) {
  if (!sheet_(fightsTab_(comp)) || !sheet_(standingsTab_(comp))) setupSheets_();
  var L = layout_(comp.settings.type);
  var entryRows = readEntryRows_();
  var entrants = entrants_(comp, entryRows);
  if (entrants.length < 2) throw new Error('Add at least two ' + (L.team ? 'teams' : 'fighters') + ' for ' + comp.name + ' first.');

  // Pools typed on the Entries tab are kept, unless the pool size changed since they were made:
  // then the draw makes fresh pools, however the setting was changed (admin app or the sheet).
  var props = docProps_(), sizeKey = 'poolSize|' + comp.name;
  var size = String(comp.settings.poolSize), was = props.getProperty(sizeKey);
  var stale = was !== null ? was !== size : poolsStale_(entrants, comp.settings);
  if (stale) {
    entrants = entrants.map(function (e) { return Object.assign({}, e, { pool: '' }); });
    entryRows = entryRows.map(function (r) { return shiaiKey(r[0]) === shiaiKey(comp.name) ? r.slice(0, 4).concat([''], r.slice(5)) : r; });
  }
  var draw = shiaiBuildDraw(entrants, comp.settings, { ghostPairs: ghostPairs_(comp, entryRows) });
  props.setProperty(sizeKey, size);
  // Write pools back to the Entries tab.
  var poolOf = {};
  draw.fighters.forEach(function (f) { poolOf[shiaiKey(f.name)] = f.pool; });
  var esh = sheet_(TAB.entries);
  esh.getRange(2, 5, entryRows.length, 1).setValues(entryRows.map(function (r) {
    if (shiaiKey(r[0]) !== shiaiKey(comp.name)) return [r[4]];
    var k = shiaiKey(L.team ? r[5] : r[1]);
    return [poolOf[k] || r[4]];
  }));

  var list = draw.fights;
  if (L.team) {
    var members = {};
    entrants.forEach(function (t) { members[shiaiKey(t.name)] = t.members; });
    list = shiaiTeamRows(draw.fights, comp.settings, members);
  }
  var rows = list.map(function (f) { return blankRow_(L, f); });
  rotateShinpanRows_(comp, L, rows, 0);
  var sh = sheet_(fightsTab_(comp));
  if (sh.getMaxRows() > 1) sh.getRange(2, 1, sh.getMaxRows() - 1, sh.getMaxColumns()).clear();
  CacheService.getScriptCache().remove('panel|' + sid_(sh) + '|' + L.panel);
  if (sh.getMaxRows() < rows.length + 1) sh.insertRowsAfter(sh.getMaxRows(), rows.length + 1 - sh.getMaxRows());
  sh.getRange(2, 1, rows.length, L.n).setValues(rows);
  formatFights_(sh, comp, rows);
  refreshComp_(comp);
  if (playerShinpan_()) playerRotate_();
  return draw.fights.length;
}

function addPlayoffs() {
  var ui = SpreadsheetApp.getUi();
  var added = doPlayoffs_();
  publishBoard_();
  if (!added) { ui.alert('No play-offs needed right now. A play-off is only added once a pool is finished and a tie decides a place.'); return; }
  ui.alert(added + (added === 1 ? ' play-off match added.' : ' play-off matches added.') + ' The winner takes the higher place.');
}

// Adds play-off fights for every finished pool with a deciding tie. Returns how many were added.
function doPlayoffs_() {
  var added = 0;
  var entryRows = readEntryRows_();
  readComps_().forEach(function (comp) {
    var L = layout_(comp.settings.type);
    var state = shiaiCompute(readRaw_(comp, entryRows));
    var sh = sheet_(fightsTab_(comp));
    if (!sh) return;
    var rows = readFightRows_(comp);
    var isHead = function (r) { return !L.team || String(r[L.bout - 1]).trim().toLowerCase() === 'team'; };
    var members = {};
    entrants_(comp, entryRows).forEach(function (t) { members[shiaiKey(t.name)] = t.members || []; });
    var changed = false;
    state.pools.forEach(function (p) {
      if (!p.playoffNeeded) return;
      var existing = rows.filter(function (r) { return isHead(r) && String(r[L.pool - 1]).toUpperCase() === p.pool && /-PO\d+$/i.test(r[L.code - 1]); }).length;
      var places = {};
      p.rows.filter(function (r) { return r.tied; }).forEach(function (r) { (places[r.place] = places[r.place] || []).push(r.name); });
      // Insert after the last row that belongs to this pool (for teams, after that match's bouts).
      var last = -1, court = 1;
      rows.forEach(function (r, i) { if (isHead(r) && String(r[L.pool - 1]).toUpperCase() === p.pool) { last = i; court = r[L.court - 1] || 1; } });
      while (L.team && last + 1 < rows.length && !isHead(rows[last + 1])) last++;
      var newRows = [];
      Object.keys(places).forEach(function (pl) {
        var names = places[pl];
        shiaiRoundRobin(names.length).forEach(function (pair) {
          existing++;
          var m = { code: p.pool + '-PO' + existing, stage: shiaiPoolName(p.pool) + ' play-off', court: court, red: names[pair[0] - 1], white: names[pair[1] - 1], pool: p.pool };
          newRows = newRows.concat((L.team ? shiaiTeamRows([m], comp.settings, members) : [m]).map(function (f) { return blankRow_(L, f); }));
          added++;
        });
      });
      if (!newRows.length) return;
      // One insert and three writes for the whole block. New rows take the formatting of the row above.
      sh.insertRowsAfter(last + 2, newRows.length);
      sh.getRange(last + 3, 1, newRows.length, L.n).setValues(newRows);
      var fx = fightFormulas_(L, newRows);
      sh.getRange(last + 3, L.rIpp, newRows.length, 2).setFormulasR1C1(fx.map(function (f) { return f ? [f[0], f[1]] : ['', '']; }));
      sh.getRange(last + 3, L.winner, newRows.length, 1).setFormulasR1C1(fx.map(function (f) { return [f ? f[2] : '']; }));
      Array.prototype.splice.apply(rows, [last + 1, 0].concat(newRows));
      changed = true;
    });
    if (changed) { rotateShinpan_(comp); refreshComp_(comp); }
  });
  return added;
}

// Adds a stage of fights to a competition: a pool, a knockout bracket or single fights.
// spec: { kind: 'pool' | 'bracket' | 'fights', stage: 'Shadow pool', code: 'TP' (pool letter, or code prefix),
//         names: [...] (pool / bracket entrants, best seed first), pairs: [[red, white], ...] (fights),
//         where: 'end' | 'beforeKo', court }
// A name can also be a source: A3 (pool A 3rd), W:SF1 / L:SF1 (winner / loser of a fight), TP1.
// Returns the number of fights added.
var SHIAI_SOURCE_RE = /^((W|L):.+|[A-Z]{1,2}\d{1,2})$/;
function stageFights_(comp, spec, taken) {
  var kind = spec.kind || (spec.pairs ? 'fights' : 'pool');
  var prefix = shiaiClean(spec.code).toUpperCase().replace(/[^A-Z0-9]/g, '') || 'X';
  var court = Number(spec.court) || 1;
  var side = function (v) { v = shiaiClean(v); return SHIAI_SOURCE_RE.test(v.toUpperCase()) ? { from: v.toUpperCase(), name: '' } : { from: '', name: v }; };
  var n = 0, code = function () { do { n++; } while (taken[prefix + '-' + n]); taken[prefix + '-' + n] = true; return prefix + '-' + n; };
  var names = (spec.names || []).map(shiaiClean).filter(Boolean);
  var out = [];
  if (kind === 'pool') {
    if (names.length < 2) throw new Error('A pool needs at least two fighters.');
    if (names.some(function (x) { return side(x).from; })) throw new Error('Pool fighters must be names. Add the pool once the fighters are known.');
    shiaiRoundRobin(names.length).forEach(function (pair) {
      out.push({ code: code(), stage: spec.stage || shiaiPoolName(prefix), court: court, red: names[pair[0] - 1], white: names[pair[1] - 1], pool: prefix });
    });
  } else if (kind === 'bracket') {
    if (names.length < 2) throw new Error('A knockout needs at least two fighters.');
    shiaiBracket(names, prefix === 'KO' ? '' : prefix, spec.stage || '').forEach(function (f) {
      var a = side(f.redFrom), b = side(f.whiteFrom);
      out.push({ code: f.code, stage: f.stage, court: court, red: a.name, white: b.name, redFrom: a.from, whiteFrom: b.from, pool: '' });
    });
  } else {
    (spec.pairs || []).forEach(function (pr) {
      var a = side(pr[0]), b = side(pr[1]);
      if (!(a.name || a.from) || !(b.name || b.from)) return;
      out.push({ code: code(), stage: spec.stage || 'Extra fight', court: court, red: a.name, white: b.name, redFrom: a.from, whiteFrom: b.from, pool: '' });
    });
  }
  out.forEach(function (f) {
    if (taken[f.code] && kind === 'bracket') throw new Error('There is already a fight ' + f.code + ' in ' + comp.name + '. Remove that stage first.');
    taken[f.code] = true;
    f.red = f.red || shiaiSourceLabel(f.redFrom); f.white = f.white || shiaiSourceLabel(f.whiteFrom);
  });
  return out;
}
function takenCodes_(comp) {
  var L = layout_(comp.settings.type), taken = {};
  readFightRowsNow_(comp).forEach(function (r) { var c = String(r[L.code - 1]).trim().toUpperCase(); if (c) taken[c] = true; });
  return taken;
}
// Writes new fights into the Fights tab: at the end, or before the knockout.
function insertFights_(comp, fights, where) {
  var L = layout_(comp.settings.type);
  var sh = sheet_(fightsTab_(comp));
  if (!sh) throw new Error('Make the draw for ' + comp.name + ' first.');
  if (!fights.length) throw new Error('No fights to add.');
  var rows = readFightRowsNow_(comp);
  var members = {};
  if (L.team) entrants_(comp).forEach(function (x) { members[shiaiKey(x.name)] = x.members || []; });
  var newRows = [];
  fights.forEach(function (m) { newRows = newRows.concat((L.team ? shiaiTeamRows([m], comp.settings, members) : [m]).map(function (f) { return blankRow_(L, f); })); });
  // Rows after the last filled one count as the end.
  var used = rows.length;
  while (used > 0 && !rows[used - 1].some(function (v) { return String(v).trim() && v !== false; })) used--;
  var at = used;
  if (where === 'beforeKo') {
    for (var i = 0; i < used; i++) if (isHead_(L, rows[i]) && String(rows[i][L.code - 1]).trim() && !String(rows[i][L.pool - 1]).trim()) { at = i; break; }
  }
  if (at < used) sh.insertRowsBefore(at + 2, newRows.length);
  else if (sh.getMaxRows() < at + 1 + newRows.length) sh.insertRowsAfter(sh.getMaxRows(), at + 1 + newRows.length - sh.getMaxRows());
  sh.getRange(at + 2, 1, newRows.length, L.n).setValues(newRows);
  var fx = fightFormulas_(L, newRows);
  sh.getRange(at + 2, L.rIpp, newRows.length, 2).setFormulasR1C1(fx.map(function (f) { return f ? [f[0], f[1]] : ['', '']; }));
  sh.getRange(at + 2, L.winner, newRows.length, 1).setFormulasR1C1(fx.map(function (f) { return [f ? f[2] : '']; }));
  formatFights_(sh, comp);
  rotateShinpan_(comp);
  refreshComp_(comp);
  return fights.length;
}
function addStage_(comp, spec) {
  return insertFights_(comp, stageFights_(comp, spec, takenCodes_(comp)), spec.where);
}

// Men's national team trials, once the pools are done (and any play-offs fought):
//   3rd places pool: the pool 3rd places fight a round robin; its winner goes to the shadow pool.
//   Shadow pool: the pool 2nds and that winner fight a knockout (semis, 3rd place, final).
//   Semi-finals: the pool winners and the shadow pool winner, then 3rd place and final.
// With different numbers the same rules make byes; any stage can also be added by hand.
function trialsPlan_(comp) {
  var st = shiaiCompute(readRaw_(comp));
  var pools = st.pools.filter(function (p) { return p.pool !== SHIAI_THIRDS_POOL; });
  if (!pools.length) throw new Error('Make the draw for ' + comp.name + ' first.');
  var open = pools.filter(function (p) { return !p.complete; });
  if (open.length) throw new Error('Finish the pools first: ' + open.map(function (p) { return p.name; }).join(', ') + '.');
  var tied = pools.filter(function (p) { return p.playoffNeeded || p.rows.some(function (r) { return r.tied; }); });
  if (tied.length) throw new Error('Fight the play-offs first: ' + tied.map(function (p) { return p.name; }).join(', ') + '.');
  var at = function (p, place) { var r = p.rows.filter(function (x) { return x.place === place; }); return r.length === 1 ? r[0].name : ''; };
  var firsts = pools.map(function (p) { return at(p, 1); }).filter(Boolean);
  var seconds = pools.map(function (p) { return at(p, 2); }).filter(Boolean);
  var thirds = pools.map(function (p) { return at(p, 3); }).filter(Boolean);
  var stages = [];
  var tpWinner = '';
  if (thirds.length >= 2) { stages.push({ kind: 'pool', code: SHIAI_THIRDS_POOL, stage: '3rd places pool', names: thirds }); tpWinner = SHIAI_THIRDS_POOL + '1'; }
  else if (thirds.length === 1) tpWinner = thirds[0];
  var shadow = seconds.concat(tpWinner ? [tpWinner] : []);
  var wildcard = '';
  if (shadow.length >= 2) { stages.push({ kind: 'bracket', code: 'SH', stage: 'Shadow pool', names: shadow }); wildcard = 'W:SH-FINAL'; }
  else if (shadow.length === 1) wildcard = shadow[0];
  var main = firsts.concat(wildcard ? [wildcard] : []);
  if (main.length >= 2) stages.push({ kind: 'bracket', code: 'KO', stage: '', names: main });
  return stages;
}
function adminTrialsStages(compName, go) {
  var comp = compByName_(compName);
  var lock = LockService.getDocumentLock(); lock.waitLock(20000);
  var stages, n = 0;
  try {
    stages = reading_(function () { return trialsPlan_(comp); });
    if (go) {
      var taken = takenCodes_(comp), fights = [];
      stages.forEach(function (s) { fights = fights.concat(stageFights_(comp, s, taken)); });
      n = insertFights_(comp, fights, 'end');
    }
  } finally { lock.releaseLock(); }
  if (!go) return JSON.stringify({ plan: stages });
  var out = JSON.parse(finish_()); out.added = n;
  return JSON.stringify(out);
}
// Removes every fight of one stage (by its Stage name), as long as none of them has a score.
// Pool fights from the draw can't be removed this way. Returns how many fights went.
function removeStage_(comp, stage) {
  var L = layout_(comp.settings.type);
  var sh = sheet_(fightsTab_(comp));
  if (!sh) return 0;
  if (/^Pool [A-Z]{1,2}$/.test(stage)) throw new Error(stage + ' is part of the draw. Make a new draw to change it.');
  var rows = readFightRowsNow_(comp), del = [], inStage = false;
  rows.forEach(function (r, i) {
    if (isHead_(L, r)) inStage = shiaiClean(r[L.stage - 1]) === stage;
    if (!inStage) return;
    if (r[L.done - 1] === true || hasMarks_(L, r)) throw new Error('Fight ' + (r[L.code - 1] || '') + ' in ' + stage + ' has scores. Clear them first.');
    del.push(i);
  });
  for (var k = del.length - 1; k >= 0; k--) sh.deleteRow(del[k] + 2);
  if (del.length) { rotateShinpan_(comp); refreshComp_(comp); }
  return del.length;
}
function adminAddStage(compName, spec) {
  var lock = LockService.getDocumentLock(); lock.waitLock(20000);
  var n = 0;
  try { n = addStage_(compByName_(compName), spec || {}); } finally { lock.releaseLock(); }
  var out = JSON.parse(finish_()); out.added = n;
  return JSON.stringify(out);
}
function adminRemoveStage(compName, prefix) {
  var lock = LockService.getDocumentLock(); lock.waitLock(20000);
  var n = 0;
  try { n = removeStage_(compByName_(compName), shiaiClean(prefix)); } finally { lock.releaseLock(); }
  var out = JSON.parse(finish_()); out.removed = n;
  return JSON.stringify(out);
}

// Pool editor in the admin app: the competition's fights in their new order, and fighters' new pools.
// edit.fights: every fight, in order: { code, red, white, stage, pool, court }. A code already on the tab
// keeps its row (scores, shinpan); its names change only if it has no score and isn't fed from another
// fight. A new code is a new fight. Codes left out are removed (only if they have no score).
// edit.pools: { name: pool letter } for fighters whose pool changed. Individual competitions only.
function adminEditFights(compName, edit) {
  var comp = compByName_(compName);
  var L = layout_(comp.settings.type);
  if (L.team) throw new Error('The pool editor is for individual competitions only.');
  edit = edit || {};
  var lock = LockService.getDocumentLock(); lock.waitLock(30000);
  try {
    var sh = sheet_(fightsTab_(comp));
    if (!sh) throw new Error('Make the draw for ' + comp.name + ' first.');
    var rows = readFightRowsNow_(comp).filter(function (r) { return String(r[L.code - 1]).trim(); });
    var byCode = {};
    rows.forEach(function (r) { byCode[String(r[L.code - 1]).trim().toUpperCase()] = r; });
    var scored = function (r) { return r[L.done - 1] === true || r[L.rF - 1] === true || r[L.wF - 1] === true || hasMarks_(L, r); };
    var seen = {}, out = [];
    (edit.fights || []).forEach(function (f) {
      var code = shiaiClean(f.code).toUpperCase();
      if (!code) throw new Error('Every fight needs a code.');
      if (seen[code]) throw new Error('Fight ' + code + ' is in the list twice.');
      seen[code] = true;
      var red = shiaiClean(f.red), white = shiaiClean(f.white);
      var r = byCode[code];
      if (r) {
        r = r.slice();
        var fed = String(r[L.redFrom - 1]).trim() || String(r[L.whiteFrom - 1]).trim();
        var changed = ('red' in f && red !== shiaiClean(r[L.red - 1])) || ('white' in f && white !== shiaiClean(r[L.white - 1]));
        if (changed) {
          if (scored(r)) throw new Error('Fight ' + code + ' has scores, so its fighters can\'t change. Clear them first.');
          if (fed) throw new Error('Fight ' + code + ' takes its fighters from other results, so they can\'t be changed here.');
          r[L.red - 1] = red; r[L.white - 1] = white;
        }
        if (f.pool != null && !fed) r[L.pool - 1] = shiaiClean(f.pool).toUpperCase();
        if (f.stage != null && f.pool) r[L.stage - 1] = shiaiClean(f.stage);
      } else {
        if (!red || !white) throw new Error('New fight ' + code + ' needs two fighters.');
        r = blankRow_(L, { code: code, stage: shiaiClean(f.stage), court: f.court || 1, red: red, white: white, pool: shiaiClean(f.pool).toUpperCase() });
      }
      if (shiaiClean(r[L.red - 1]) && shiaiKey(r[L.red - 1]) === shiaiKey(r[L.white - 1])) throw new Error('Fight ' + code + ' has ' + shiaiClean(r[L.red - 1]) + ' fighting themselves.');
      out.push(r);
    });
    rows.forEach(function (r) {
      var code = String(r[L.code - 1]).trim().toUpperCase();
      if (!seen[code] && scored(r)) throw new Error('Fight ' + code + ' has scores, so it can\'t be removed. Clear them first.');
    });
    if (!out.length) throw new Error('No fights left.');
    // Pools on the Entries tab.
    var moves = {};
    Object.keys(edit.pools || {}).forEach(function (n) { moves[shiaiKey(n)] = shiaiClean(edit.pools[n]).toUpperCase(); });
    if (Object.keys(moves).length) {
      var entryRows = readEntryRows_();
      sheet_(TAB.entries).getRange(2, 5, entryRows.length, 1).setValues(entryRows.map(function (r) {
        return [shiaiKey(r[0]) === shiaiKey(comp.name) && shiaiKey(r[1]) in moves ? moves[shiaiKey(r[1])] : r[4]];
      }));
    }
    var max = sh.getMaxRows();
    if (max > 1) sh.getRange(2, 1, max - 1, L.n).clearContent();
    if (max < out.length + 1) sh.insertRowsAfter(max, out.length + 1 - max);
    sh.getRange(2, 1, out.length, L.n).setValues(out);
    CacheService.getScriptCache().remove('panel|' + sid_(sh) + '|' + L.panel);
    formatFights_(sh, comp, out);
    if (MEMO_) Object.keys(MEMO_).forEach(function (k) { delete MEMO_[k]; });
    refreshComp_(comp);
    if (comp.settings.format === 'shadow') readComps_().forEach(function (c) { if (c.settings.format === 'ghost') refreshComp_(c); });
    if (readShinpanList_().length) rotateShinpan_(comp);
  } finally { lock.releaseLock(); }
  return finish_();
}

/* ---------- Shinpan rotation ----------
   The Shinpan tab lists the referees in rotation order. Three referee each match; every two matches one
   steps out and the next on the list steps in. The rotation carries on from one competition to the next
   in the order of the Competitions tab. Names can be changed by hand on any match; they are only
   rewritten by Generate draw or by Shiai > Redo shinpan rotation from the next fight. */
function readShinpan_() { return readShinpanList_().map(function (p) { return p.name; }); }
// Shinpan tab: Shinpan, Grade, then one tick column per competition. A shinpan with no ticks at all
// (or a sheet with no competition columns yet) can referee every competition.
function readShinpanList_() { return memo_('shinpanList', readShinpanListNow_); }
function readShinpanListNow_() {
  var sh = sheet_(TAB.shinpan);
  if (!sh || sh.getLastRow() < 2) return [];
  var w = Math.max(2, sh.getLastColumn());
  var v = sh.getRange(1, 1, sh.getLastRow(), w).getValues();
  var head = v[0].map(function (h) { return String(h).trim(); });
  var gradeCol = head.map(function (h) { return h.toLowerCase(); }).indexOf('grade');
  var weightCol = head.map(function (h) { return h.toLowerCase(); }).indexOf('weight');
  var compCols = {};
  readComps_().forEach(function (c) { var i = head.indexOf(c.name); if (i > 0) compCols[c.name] = i; });
  var yes = function (x) { return x === true || /^(true|yes|y|x|✓|✔)$/i.test(String(x).trim()); };
  return v.slice(1).map(function (r) {
    var name = shiaiClean(r[0]);
    if (!name) return null;
    var comps = {}, any = false;
    Object.keys(compCols).forEach(function (n) { comps[n] = yes(r[compCols[n]]); if (comps[n]) any = true; });
    if (!any) readComps_().forEach(function (c) { comps[c.name] = true; });
    return { name: name, grade: gradeCol > 0 ? String(r[gradeCol] == null ? '' : r[gradeCol]).trim() : '', weight: weightCol > 0 ? Number(r[weightCol]) || 0 : 0, comps: comps };
  }).filter(Boolean);
}
function shinpanFor_(comp) { return readShinpanList_().filter(function (p) { return p.comps[comp.name]; }); }
// Fills the shinpan cells of match rows from match number `from` (0-based) on, using the
// competition's own shinpan list and grades (see shiaiShinpanPlan).
function rotateShinpanRows_(comp, L, rows, from, hist) {
  var people = shinpanFor_(comp);
  if (!people.length) return;
  var idxs = [], matches = [];
  rows.forEach(function (r, i) {
    if (!isHead_(L, r) || !String(r[L.code - 1]).trim()) return;
    idxs.push(i); matches.push({ code: r[L.code - 1], court: r[L.court - 1] });
  });
  var plan = shiaiShinpanPlan(matches, people, comp.settings.courts, hist || shinpanHistoryBefore_(comp));
  idxs.forEach(function (i, j) { if (j >= from) for (var k = 0; k < 3; k++) rows[i][L.shinpan - 1 + k] = plan[j][k]; });
}
// Who had the semi-finals and final in this competition's rows, added to `hist`.
function shinpanHistoryAdd_(hist, L, rows) {
  var matches = [], plan = [];
  rows.forEach(function (r) {
    if (!isHead_(L, r) || !String(r[L.code - 1]).trim()) return;
    matches.push({ code: r[L.code - 1] });
    plan.push([0, 1, 2].map(function (k) { return shiaiClean(r[L.shinpan - 1 + k]); }));
  });
  return shiaiShinpanHistory(hist, matches, plan);
}
// Semi-final and final shinpan of the competitions run before this one (so the sets vary).
function shinpanHistoryBefore_(comp) {
  var hist = {};
  try {
    var comps = readComps_();
    for (var i = 0; i < comps.length && comps[i].name !== comp.name; i++) {
      if (sheet_(fightsTab_(comps[i]))) shinpanHistoryAdd_(hist, layout_(comps[i].settings.type), readFightRows_(comps[i]));
    }
  } catch (e) {}
  return hist;
}
function rotateShinpan_(comp) {
  if (playerShinpan_()) return playerRotate_();
  var L = layout_(comp.settings.type);
  var sh = sheet_(fightsTab_(comp));
  var rows = readFightRows_(comp);
  if (!sh || !rows.length) return 0;
  var heads = rows.filter(function (r) { return isHead_(L, r) && String(r[L.code - 1]).trim(); });
  var state = shiaiCompute(readRaw_(comp));
  var from = 0;
  while (from < state.fights.length && state.fights[from].done) from++;
  rotateShinpanRows_(comp, L, rows, from);
  sh.getRange(2, L.shinpan, rows.length, 3).setValues(rows.map(function (r) { return r.slice(L.shinpan - 1, L.shinpan + 2); }));
  return heads.length - from;
}
// Redo the rotation for every competition in one pass: one read and one write per Fights tab.
function rotateAll_(fromStart) {
  if (!readShinpanList_().length) return 0;
  if (playerShinpan_()) return playerRotate_(fromStart);
  var entryRows = readEntryRows_();
  var left = 0, hist = {};
  readComps_().forEach(function (comp) {
    var L = layout_(comp.settings.type);
    var sh = sheet_(fightsTab_(comp));
    var rows = sh ? readFightRowsNow_(comp) : [];
    var heads = rows.filter(function (r) { return isHead_(L, r) && String(r[L.code - 1]).trim(); }).length;
    if (rows.length) {
      var state = shiaiCompute({ settings: comp.settings, fighters: entrants_(comp, entryRows), fights: rows.map(rowToFight_(L)), spirit: [] });
      var from = 0;
      while (!fromStart && from < state.fights.length && state.fights[from].done) from++;
      rotateShinpanRows_(comp, L, rows, from, hist);
      sh.getRange(2, L.shinpan, rows.length, 3).setValues(rows.map(function (r) { return r.slice(L.shinpan - 1, L.shinpan + 2); }));
      left += heads - from;
      shinpanHistoryAdd_(hist, L, rows);
    }
  });
  return left;
}
/* ---------- Shinpan who also fight (trials) ----------
   On when someone on the Shinpan tab is also entered in a competition. All competitions then share one
   court in one running order (shiaiRunOrder), and each match gets the three highest-weighted shinpan who
   are free (shiaiPlayerShinpanPlan). It is redone for the fights still to come whenever a result is
   saved, so knockout names that fill in are taken into account. */
var RUN_MODE = 'alternate';
function playerShinpan_() {
  var names = {};
  readShinpanList_().forEach(function (p) { names[shiaiKey(p.name)] = true; });
  return readEntryRows_().some(function (r) { return names[shiaiKey(r[1])]; });
}
// Every competition's computed fights and the running order across them.
function runPlan_() {
  return reading_(function () {
    var entryRows = readEntryRows_();
    var comps = readComps_().filter(function (c) { return c.settings.type !== 'team' && sheet_(fightsTab_(c)); });
    var lists = comps.map(function (c) { return shiaiCompute(readRaw_(c, entryRows)).fights; });
    // Competitions run one after the other on the court, in schedule order.
    var groups = scheduleGroups_(comps.map(function (c) { return c.name; }));
    var order = [];
    groups.forEach(function (g) {
      shiaiRunOrder(g.map(function (ci) { return lists[ci]; }), RUN_MODE).forEach(function (x) { order.push([g[x[0]], x[1]]); });
    });
    // Ghost matches need the other competition's pool places (Men>A3): if that competition runs later,
    // its ghost matches move to just after that competition's pools.
    var ghosts = order.filter(function (x) { return lists[x[0]][x[1]].ghost; });
    ghosts.forEach(function (x) {
      var f = lists[x[0]][x[1]], src = /^(.+)>/.exec((f.white.from || '') + '') || /^(.+)>/.exec((f.red.from || '') + '');
      var oc = src ? comps.map(function (c) { return shiaiKey(c.name); }).indexOf(shiaiKey(src[1])) : -1;
      if (oc < 0) return;
      var lastPool = -1;
      order.forEach(function (y, k) { var g = lists[y[0]][y[1]]; if (y[0] === oc && g.pool && !g.ghost && !/^(W|L):/i.test((g.red.from || '') + '|' + (g.white.from || ''))) lastPool = k; });
      var at = order.indexOf(x);
      if (lastPool > at) { order.splice(at, 1); lastPool--; var k2 = lastPool + 1; while (k2 < order.length && order[k2][0] !== oc && lists[order[k2][0]][order[k2][1]].ghost) k2++; order.splice(k2, 0, x); }
    });
    return { comps: comps, lists: lists, order: order, groups: groups };
  });
}
// Competition indexes (into names) in the order they run on the court, one per group: the schedule's order
// (editor layout), else the Competitions tab order. Competitions never alternate.
function scheduleGroups_(names) {
  var all = names.map(function (n, i) { return i; }), one = all.map(function (i) { return [i]; });
  try {
    var sh = sheet_(TAB.schedule);
    if (!sh || sh.getLastRow() < 4) return one;
    var v = sh.getRange(1, 1, sh.getLastRow(), 4).getValues(), head = -1;
    v.forEach(function (r, i) { if (head < 0 && String(r[0]).trim().toLowerCase() === 'time' && /^minutes?$/i.test(String(r[3] || '').trim())) head = i; });
    if (head < 0) return one;
    var groups = [], seen = {};
    for (var i = head + 1; i < v.length; i++) {
      var what = String(v[i][1] || '').trim(), comp = String(v[i][2] || '').trim();
      if (!what && !comp) continue;
      var ci = comp ? names.map(shiaiKey).indexOf(shiaiKey(comp)) : -1;
      if (ci < 0) continue;
      if (seen[ci]) continue;
      seen[ci] = true;
      groups.push([ci]);
    }
    all.forEach(function (ci) { if (!seen[ci]) groups.push([ci]); });
    return groups.length ? groups : one;
  } catch (e) { return one; }
}
// Running number of each fight on the court: { comp: { fightOrder: n } }.
function runNumbers_() {
  if (!playerShinpan_()) return null;
  var R = runPlan_(), out = {};
  R.order.forEach(function (x, n) { var c = R.comps[x[0]].name; (out[c] = out[c] || {})[R.lists[x[0]][x[1]].order] = n + 1; });
  return out;
}
// Fills the shinpan of every fight not yet finished (or every fight), in running order. Returns how many.
function playerRotate_(fromStart) {
  var R = runPlan_();
  var people = readShinpanList_();
  var fights = R.order.map(function (x) { return R.lists[x[0]][x[1]]; });
  var matches = R.order.map(function (x, n) {
    var f = fights[n];
    return { comp: R.comps[x[0]].name, fighters: [f.red, f.white].filter(function (s) { return s && !s.pending && s.name; }).map(function (s) { return s.name; }) };
  });
  var plan = shiaiPlayerShinpanPlan(matches, people);
  var from = 0;
  while (!fromStart && from < fights.length && fights[from].done) from++;
  var byComp = {};
  R.order.forEach(function (x, n) { if (n >= from) (byComp[x[0]] = byComp[x[0]] || {})[x[1]] = plan[n]; });
  Object.keys(byComp).forEach(function (ci) {
    var comp = R.comps[ci], L = layout_(comp.settings.type), sh = sheet_(fightsTab_(comp));
    var rows = readFightRowsNow_(comp), j = -1;
    rows.forEach(function (r) {
      if (!isHead_(L, r) || !String(r[L.code - 1]).trim()) return;
      j++;
      var p = byComp[ci][j];
      if (p) for (var k = 0; k < 3; k++) r[L.shinpan - 1 + k] = p[k];
    });
    sh.getRange(2, L.shinpan, rows.length, 3).setValues(rows.map(function (r) { return r.slice(L.shinpan - 1, L.shinpan + 2); }));
  });
  return fights.length - from;
}
function rotateShinpanMenu() {
  var names = readShinpan_();
  if (names.length < 3) { SpreadsheetApp.getUi().alert('Put at least three shinpan on the Shinpan tab, with their grade.'); return; }
  var n = rotateAll_();
  publishBoard_();
  ss_().toast('Shinpan filled in for ' + n + ' matches still to fight.');
}

// The pool tables beside the fights, so the table can see who is through and when a play-off is needed.
function writePoolPanel_(sh, L, state) {
  var panel = shiaiPoolPanel(state);
  var cache = CacheService.getScriptCache();
  var key = 'panel|' + sid_(sh) + '|' + L.panel;
  var sig = JSON.stringify(panel);
  if (sig.length < 90000 && cache.get(key) === sig) return;
  var maxRows = sh.getMaxRows();
  var need = panel.rows.length + 1;
  if (maxRows < need) { sh.insertRowsAfter(maxRows, need - maxRows); maxRows = need; }
  if (sh.getMaxColumns() < L.panel + 8) sh.insertColumnsAfter(sh.getMaxColumns(), L.panel + 8 - sh.getMaxColumns());
  var first = !cache.get(key);
  if (first) {
    sh.getRange(1, L.panel - 1, maxRows, 10).clearContent().clearFormat().clearDataValidations();
    sh.getRange(1, L.panel, 1, 9).setValues([['POOLS (fills in by itself)', '', '', '', '', '', '', '', '']]).setFontWeight('bold').setBackground('#1f2a44').setFontColor('#ffffff');
    sh.setColumnWidth(L.panel - 1, 24);
    [50, 190, 55, 50, 55, 45, 50, 55, 110].forEach(function (w, i) { sh.setColumnWidth(L.panel + i, w); });
  } else if (maxRows > need) {
    sh.getRange(need + 1, L.panel, maxRows - need, 9).clearContent().clearFormat();
  }
  if (panel.rows.length) {
    var colours = { title: '#dde3ef', 'done-title': '#e2f1e8', 'alert-title': '#fde2c4', head: '#f4f5f8', tied: '#fff1d6', through: '#e9f6ee', alert: '#fde2c4' };
    var bold = { title: 1, 'done-title': 1, 'alert-title': 1, head: 1, alert: 1 };
    var nine = function (v) { return [v, v, v, v, v, v, v, v, v]; };
    var bg = panel.styles.map(function (st) { return nine(colours[st] || null); });
    var fw = panel.styles.map(function (st) { return nine(bold[st] ? 'bold' : 'normal'); });
    var fc = panel.styles.map(function (st) { return nine(st === 'alert' || st === 'alert-title' ? '#9a3412' : st === 'note' ? '#555555' : '#000000'); });
    sh.getRange(2, L.panel, panel.rows.length, 9).setValues(panel.rows).setBackgrounds(bg).setFontWeights(fw).setFontColors(fc).setVerticalAlignment('middle');
  }
  try { cache.put(key, sig, 21600); } catch (e) { /* too big to remember: it just rewrites next time */ }
}

// Recalculate one competition and write back: match numbers, knockout names, team results, Standings.
function refreshComp_(comp) {
  var lock = LockService.getDocumentLock();
  var got = lock.tryLock(8000);
  try {
    var L = layout_(comp.settings.type);
    var sh = sheet_(fightsTab_(comp));
    if (!sh) return;
    var rows = readFightRows_(comp);
    var state = shiaiCompute(readRaw_(comp));
    if (rows.length) {
      var byOrder = {};
      state.fights.forEach(function (f) { byOrder[f.order] = f; });
      var nums = [], red = [], white = [];
      var teamCols = { done: [], rIpp: [], wIpp: [], winner: [] };
      var match = 0, cur = null, k = 0;
      rows.forEach(function (r) {
        var head = !L.team || String(r[L.bout - 1]).trim().toLowerCase() === 'team';
        var filled = String(r[L.red - 1]).trim() || String(r[L.white - 1]).trim() || String(r[L.redFrom - 1]).trim();
        var f = null;
        if (head && filled) { match++; f = byOrder[match]; cur = f; k = 0; }
        nums.push([head && filled ? match : '']);
        if (L.team && !head) {
          // Knockout lineups: once a team is known, fill empty bout names with its members in order.
          var po = SHIAI_PLAYOFF_RE.test(String(r[L.bout - 1]).trim());
          var rn = r[L.red - 1], wn = r[L.white - 1];
          // Before the bout starts, a name that isn't in the team (empty, or left from an earlier result) is replaced.
          // Names are the order each team handed in. Before the bout starts, a name that isn't in the
          // team (left from an earlier result in a knockout slot) is cleared.
          var started = r[L.done - 1] === true || hasMarks_(L, r);
          var inTeam = function (n, side) { return !shiaiClean(n) || cur[side].members.some(function (m) { return shiaiKey(m) === shiaiKey(n); }); };
          if (cur && !started && !inTeam(rn, 'red')) rn = '';
          if (cur && !started && !inTeam(wn, 'white')) wn = '';
          red.push([rn]); white.push([wn]); k++;
        } else {
          red.push([f && r[L.redFrom - 1] ? f.red.label : r[L.red - 1]]);
          white.push([f && r[L.whiteFrom - 1] ? f.white.label : r[L.white - 1]]);
        }
        if (L.team) {
          if (head && f) {
            teamCols.done.push([f.done]);
            teamCols.rIpp.push([f.wins ? f.wins.red + ' won, ' + f.red.ippon + ' ipp, ' + f.scores.red + ' pts' : '']);
            teamCols.wIpp.push([f.wins ? f.wins.white + ' won, ' + f.white.ippon + ' ipp, ' + f.scores.white + ' pts' : '']);
            teamCols.winner.push([f.result === 'red' ? f.red.name : f.result === 'white' ? f.white.name : f.result === 'draw' ? 'Draw' : f.level ? 'Level: fight the daihyosen' : '']);
          } else {
            teamCols.done.push([r[L.done - 1]]); teamCols.rIpp.push([null]); teamCols.wIpp.push([null]); teamCols.winner.push([null]);
          }
        }
      });
      var same = function (col, vals) { return rows.every(function (r, i) { return String(r[col - 1]) === String(vals[i][0]); }); };
      if (!same(L.order, nums)) sh.getRange(2, L.order, rows.length, 1).setValues(nums);
      if (!same(L.red, red)) sh.getRange(2, L.red, rows.length, 1).setValues(red);
      if (!same(L.white, white)) sh.getRange(2, L.white, rows.length, 1).setValues(white);
      if (L.team) {
        // Only touch the Team rows, so the bout formulas stay in place.
        rows.forEach(function (r, i) {
          if (teamCols.winner[i][0] === null) return;
          if (r[L.done - 1] !== teamCols.done[i][0]) sh.getRange(i + 2, L.done).setValue(teamCols.done[i][0]);
          if (String(r[L.rIpp - 1]) !== String(teamCols.rIpp[i][0]) || String(r[L.wIpp - 1]) !== String(teamCols.wIpp[i][0])) sh.getRange(i + 2, L.rIpp, 1, 2).setValues([[teamCols.rIpp[i][0], teamCols.wIpp[i][0]]]);
          if (String(r[L.winner - 1]) !== String(teamCols.winner[i][0])) sh.getRange(i + 2, L.winner).setValue(teamCols.winner[i][0]);
        });
      }
    }
    writeStandings_(comp, state);
    writePoolPanel_(sh, L, state);
  } finally { if (got) lock.releaseLock(); }
}

function writeStandings_(comp, state) {
  var sh = sheet_(standingsTab_(comp));
  if (!sh) return;
  var out = [];
  state.pools.forEach(function (p) {
    p.rows.forEach(function (r) {
      var note = r.tied ? 'Tied: play-off needed' : r.qualified ? 'Through to knockout' : !p.complete ? p.played + ' of ' + p.total + ' done' : '';
      out.push([p.pool, r.place, r.name, (r.members && r.members.length ? r.members.join(', ') : r.dojo), r.fought, r.w, r.d, r.l, r.ipp, r.points, note]);
    });
  });
  var cache = CacheService.getScriptCache(), key = 'stand|' + sid_(sh);
  var sig = JSON.stringify([out, state.results || null, state.ranking || null]);
  if (sig.length < 90000 && cache.get(key) === sig) return;
  try { cache.put(key, sig, 21600); } catch (e) {}
  if (sh.getMaxRows() > 1) sh.getRange(2, 1, sh.getMaxRows() - 1, 11).clearContent();
  if (out.length) {
    if (sh.getMaxRows() < out.length + 1) sh.insertRowsAfter(sh.getMaxRows(), out.length + 1 - sh.getMaxRows());
    sh.getRange(2, 1, out.length, 11).setValues(out);
  }
  sh.getRange(1, 13, 8, 2).clearContent();
  if (state.results) {
    var r = state.results;
    var res = [['Results', ''], ['1st', r.first], ['2nd', r.second]].concat(r.thirds.map(function (t) { return ['3rd', t]; }));
    sh.getRange(1, 13, res.length, 2).setValues(res);
  }
  // Trials men: the full ranking beside the results.
  var rk = state.ranking || [];
  var rkRows = Math.min(sh.getMaxRows(), Math.max(rk.length + 1, 40));
  if (state.format === 'shadow' || sh.getRange(1, 16).getValue()) sh.getRange(1, 16, rkRows, 2).clearContent();
  if (rk.length) {
    if (sh.getMaxRows() < rk.length + 1) sh.insertRowsAfter(sh.getMaxRows(), rk.length + 1 - sh.getMaxRows());
    sh.getRange(1, 16, rk.length + 1, 2).setValues([['Ranking', '']].concat(rk.map(function (x) { return [x.place, x.name]; })));
  }
}

// R1C1 formulas for the Red ippon, White ippon and Result cells of each row (null for Team rows).
function fightFormulas_(L, vals) {
  var rc = function (c) { return 'RC' + c; };
  var ipp = function (own, opp) {
    var o = rc(own) + ':' + rc(own + L.nm - 1), x = rc(opp) + ':' + rc(opp + L.nm - 1);
    return 'SUMPRODUCT(COUNTIF(' + o + ',{"M","K","D","T"}))+MAX(COUNTIF(' + o + ',"H"),INT(COUNTIF(' + x + ',"∆")/2))';
  };
  // A forfeit credits the winner with two ippon; both forfeiting scores nothing.
  var credit = function (mine, theirs, expr) { return 'IF(' + rc(mine) + '=TRUE,0,IF(' + rc(theirs) + '=TRUE,' + SHIAI_DEFAULTS.forfeitIppon + ',' + expr + '))'; };
  var fR = '=IF(' + rc(L.red) + '&' + rc(L.white) + '="","",' + credit(L.rF, L.wF, ipp(L.rm, L.wm)) + ')';
  var fW = '=IF(' + rc(L.red) + '&' + rc(L.white) + '="","",' + credit(L.wF, L.rF, ipp(L.wm, L.rm)) + ')';
  var redName = L.team ? 'IF(' + rc(L.red) + '="","Red",' + rc(L.red) + ')' : rc(L.red);
  var whiteName = L.team ? 'IF(' + rc(L.white) + '="","White",' + rc(L.white) + ')' : rc(L.white);
  // Level knockout fights, pool play-offs and the daihyosen go to encho instead of a draw.
  var winF = function (mustWin) {
    return '=IF(AND(' + rc(L.rF) + '=TRUE,' + rc(L.wF) + '=TRUE),"Draw",IF(' + rc(L.rF) + '=TRUE,' + whiteName + ',IF(' + rc(L.wF) + '=TRUE,' + redName + ',IF(' + rc(L.done) + '<>TRUE,"",IF(' + rc(L.hantei) + '="Red",' + redName + ',IF(' + rc(L.hantei) + '="White",' + whiteName + ',IF(' + rc(L.rIpp) + '>' + rc(L.wIpp) + ',' + redName + ',IF(' + rc(L.wIpp) + '>' + rc(L.rIpp) + ',' + whiteName + ',' + (mustWin ? '"Level: encho"' : '"Draw"') + '))))))))';
  };
  if (L.team) {
    fR = '=IF(' + rc(L.bout) + '="","",' + credit(L.rF, L.wF, ipp(L.rm, L.wm)) + ')';
    fW = '=IF(' + rc(L.bout) + '="","",' + credit(L.wF, L.rF, ipp(L.wm, L.rm)) + ')';
  }
  return vals.map(function (r) {
    var head = L.team && String(r[L.bout - 1]).trim().toLowerCase() === 'team';
    var mustWin = L.team ? SHIAI_PLAYOFF_RE.test(String(r[L.bout - 1]).trim()) : ((!String(r[L.pool - 1]).trim() && !/^GH-/i.test(String(r[L.code - 1]))) || /-PO\d*$/i.test(String(r[L.code - 1])));
    return head ? null : [fR, fW, winF(mustWin)];
  });
}

function formatFights_(sh, comp, known) {
  if (!sh) return;
  var L = layout_(comp.settings.type);
  var A = function (c) { return colLetter_(c); };
  // Header, frozen panes and column widths only change with the layout: do them once per tab.
  var props = docProps_(), fmtKey = 'fmt|' + sh.getSheetId();
  var fmtSig = L.n + '|' + L.team + '|v3';
  if (props.getProperty(fmtKey) !== fmtSig) {
  sh.getRange(1, 1, 1, L.n).setValues([L.headers]).setFontWeight('bold').setBackground('#1f2a44').setFontColor('#ffffff').setHorizontalAlignment('center');
  sh.getRange(1, L.red, 1, L.nm + 2).setBackground('#c8102e');
  sh.getRange(1, L.wm, 1, L.nm + 2).setBackground('#ffffff').setFontColor('#1f2a44');
  sh.setFrozenRows(1);
  sh.setFrozenColumns(L.team ? 5 : 2);
  var widths = {};
  widths[L.order] = 40; widths[L.code] = 70; widths[L.stage] = 130; widths[L.court] = 50; if (L.bout) widths[L.bout] = 80;
  widths[L.red] = 200; widths[L.white] = 200; widths[L.rF] = 62; widths[L.wF] = 62; widths[L.done] = 70; widths[L.rIpp] = 95; widths[L.wIpp] = 95; widths[L.winner] = 200;
  widths[L.shinpan] = 150; widths[L.shinpan + 1] = 150; widths[L.shinpan + 2] = 150; widths[L.pool] = 45; widths[L.redFrom] = 80; widths[L.whiteFrom] = 80; widths[L.hantei] = 60; widths[L.encho] = 60;
  for (var c = 1; c <= L.n; c++) sh.setColumnWidth(c, widths[c] || 32);
  props.setProperty(fmtKey, fmtSig);
  }
  var n = Math.max(1, sh.getLastRow() - 1);
  sh.getRange(2, 1, n, L.n).setVerticalAlignment('middle');
  var markRule = SpreadsheetApp.newDataValidation().requireValueInList(MARKS, true).setAllowInvalid(false).setHelpText('M, K, D or T for ippon. H for a hansoku point, or just two ∆ on the other side.').build();
  [L.rm, L.wm].forEach(function (c) { sh.getRange(2, c, n, L.nm).setHorizontalAlignment('center').setFontWeight('bold').setDataValidation(markRule); });
  sh.getRange(2, L.rF, n, 1).insertCheckboxes(); sh.getRange(2, L.wF, n, 1).insertCheckboxes();
  sh.getRange(2, L.done, n, 1).insertCheckboxes();
  sh.getRange(2, L.encho, n, 1).insertCheckboxes();
  sh.getRange(2, L.hantei, n, 1).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(['Red', 'White'], true).setAllowInvalid(false).setHelpText('Only after encho, where the competition allows hantei.').build());
  var shinpan = sheet_(TAB.shinpan);
  if (shinpan) sh.getRange(2, L.shinpan, n, 3).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInRange(shinpan.getRange('A2:A'), true).setAllowInvalid(true).build());
  var entries = sheet_(TAB.entries);
  if (L.team && entries) {
    sh.getRange(2, L.red, n, 1).clearDataValidations(); sh.getRange(2, L.white, n, 1).clearDataValidations();
  }
  // Bout formulas. Team rows are left for the script, which writes the match result there.
  var vals = known && known.length === n ? known : sh.getRange(2, 1, n, L.n).getValues();
  var formulas = fightFormulas_(L, vals);
  // Two writes for the whole tab. Team rows get blanks here; refreshing writes their results.
  sh.getRange(2, L.rIpp, n, 2).setFormulasR1C1(formulas.map(function (f) { return f ? [f[0], f[1]] : ['', '']; }));
  sh.getRange(2, L.winner, n, 1).setFormulasR1C1(formulas.map(function (f) { return [f ? f[2] : '']; }));
  sh.getRange(2, L.rIpp, n, 2).setFontColor('#8a8f99').setHorizontalAlignment('center');
  sh.getRange(2, L.winner, n, 1).setFontColor('#1f2a44').setFontWeight('bold').setBackground('#eef1f7');
  sh.getRange(2, L.pool, n, 3).setFontColor('#8a8f99');
  sh.getRange(2, L.red, n, 1).setFontWeight('bold');
  sh.getRange(2, L.white, n, 1).setFontWeight('bold');

  var D = '$' + A(L.done), Cc = '$' + A(L.court), E = '$' + A(L.red), N = '$' + A(L.white), S = '$' + A(L.winner), B = L.bout ? '$' + A(L.bout) : '';
  var rules = [];
  var range = function (c, w) { return sh.getRange(2, c, n, w || 1); };
  if (L.team) {
    rules.push(SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=' + B + '2="Team"').setBackground('#dde3ef').setBold(true).setRanges([sh.getRange(2, 1, n, L.n)]).build());
    rules.push(SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=AND(' + B + '2="Team",' + D + '2<>TRUE,COUNTIFS(' + Cc + '$2:' + Cc + '2,' + Cc + '2,' + B + '$2:' + B + '2,"Team",' + D + '$2:' + D + '2,FALSE)=1)').setBackground('#fff4c2').setRanges([range(1, 5)]).build());
  } else {
    rules.push(SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=' + D + '2=TRUE').setFontColor('#9aa0aa').setRanges([range(1, 4)]).build());
    rules.push(SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=AND(' + D + '2<>TRUE,' + E + '2<>"",COUNTIFS(' + Cc + '$2:' + Cc + '2,' + Cc + '2,' + D + '$2:' + D + '2,FALSE)=1)').setBackground('#fff4c2').setRanges([range(1, 4)]).build());
  }
  rules.push(SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=AND(' + S + '2<>"",' + S + '2=' + E + '2)').setBackground('#f6c9cf').setRanges([range(L.red)]).build());
  rules.push(SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=AND(' + S + '2<>"",' + S + '2=' + N + '2)').setBackground('#dfe3ea').setRanges([range(L.white)]).build());
  rules.push(SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=OR(LEFT(' + E + '2,5)="Pool ",LEFT(' + E + '2,9)="Winner of")').setFontColor('#8a8f99').setItalic(true).setRanges([range(L.red)]).build());
  rules.push(SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=OR(LEFT(' + N + '2,5)="Pool ",LEFT(' + N + '2,9)="Winner of")').setFontColor('#8a8f99').setItalic(true).setRanges([range(L.white)]).build());
  rules.push(SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo('∆').setFontColor('#b45309').setRanges([range(L.rm, L.nm), range(L.wm, L.nm)]).build());
  rules.push(SpreadsheetApp.newConditionalFormatRule().whenCellNotEmpty().setBackground('#fbe3e6').setRanges([range(L.rm, L.nm)]).build());
  rules.push(SpreadsheetApp.newConditionalFormatRule().whenCellNotEmpty().setBackground('#eceff4').setRanges([range(L.wm, L.nm)]).build());
  sh.setConditionalFormatRules(rules);
}


/* ===================== ADMIN APP =====================
   The web app link opens the admin page, which scores fights and runs the day. Deploy it with
   "Who has access: Only myself" so only your Google account can open it. The sheet stays the
   record: you can still score in it directly.
====================================================== */
function compByName_(name) {
  var c = readComps_().filter(function (x) { return x.name === name; })[0];
  if (!c) throw new Error('No competition called ' + name + '.');
  return c;
}
// Raw settings as typed on the Competitions tab, by label, for the admin settings screen.
function readCompSettingRows_() {
  var sh = sheet_(TAB.comps);
  var v = sh.getDataRange().getValues();
  var h = -1;
  v.forEach(function (r, i) { if (h < 0 && String(r[0]).trim().toLowerCase() === 'setting') h = i; });
  var out = {};
  if (h < 0) return out;
  for (var c = 1; c < v[h].length; c++) {
    var name = String(v[h][c]).trim();
    if (!name || /^notes?$/i.test(name)) continue;
    var o = {};
    for (var i = h + 1; i < v.length; i++) {
      var label = String(v[i][0]).trim();
      if (!label) continue;
      var val = v[i][c];
      if (val instanceof Date) val = ('0' + val.getHours()).slice(-2) + ':' + ('0' + val.getMinutes()).slice(-2);
      o[label] = val;
    }
    out[name] = o;
  }
  return out;
}

function adminData_() {
  var entryRows = readEntryRows_();
  var esh = sheet_(TAB.entries);
  var entries = esh && esh.getLastRow() > 1 ? esh.getRange(2, 1, esh.getLastRow() - 1, 7).getValues() : [];
  var spiritSh = sheet_(TAB.spirit);
  var spirit = spiritSh && spiritSh.getLastRow() > 1 ? spiritSh.getRange(2, 1, spiritSh.getLastRow() - 1, Math.max(4, spiritSh.getLastColumn())).getValues() : [];
  var raw = readCompSettingRows_();
  return JSON.stringify({
    ok: true, event: readEvent_(), updated: new Date().toISOString(),
    taikai: TK_ ? TK_.slug : '', taikaiList: taikaiList_(), sheetUrl: ss_().getUrl(),
    warn: SETUP_WARN_, schedule: (function () { try { return readSchedule_(); } catch (e) { return { error: e.message }; } })(),
    shinpan: readShinpan_(),
    shinpanList: readShinpanList_(),
    run: runNumbers_(),
    entries: entries.filter(function (r) { return String(r[1]).trim(); }),
    spirit: spirit.filter(function (r) { return String(r[0]).trim(); }),
    comps: readComps_().map(function (c) {
      return { name: c.name, settings: c.settings, setting: raw[c.name] || {}, raw: readRaw_(c, entryRows) };
    }),
  });
}

function adminLoad() { boardOrderOnce_(); return reading_(adminData_); }
// After the switch to Kids, Teams, Juniors, republish the board once so it lists them in that order
// straight away instead of waiting for the next score.
function boardOrderOnce_() {
  try {
    var p = docProps_();
    var made = ensureSchedule_();
    if (p.getProperty('order|board') && !made) return;
    readComps_();
    publishBoard_();
    p.setProperty('order|board', '1');
  } catch (e) { SETUP_WARN_ = 'Could not add the Schedule tab: ' + e.message; }
}
var SETUP_WARN_ = '';
// Settings > Schedule in the admin app, and Shiai > Set up schedule in the sheet.
function adminSchedule() {
  var made = ensureSchedule_();
  publishBoard_();
  var sc = readSchedule_();
  return JSON.stringify({ made: made, items: sc ? sc.items.length : 0, date: sc ? sc.date : '' });
}
function setupScheduleMenu() {
  var r = JSON.parse(adminSchedule());
  ss_().toast(r.items ? 'Schedule: ' + r.items + ' slots on ' + r.date + '. The board shows it.' : 'The Schedule tab has no slots yet: fill in Time and What from row 4.');
}

// patch: { rm:[], wm:[], rF, wF, done, hantei:'Red'|'White'|'', shinpan:[3], red, white }
// One save from the admin app. Kept for older pages; new pages send batches to adminSaveMany.
function adminSave(compName, row, patch) {
  return adminSaveMany([{ comp: compName, row: row, patch: patch }]);
}

// A batch of score changes, applied in order under one lock, then one recalculation per competition.
// items: [{ comp, row, code, bout, patch: { rm:[], wm:[], rF, wF, done, hantei, shinpan:[3], red, white } }]
// code/bout identify the fight, so a change still lands on the right row if rows moved (play-offs).
function adminSaveMany(items) {
  var lock = LockService.getDocumentLock(); lock.waitLock(30000);
  var heavy = {}, comps = {};
  try {
    var cache = {};
    (items || []).forEach(function (it) {
      var comp = comps[it.comp] = comps[it.comp] || compByName_(it.comp);
      var L = layout_(comp.settings.type);
      var sh = sheet_(fightsTab_(comp));
      if (!sh) throw new Error('No fights for ' + it.comp + '.');
      var rows = cache[it.comp] = cache[it.comp] || readFightRowsNow_(comp);
      var row = findRow_(L, rows, it);
      if (!row) throw new Error('Fight ' + (it.code || it.row) + (it.bout ? ' ' + it.bout : '') + ' is no longer in ' + it.comp + '. Refresh the page.');
      var r = rows[row - 2], patch = it.patch || {};
      var set = function (col, val) { r[col - 1] = val; };
      var marks = function (col, list) { for (var k = 0; k < L.nm; k++) set(col + k, (list || [])[k] || ''); };
      if (patch.rm) marks(L.rm, patch.rm);
      if (patch.wm) marks(L.wm, patch.wm);
      if ('rF' in patch) set(L.rF, !!patch.rF);
      if ('wF' in patch) set(L.wF, !!patch.wF);
      if ('done' in patch) set(L.done, !!patch.done);
      if ('hantei' in patch) set(L.hantei, patch.hantei || '');
      if ('encho' in patch) set(L.encho, !!patch.encho);
      if (patch.shinpan) for (var k = 0; k < 3; k++) set(L.shinpan + k, patch.shinpan[k] || '');
      if (L.team && 'red' in patch) set(L.red, patch.red || '');
      if (L.team && 'white' in patch) set(L.white, patch.white || '');
      // Write only the typed cells, so the formulas in the row stay. Red to Fight complete has no formulas.
      var keys = Object.keys(patch);
      if (keys.some(function (k) { return k !== 'shinpan' && k !== 'hantei' && k !== 'encho'; })) sh.getRange(row, L.red, 1, L.done - L.red + 1).setValues([r.slice(L.red - 1, L.done)]);
      if (patch.shinpan) sh.getRange(row, L.shinpan, 1, 3).setValues([r.slice(L.shinpan - 1, L.shinpan + 2)]);
      if ('hantei' in patch || 'encho' in patch) sh.getRange(row, L.hantei, 1, 2).setValues([[r[L.hantei - 1], r[L.encho - 1]]]);
      // Shinpan names, and marks on an individual fight that isn't finished, don't change standings or the draw.
      var light = keys.every(function (k) { return k === 'shinpan' || k === 'encho' || ((k === 'rm' || k === 'wm') && !L.team); }) && r[L.done - 1] !== true;
      if (!light) heavy[it.comp] = true;
    });
  } finally { lock.releaseLock(); }
  Object.keys(heavy).forEach(function (n) { refreshComp_(comps[n]); });
  // Trials: the ladies' ghost matches show names from the men's pools, so refresh them too.
  if (Object.keys(heavy).some(function (n) { return comps[n].settings.format === 'shadow'; }))
    readComps_().forEach(function (c) { if (c.settings.format === 'ghost') refreshComp_(c); });
  // Shinpan who also fight: names that just filled in change who is free.
  if (Object.keys(heavy).length && playerShinpan_()) playerRotate_();
  return finish_();
}
// The sheet row for a change: the row it was made on, if that row still holds the same fight.
function findRow_(L, rows, it) {
  var same = function (r) { return (!it.code || String(r[L.code - 1]).trim() === String(it.code).trim()) && (!L.bout || !it.bout || String(r[L.bout - 1]).trim() === String(it.bout).trim()); };
  if (it.row >= 2 && rows[it.row - 2] && same(rows[it.row - 2])) return it.row;
  if (!it.code) return 0;
  for (var i = 0; i < rows.length; i++) if (same(rows[i])) return i + 2;
  return 0;
}

function adminDraw(compName) {
  doDraw_(compByName_(compName));
  return finish_();
}
function adminPlayoffs() {
  var n = doPlayoffs_();
  return JSON.stringify({ added: n, data: JSON.parse(finish_()) });
}
function adminRotate(fromStart) {
  var lock = LockService.getDocumentLock(); lock.waitLock(10000);
  var n = 0;
  try { n = rotateAll_(!!fromStart); } finally { lock.releaseLock(); }
  var out = JSON.parse(finish_());
  out.rotated = n;
  return JSON.stringify(out);
}
// Clears every score in one competition: marks, forfeits, hantei and Fight complete. Play-off fights
// are removed and the shinpan rotation is redone. The draw, names and entries stay.
function adminResetComp(compName) {
  var comp = compByName_(compName);
  var L = layout_(comp.settings.type);
  var sh = sheet_(fightsTab_(comp));
  if (!sh) throw new Error('No fights for ' + compName + ' yet.');
  var lock = LockService.getDocumentLock(); lock.waitLock(10000);
  try {
    var rows = readFightRowsNow_(comp);
    // Remove play-off fights (for teams, the whole match), bottom up so row numbers hold.
    var po = rows.map(function (r) { return /-PO\d+$/i.test(String(r[L.code - 1]).trim()); });
    for (var i = rows.length - 1; i >= 0; i--) if (po[i]) sh.deleteRow(i + 2);
    rows = rows.filter(function (_, i) { return !po[i]; });
    if (rows.length) {
      var block = rows.map(function (r) {
        var out = r.slice(L.red - 1, L.done);
        for (var k = 0; k < L.nm; k++) { out[L.rm - L.red + k] = ''; out[L.wm - L.red + k] = ''; }
        out[L.rF - L.red] = false; out[L.wF - L.red] = false; out[L.done - L.red] = false;
        return out;
      });
      sh.getRange(2, L.red, rows.length, block[0].length).setValues(block);
      sh.getRange(2, L.hantei, rows.length, 1).setValues(rows.map(function () { return ['']; }));
    }
    CacheService.getScriptCache().removeAll(['panel|' + sid_(sh) + '|' + L.panel]);
    rotateAll_();
  } finally { lock.releaseLock(); }
  refreshComp_(comp);
  return finish_();
}
// Wipes a competition completely: its entries (for Teams: every team and member), every fight and
// score, and its fighting spirit votes. The competition's settings stay.
function adminWipeComp(compName) {
  var comp = compByName_(compName);
  var L = layout_(comp.settings.type);
  var lock = LockService.getDocumentLock(); lock.waitLock(10000);
  try {
    var esh = sheet_(TAB.entries);
    if (esh && esh.getLastRow() > 1) {
      var all = esh.getRange(2, 1, esh.getLastRow() - 1, 7).getValues();
      var keep = all.filter(function (r) { return String(r[0]).trim() !== comp.name; });
      if (keep.length !== all.length) {
        esh.getRange(2, 1, all.length, 7).clearContent();
        if (keep.length) esh.getRange(2, 1, keep.length, 7).setValues(keep);
      }
    }
    var sh = sheet_(fightsTab_(comp));
    if (sh) {
      if (sh.getMaxRows() > 1) sh.getRange(2, 1, sh.getMaxRows() - 1, sh.getMaxColumns()).clear();
      if (sh.getMaxColumns() > L.n) sh.getRange(1, L.n + 1, 1, sh.getMaxColumns() - L.n).clear();
      CacheService.getScriptCache().remove('panel|' + sid_(sh) + '|' + L.panel);
    }
    var ssh = sheet_(TAB.spirit);
    if (ssh && ssh.getLastRow() > 1) {
      var sw = Math.max(4, ssh.getLastColumn()), sv = ssh.getRange(2, 1, ssh.getLastRow() - 1, sw).getValues();
      sv.forEach(function (r, i) { if (String(r[0]).trim() === comp.name && r.slice(2).some(function (x) { return String(x).trim(); })) ssh.getRange(i + 2, 3, 1, sw - 2).clearContent(); });
    }
    var pp = docProps_();
    if (typeof pp.deleteProperty === 'function') pp.deleteProperty('poolSize|' + comp.name);
  } finally { lock.releaseLock(); }
  refreshComp_(comp);
  return finish_();
}
// Clears a competition's pools and every fight (with their scores), keeping its entries, so the
// draw can be made again.
function adminClearDraw(compName) {
  var comp = compByName_(compName);
  var L = layout_(comp.settings.type);
  var lock = LockService.getDocumentLock(); lock.waitLock(10000);
  try {
    var sh = sheet_(fightsTab_(comp));
    if (sh) {
      if (sh.getMaxRows() > 1) sh.getRange(2, 1, sh.getMaxRows() - 1, sh.getMaxColumns()).clear();
      CacheService.getScriptCache().remove('panel|' + sid_(sh) + '|' + L.panel);
    }
    clearPools_(comp);
    var pp = docProps_();
    if (typeof pp.deleteProperty === 'function') pp.deleteProperty('poolSize|' + comp.name);
  } finally { lock.releaseLock(); }
  refreshComp_(comp);
  return finish_();
}
// rows: [[Competition, Name, Dojo, Grade, Pool, Team, Age]]
function adminSaveEntries(rows) {
  var sh = sheet_(TAB.entries);
  var lock = LockService.getDocumentLock(); lock.waitLock(10000);
  try {
    if (sh.getMaxRows() > 1) sh.getRange(2, 1, sh.getMaxRows() - 1, 7).clearContent();
    var clean = rows.filter(function (r) { return String(r[1] || '').trim(); }).map(function (r) { return [0, 1, 2, 3, 4, 5, 6].map(function (i) { return r[i] == null ? '' : r[i]; }); });
    if (clean.length) {
      if (sh.getMaxRows() < clean.length + 1) sh.insertRowsAfter(sh.getMaxRows(), clean.length + 1 - sh.getMaxRows());
      sh.getRange(2, 1, clean.length, 7).setValues(clean);
    }
  } finally { lock.releaseLock(); }
  readComps_().forEach(refreshComp_);
  return finish_();
}
// list: [{name, grade, comps: {Kids: true, ...}}] (plain names from older pages also work).
function adminSaveShinpan(list) {
  var sh = sheet_(TAB.shinpan);
  var comps = readComps_().map(function (c) { return c.name; });
  var rows = list.map(function (p) { return typeof p === 'string' ? { name: p, grade: '', comps: null } : p; })
    .filter(function (p) { return shiaiClean(p.name); })
    .map(function (p) { return [shiaiClean(p.name), String(p.grade || '').trim(), Number(p.weight) || 0].concat(comps.map(function (n) { return !p.comps || !!p.comps[n]; })); });
  var w = 3 + comps.length;
  var lock = LockService.getDocumentLock(); lock.waitLock(10000);
  try {
    if (sh.getMaxColumns() < w) sh.insertColumnsAfter(sh.getMaxColumns(), w - sh.getMaxColumns());
    var clearW = Math.max(w, sh.getLastColumn());
    if (sh.getMaxRows() > 1) sh.getRange(2, 1, sh.getMaxRows() - 1, clearW).clear();
    sh.getRange(1, 1, 1, w).setValues([['Shinpan', 'Grade', 'Weight'].concat(comps)]).setFontWeight('bold');
    if (rows.length) {
      if (sh.getMaxRows() < rows.length + 1) sh.insertRowsAfter(sh.getMaxRows(), rows.length + 1 - sh.getMaxRows());
      sh.getRange(2, 1, rows.length, w).setValues(rows);
      if (comps.length) sh.getRange(2, 4, rows.length, comps.length).insertCheckboxes();
    }
  } finally { lock.releaseLock(); }
  return reading_(adminData_);
}
// votes: [[shinpan, vote1, vote2]] for one competition
function adminSaveSpirit(compName, votes) {
  var sh = sheet_(TAB.spirit);
  var all = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, Math.max(4, sh.getLastColumn())).getValues() : [];
  var keep = all.filter(function (r) { return String(r[0]).trim() && (shiaiKey(r[0]) !== shiaiKey(compName) || String(r[1]).trim() === SPIRIT_CHOSEN); });
  var mine = votes.filter(function (v) { return String(v[0]).trim() !== SPIRIT_CHOSEN; }).map(function (v) { return [compName].concat(v.map(function (x) { return x || ''; })); });
  var w = Math.max(4, sh.getLastColumn());
  mine.forEach(function (r) { w = Math.max(w, r.length); });
  var out = keep.map(function (r) { return r.slice(); }).concat(mine).map(function (r) { while (r.length < w) r.push(''); return r.slice(0, w); });
  if (sh.getMaxColumns() < w) sh.insertColumnsAfter(sh.getMaxColumns(), w - sh.getMaxColumns());
  var head = ['Competition', 'Shinpan']; for (var k = 1; k <= w - 2; k++) head.push('Vote ' + k);
  sh.getRange(1, 1, 1, w).setValues([head]).setFontWeight('bold');
  if (sh.getMaxRows() > 1) sh.getRange(2, 1, sh.getMaxRows() - 1, w).clearContent();
  if (out.length) {
    if (sh.getMaxRows() < out.length + 1) sh.insertRowsAfter(sh.getMaxRows(), out.length + 1 - sh.getMaxRows());
    sh.getRange(2, 1, out.length, w).setValues(out);
  }
  return finish_();
}
// names: the fighting spirit winners picked by hand for one competition ([] = go back to the votes).
function adminSaveSpiritChosen(compName, names) {
  var sh = sheet_(TAB.spirit);
  var w = Math.max(4, sh.getLastColumn());
  var all = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, w).getValues() : [];
  var out = all.filter(function (r) { return String(r[0]).trim() && !(shiaiKey(r[0]) === shiaiKey(compName) && String(r[1]).trim() === SPIRIT_CHOSEN); });
  var picked = (names || []).map(shiaiClean).filter(Boolean);
  if (picked.length) out.push([compName, SPIRIT_CHOSEN].concat(picked));
  out.forEach(function (r) { w = Math.max(w, r.length); });
  out = out.map(function (r) { r = r.slice(); while (r.length < w) r.push(''); return r.slice(0, w); });
  if (sh.getMaxColumns() < w) sh.insertColumnsAfter(sh.getMaxColumns(), w - sh.getMaxColumns());
  if (sh.getMaxRows() > 1) sh.getRange(2, 1, sh.getMaxRows() - 1, w).clearContent();
  if (out.length) {
    if (sh.getMaxRows() < out.length + 1) sh.insertRowsAfter(sh.getMaxRows(), out.length + 1 - sh.getMaxRows());
    sh.getRange(2, 1, out.length, w).setValues(out);
  }
  return finish_();
}
// values: { 'Setting label': value } for one competition column
// redraw: 'pools' clears this competition's pools and makes a new draw, 'draw' makes a new draw
// keeping the pools, '' just saves.
function adminSaveSettings(compName, values, redraw) {
  var sh = sheet_(TAB.comps);
  var v = sh.getDataRange().getValues();
  var h = -1;
  v.forEach(function (r, i) { if (h < 0 && String(r[0]).trim().toLowerCase() === 'setting') h = i; });
  var col = v[h].map(function (x) { return String(x).trim(); }).indexOf(compName) + 1;
  if (h < 0 || col < 1) throw new Error('No column for ' + compName + ' on the Competitions tab.');
  Object.keys(values).forEach(function (label) {
    var found = false;
    for (var i = h + 1; i < v.length; i++) if (String(v[i][0]).trim() === label) { sh.getRange(i + 1, col).setValue(values[label]); found = true; }
    // A setting added since the sheet was made: add its row, with the default for the other competitions.
    var def = COMP_SETTINGS.filter(function (r) { return r[0] === label; })[0];
    if (!found && def) {
      var r = sh.getLastRow() + 1, row = v[h].map(function (x, c) { var n = String(x).trim(); return !c ? label : /^notes?$/i.test(n) ? def[3] : n ? def[2] : ''; });
      row[col - 1] = values[label];
      sh.getRange(r, 1, 1, row.length).setValues([row]);
      sh.getRange(r, 1).setFontWeight('bold');
      v.push(row);
    }
  });
  timingRows_();
  if (redraw) {
    var comp = compByName_(compName);
    if (redraw === 'pools') clearPools_(comp);
    doDraw_(comp);
  } else readComps_().forEach(refreshComp_);
  return finish_();
}
// Blanks the Pool column on the Entries tab for one competition, so the next draw makes fresh pools.
function clearPools_(comp) {
  var sh = sheet_(TAB.entries);
  var rows = readEntryRowsNow_();
  if (!rows.length) return;
  sh.getRange(2, 5, rows.length, 1).setValues(rows.map(function (r) { return [shiaiKey(r[0]) === shiaiKey(comp.name) ? '' : r[4]]; }));
}

/* ===================== PUBLIC BOARD =====================
   The board on GitHub Pages reads the Board tab straight from the sheet (share the sheet as
   "Anyone with the link: Viewer"). Every change writes the latest standings there as JSON,
   split over column A in pieces. Don't type in the Board tab.
========================================================== */
var BOARD_CHUNK = 20000;
function boardState_() {
  var entryRows = readEntryRows_();
  var comps = readComps_().map(function (c) { return Object.assign(shiaiCompute(readRaw_(c, entryRows)), { name: c.name }); });
  // A team's fighting order stays private until both teams' orders are in.
  comps.forEach(function (c) {
    c.fights.forEach(function (f) {
      if (f.team && f.orders && !f.orders.both) f.bouts.forEach(function (b) { b.red.name = ''; b.white.name = ''; });
      // The daihyosen shows once both teams have picked their fighter (or it has started).
      if (f.team) f.bouts = f.bouts.filter(function (b) { return !b.extra || b.done || b.red.marks.length || b.white.marks.length || (b.red.name && b.white.name); });
    });
  });
  return JSON.stringify({ ok: true, event: readEvent_(), updated: new Date().toISOString(), schedule: (function () { try { return readSchedule_(); } catch (e) { return null; } })(), competitions: comps });
}
// After a change: write the board and build the admin reply from a single read of the sheet.
function finish_() {
  return reading_(function () { publishBoard_(); return adminData_(); });
}
function publishBoard_() {
  try {
    // Every taikai's board goes on the home sheet (the one shared for the public board).
    var ss = home_(), tab = boardTab_();
    var sh = ss.getSheetByName(tab) || ss.insertSheet(tab);
    var json = boardState_();
    var rows = [['Used by the public board. Updated automatically: do not edit.']];
    for (var i = 0; i < json.length; i += BOARD_CHUNK) rows.push(['~' + json.slice(i, i + BOARD_CHUNK)]);
    var old = sh.getLastRow();
    if (old > rows.length) sh.getRange(rows.length + 1, 1, old - rows.length, 1).clearContent();
    sh.getRange(1, 1, rows.length, 1).setNumberFormat('@').setValues(rows);
  } catch (e) { /* never block scoring because of the board */ }
}
function refreshBoard() { publishBoard_(); ss_().toast('Public board updated.'); }

/* ===================== WEB APP =====================
   Deploy > New deployment > Web app. Execute as: Me. Who has access: Only myself.
   The /exec link opens the admin page.
==================================================== */
function doGet() {
  return HtmlService.createHtmlOutputFromFile('Admin')
    .setTitle('Shiai admin')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/* ===================== TAIKAI LIST =====================
   The home sheet's Taikai tab lists every taikai: Slug, Name, Date, Sheet ID, Board tab, Format.
   A blank Sheet ID is the home sheet itself. The slug is the taikai's address:
   admin /exec?t=<slug>, board ...github.io/taikai-time/?t=<slug>.
========================================================== */
var TAIKAI_TAB = 'Taikai';
var TAIKAI_HEAD = ['Slug', 'Name', 'Date', 'Sheet ID', 'Board tab', 'Format'];
function slug_(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'taikai'; }
function boardTab_() { return TK_ && !TK_.home && TK_.board ? TK_.board : TAB.board; }
function taikaiList_() {
  var h = home_(), sh = h.getSheetByName(TAIKAI_TAB);
  if (!sh) {
    var c = h.getSheetByName(TAB.comps), s = h.getSheetByName(TAB.schedule);
    var name = (c && String(c.getRange(1, 2).getValue() || '').trim()) || 'Shiai';
    var date = s ? s.getRange(1, 2).getDisplayValue() : '';
    sh = h.insertSheet(TAIKAI_TAB);
    sh.getRange(1, 1, 1, TAIKAI_HEAD.length).setValues([TAIKAI_HEAD]).setFontWeight('bold').setBackground('#1f2a44').setFontColor('#ffffff');
    sh.getRange(2, 1, 1, TAIKAI_HEAD.length).setNumberFormat('@').setValues([[slug_(name), name, date, '', TAB.board, 'Standard']]);
    sh.getRange(1, 8).setValue('The public board reads this list. The first row with no Sheet ID is this sheet.').setFontColor('#777777');
    sh.setColumnWidth(2, 240); sh.setColumnWidth(4, 340);
  }
  if (sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, TAIKAI_HEAD.length).getDisplayValues().filter(function (r) { return r[0].trim(); }).map(function (r) {
    return { slug: r[0].trim(), name: r[1].trim(), date: r[2].trim(), id: r[3].trim(), board: r[4].trim() || TAB.board, format: r[5].trim(), home: !r[3].trim() };
  });
}
// Points this call at one taikai's spreadsheet. A blank or unknown slug is the home sheet.
function openTaikai_(slug) {
  var list = taikaiList_();
  var t = list.filter(function (x) { return x.slug === slug; })[0] || list.filter(function (x) { return x.home; })[0] || null;
  if (slug && (!t || t.slug !== slug)) throw new Error('No taikai called ' + slug + '. Pick one from the list.');
  TK_ = t; SS_ = t && !t.home ? SpreadsheetApp.openById(t.id) : null;
  MEMO_ = null;
  return t;
}
// Every admin page call goes through here with the taikai's slug.
function adminFns_() {
  return {
    adminLoad: adminLoad, adminSave: adminSave, adminSaveMany: adminSaveMany, adminDraw: adminDraw, adminPlayoffs: adminPlayoffs,
    adminRotate: adminRotate, adminResetComp: adminResetComp, adminWipeComp: adminWipeComp, adminSaveEntries: adminSaveEntries,
    adminSaveShinpan: adminSaveShinpan, adminSaveSpirit: adminSaveSpirit, adminSaveSpiritChosen: adminSaveSpiritChosen,
    adminSaveSettings: adminSaveSettings, adminSchedule: adminSchedule, adminSaveSchedule: adminSaveSchedule, adminAddStage: adminAddStage, adminRemoveStage: adminRemoveStage, adminEditFights: adminEditFights, adminTrialsStages: adminTrialsStages, adminClearDraw: adminClearDraw,
  };
}
function adminCall(slug, fn, args) {
  var f = adminFns_()[fn];
  if (!f) throw new Error('Unknown action: ' + fn);
  try { openTaikai_(slug || ''); return f.apply(null, args || []); }
  finally { SS_ = null; TK_ = null; MEMO_ = null; }
}
function adminTaikaiList() { return JSON.stringify(taikaiList_()); }

var TAIKAI_FORMATS = {
  Standard: { comps: [{ name: 'Kids' }, { name: 'Teams', values: { type: 'Team' } }, { name: 'Juniors' }], schedule: SCHEDULE_DEFAULT },
  'National team trials': {
    comps: [{ name: 'Men', values: { format: 'Shadow pool', poolSize: 4, qualify: 4 } }, { name: 'Ladies', values: { format: 'Ghost matches', poolSize: 99, qualify: 0 } }],
    schedule: [['08:30', 'Arrive', ''], ['09:00', 'Start', '']],
  },
};
// opts: { name, date: 'yyyy-mm-dd', format: 'Standard' | 'National team trials' }
function adminCreateTaikai(opts) {
  opts = opts || {};
  var name = shiaiClean(opts.name);
  if (!name) throw new Error('Give the taikai a name.');
  var fmt = TAIKAI_FORMATS[opts.format] ? opts.format : 'Standard';
  var lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    var list = taikaiList_();
    var base = slug_(name), slug = base, n = 2;
    while (list.some(function (x) { return x.slug === slug; })) slug = base + '-' + n++;
    var ss = SpreadsheetApp.create(name);
    SS_ = ss; TK_ = { slug: slug, board: 'Board ' + slug, home: false };
    var tpl = TAIKAI_FORMATS[fmt];
    setupSheets_({ event: name, date: String(opts.date || ''), comps: tpl.comps, schedule: tpl.schedule });
    var first = ss.getSheets().filter(function (s) { return /^(Sheet|Blad|Feuille)\s*1$/i.test(s.getName()); })[0];
    if (first && ss.getSheets().length > 1) ss.deleteSheet(first);
    publishBoard_();
    var sh = home_().getSheetByName(TAIKAI_TAB);
    var row = sh.getLastRow() + 1;
    sh.getRange(row, 1, 1, TAIKAI_HEAD.length).setNumberFormat('@').setValues([[slug, name, String(opts.date || ''), ss.getId(), TK_.board, fmt]]);
  } finally { SS_ = null; TK_ = null; MEMO_ = null; lock.releaseLock(); }
  return JSON.stringify({ slug: slug, list: taikaiList_() });
}
