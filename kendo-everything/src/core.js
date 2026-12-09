// Generated from apps-script/Code.gs (SHIAI CORE) by scripts/extract-core.sh. Edit there, then re-run.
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


export {
  SHIAI_IPPON,
  SHIAI_DECISIONS,
  SHIAI_DEFAULTS,
  shiaiKey,
  shiaiClean,
  shiaiMark,
  SHIAI_MAX_IN_A_ROW,
  shiaiRoundRobin,
  shiaiPoolLetters,
  shiaiAssignPools,
  shiaiSeedOrder,
  shiaiRoundName,
  shiaiBuildKnockout,
  shiaiBracket,
  shiaiTrialsStages,
  shiaiBuildDraw,
  shiaiOrdinal,
  shiaiSourceLabel,
  shiaiPoints,
  shiaiSideMarks,
  shiaiShownMarks,
  shiaiPositions,
  SHIAI_PLAYOFF_BOUT,
  SHIAI_THIRDS_POOL,
  shiaiPoolName,
  SHIAI_PLAYOFF_RE,
  shiaiTeamRows,
  shiaiSettings,
  shiaiCompute,
  shiaiTimingFormulas,
  SHIAI_MATCHES_PER_ROTATION,
  shiaiShinpanFor,
  SHIAI_POOL_BLOCK,
  shiaiDan,
  shiaiShinpanPlan,
  SHIAI_PLAYER_GAP,
  shiaiPlayerShinpanPlan,
  shiaiRunOrder,
  shiaiShinpanHistory,
  SHIAI_PANEL_HEAD,
  shiaiPoolPanel,
};
