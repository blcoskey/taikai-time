// Kendo Everything page: public boards and the signed-in admin, in one script.
// All text from the server goes in with textContent (never innerHTML).
(function () {
  'use strict';
  var main = document.getElementById('main');
  var nav = document.getElementById('nav');
  var me = { signedIn: false };
  var timer = null;
  var RANK = { scorer: 1, organiser: 2, admin: 3 };
  var MARKS = ['', 'M', 'K', 'D', 'T', 'H', '∆'];
  var DECISIONS = ['', 'Red wins by forfeit', 'White wins by forfeit', 'Both forfeit', 'Red wins by hantei', 'White wins by hantei'];
  var FORMATS = [['standard', 'Pools then knockout'], ['shadow', 'Trials: shadow pool'], ['ghost', 'Trials: ghost matches']];

  // ---------- helpers ----------
  function h(tag, attrs) {
    var el = document.createElement(tag);
    var kids = Array.prototype.slice.call(arguments, 2);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked' || k === 'disabled' || k === 'selected') el[k] = !!v;
      else el.setAttribute(k, v === true ? '' : v);
    });
    kids.flat(3).forEach(function (c) { if (c != null && c !== false) el.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c))); });
    return el;
  }
  function show() { main.replaceChildren.apply(main, Array.prototype.slice.call(arguments).flat(2).filter(Boolean)); }
  function msg(text, kind) { return h('div', { class: 'msg ' + (kind || '') }, text); }
  function canDo(role) { return me.role && RANK[me.role] >= RANK[role]; }

  function call(method, url, body) {
    var opt = { method: method, headers: {}, credentials: 'same-origin' };
    if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    return fetch(url, opt).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) { var e = new Error(j.error || ('Error ' + r.status)); e.status = r.status; throw e; }
        return j;
      });
    });
  }
  function go(path) { history.pushState(null, '', path); route(); }
  document.addEventListener('click', function (ev) {
    var a = ev.target.closest && ev.target.closest('a[data-link]');
    if (a && !ev.metaKey && !ev.ctrlKey) { ev.preventDefault(); go(a.getAttribute('href')); }
  });
  window.addEventListener('popstate', route);
  function link(href, text, cls) { return h('a', { href: href, 'data-link': true, class: cls }, text); }
  function poll(fn) { clearInterval(timer); timer = setInterval(function () { if (!document.hidden) fn(); }, 15000); }

  function drawNav() {
    var items = [link('/', 'Events')];
    if (me.signedIn) {
      items.push(link('/admin', 'Admin'));
      items.push(h('span', { class: 'muted' }, me.email + ' · ' + (me.role || 'no access')));
      items.push(h('button', { onclick: function () { call('POST', '/auth/logout').then(function () { location.href = '/'; }); } }, 'Sign out'));
    } else {
      items.push(h('a', { href: '/auth/login?next=' + encodeURIComponent(location.pathname.indexOf('/admin') === 0 ? location.pathname : '/admin') }, 'Sign in'));
    }
    nav.replaceChildren.apply(nav, items);
  }

  // ---------- public ----------
  function listPage() {
    call('GET', '/api/events').then(function (j) {
      var evs = j.events;
      show(h('h1', {}, 'Events'),
        evs.length ? h('div', { class: 'list' }, evs.map(function (e) {
          return h('a', { class: 'card', href: '/e/' + e.slug, 'data-link': true },
            h('div', { class: 'row' }, h('strong', {}, e.name), h('span', { class: 'tag ' + e.status }, e.status), h('span', { class: 'tag' }, e.kind)),
            h('div', { class: 'muted' }, e.date || ''));
        })) : h('p', { class: 'muted' }, 'Nothing to show yet.'));
    }).catch(function (e) { show(msg(e.message, 'err')); });
  }

  var boardTab = {};
  function boardPage(slug) {
    function load() {
      call('GET', '/api/events/' + slug).then(function (j) {
        var e = j.event;
        var head = [h('h1', {}, e.name), h('p', { class: 'muted' }, [e.date, e.kind, e.status].filter(Boolean).join(' · '))];
        if (e.kind === 'shinsa') return show(head, shinsaTable(j.view));
        var comps = j.view.comps;
        if (!comps.length) return show(head, h('p', { class: 'muted' }, 'No competitions yet.'));
        var cur = boardTab[slug] || 0; if (cur >= comps.length) cur = 0;
        var tabs = h('div', { class: 'tabs' }, comps.map(function (c, i) {
          return h('button', { class: i === cur ? 'on' : '', onclick: function () { boardTab[slug] = i; load(); } }, c.name);
        }));
        show(head, tabs, compView(comps[cur]));
      }).catch(function (err) { show(msg(err.message, 'err')); });
    }
    load(); poll(load);
  }

  function sideName(s) {
    if (!s) return '';
    return s.pending || !s.name ? h('span', { class: 'pending' }, s.label || s.from || 'TBC') : s.name;
  }
  function fightRow(f, extra) {
    return h('div', { class: 'card fight' + (f.done ? ' done' : '') },
      h('span', { class: 'muted' }, f.code),
      h('span', { class: 'r' }, sideName(f.red)),
      h('span', { class: 'score' }, (f.red.marks || []).join(' ') + ' – ' + (f.white.marks || []).join(' '), f.decision ? h('div', { class: 'muted' }, f.decision) : null),
      h('span', { class: 'w' }, sideName(f.white)),
      extra || null);
  }
  function compView(c) {
    if (c.error) return msg(c.name + ': ' + c.error, 'err');
    var out = [];
    (c.pools || []).forEach(function (p) {
      out.push(h('h3', {}, p.name || ('Pool ' + p.pool)));
      out.push(h('table', {}, h('tr', {}, ['', 'Fighter', 'Won', 'Drawn', 'Lost', 'Ippon', 'Points'].map(function (x) { return h('th', {}, x); })),
        (p.rows || []).map(function (r) {
          return h('tr', {}, h('td', {}, r.place || ''), h('td', {}, r.name), h('td', {}, r.w), h('td', {}, r.d), h('td', {}, r.l), h('td', {}, r.ipp), h('td', {}, r.points));
        })));
    });
    if ((c.fights || []).length) {
      out.push(h('h3', {}, 'Fights'));
      c.fights.forEach(function (f) { out.push(fightRow(f)); });
    }
    if ((c.ranking || []).length) {
      out.push(h('h3', {}, 'Ranking'));
      out.push(h('table', {}, c.ranking.map(function (r) { return h('tr', {}, h('td', {}, r.place), h('td', {}, r.name)); })));
    }
    return out;
  }
  function shinsaTable(v) {
    if (!v.results.length) return h('p', { class: 'muted' }, 'No candidates yet.');
    return h('table', {},
      h('tr', {}, ['No.', 'Name', 'Grade'].concat(v.parts, ['Result']).map(function (x) { return h('th', {}, x); })),
      v.results.map(function (r) {
        return h('tr', {}, h('td', {}, r.number || ''), h('td', {}, r.name), h('td', {}, r.grade),
          r.parts.map(function (p) { return h('td', { class: p.skipped ? 'muted' : p.decided ? (p.pass ? 'pass' : 'fail') : '' }, p.skipped ? '–' : p.circles + '/' + p.judges); }),
          h('td', { class: r.outcome === 'pass' ? 'pass' : r.outcome === 'fail' ? 'fail' : 'muted' }, r.outcome === 'pass' ? 'Pass' : r.outcome === 'fail' ? 'Not yet' : '…'));
      }));
  }

  // ---------- admin ----------
  function adminHome() {
    var q = new URLSearchParams(location.search);
    if (!me.signedIn) {
      return show(h('h1', {}, 'Admin'),
        q.get('denied') ? msg(q.get('denied') + ' is not on the list. Ask a site admin to add you.', 'err') : null,
        q.get('error') ? msg('Sign-in failed: ' + q.get('error'), 'err') : null,
        h('p', {}, 'Organisers and scorers sign in with their Google account.'),
        h('a', { class: 'btn primary', href: '/auth/login?next=/admin' }, 'Sign in with Google'));
    }
    if (!me.role) return show(h('h1', {}, 'Admin'), msg('You are signed in but have no role. Ask a site admin to add you.', 'err'));
    var parts = [h('h1', {}, 'Admin')];
    var evBox = h('div', {}, h('p', { class: 'muted' }, 'Loading events…'));
    parts.push(h('h2', {}, 'Events'));
    if (canDo('organiser')) parts.push(newEventForm());
    parts.push(evBox);
    if (canDo('admin')) { var pBox = h('div', {}); parts.push(h('h2', {}, 'People'), pBox); peopleBox(pBox); }
    show(parts);
    call('GET', '/api/events').then(function (j) {
      var evs = j.events.filter(function (e) { return e.canScore; });
      evBox.replaceChildren.apply(evBox, evs.length ? evs.map(function (e) {
        return h('div', { class: 'card row' }, link('/admin/e/' + e.slug, e.name), h('span', { class: 'tag ' + e.status }, e.status), h('span', { class: 'tag' }, e.kind), h('span', { class: 'muted' }, e.date));
      }) : [h('p', { class: 'muted' }, canDo('organiser') ? 'No events yet.' : 'You are not assigned to any events yet.')]);
    }).catch(function (e) { evBox.replaceChildren(msg(e.message, 'err')); });
  }

  function newEventForm() {
    var name = h('input', { placeholder: 'e.g. Junior Nationals' });
    var date = h('input', { type: 'date' });
    var kind = h('select', {}, h('option', { value: 'taikai' }, 'Taikai'), h('option', { value: 'shinsa' }, 'Shinsa'));
    var out = h('span', {});
    return h('div', { class: 'card row' }, h('label', {}, 'Name', name), h('label', {}, 'Date', date), h('label', {}, 'Type', kind),
      h('button', { class: 'primary', onclick: function () {
        call('POST', '/api/events', { name: name.value, date: date.value, kind: kind.value })
          .then(function (j) { go('/admin/e/' + j.slug); })
          .catch(function (e) { out.replaceChildren(msg(e.message, 'err')); });
      } }, 'Create'), out);
  }

  function peopleBox(box) {
    call('GET', '/api/users').then(function (j) {
      var email = h('input', { type: 'email', placeholder: 'name@example.com' });
      var name = h('input', { placeholder: 'Name' });
      var role = h('select', {}, ['scorer', 'organiser', 'admin'].map(function (r) { return h('option', { value: r }, r); }));
      var out = h('span', {});
      box.replaceChildren(
        h('p', { class: 'muted' }, 'Site admins from setup: ' + (j.builtInAdmins.join(', ') || 'none')),
        h('table', {}, h('tr', {}, h('th', {}, 'Email'), h('th', {}, 'Name'), h('th', {}, 'Role'), h('th', {}, '')),
          j.users.map(function (u) {
            return h('tr', {}, h('td', {}, u.email), h('td', {}, u.name), h('td', {}, u.role),
              h('td', {}, u.email === me.email ? '' : h('button', { class: 'danger', onclick: function () {
                if (!confirm('Remove ' + u.email + '?')) return;
                call('DELETE', '/api/users/' + encodeURIComponent(u.email)).then(function () { peopleBox(box); }).catch(function (e) { out.replaceChildren(msg(e.message, 'err')); });
              } }, 'Remove')));
          })),
        h('div', { class: 'card row' }, h('label', {}, 'Google email', email), h('label', {}, 'Name', name), h('label', {}, 'Role', role),
          h('button', { class: 'primary', onclick: function () {
            call('POST', '/api/users', { email: email.value, name: name.value, role: role.value }).then(function () { peopleBox(box); }).catch(function (e) { out.replaceChildren(msg(e.message, 'err')); });
          } }, 'Add or change'), out));
    }).catch(function (e) { box.replaceChildren(msg(e.message, 'err')); });
  }

  // One event's admin screen.
  var adminTab = {};
  function adminEvent(slug) {
    var state = null;
    var note = h('div', {});
    function flash(text, kind) { note.replaceChildren(msg(text, kind)); if (kind === 'ok') setTimeout(function () { note.replaceChildren(); }, 2500); }
    function fail(e) {
      flash(e.message, 'err');
      if (e.status === 409) load();
    }
    function load() {
      return call('GET', '/api/events/' + slug + '/data').then(function (j) { state = j; render(); }).catch(function (e) { show(msg(e.message, 'err')); });
    }
    function saveData(data) {
      return call('PUT', '/api/events/' + slug, { rev: state.event.rev, data: data }).then(function () { flash('Saved', 'ok'); return load(); }).catch(fail);
    }
    function render() {
      var e = state.event;
      var tabs = e.kind === 'shinsa'
        ? (state.canEdit ? ['Marks', 'Candidates', 'Event'] : ['Marks'])
        : (state.canEdit ? ['Score', 'Competitions', 'Event'] : ['Score']);
      var cur = adminTab[slug] && tabs.indexOf(adminTab[slug]) >= 0 ? adminTab[slug] : tabs[0];
      var body;
      if (cur === 'Event') body = eventTab();
      else if (cur === 'Competitions') body = compsTab();
      else if (cur === 'Candidates') body = candidatesTab();
      else if (cur === 'Marks') body = marksTab();
      else body = scoreTab();
      show(h('p', {}, link('/admin', '← Admin'), ' · ', link('/e/' + slug, 'Public board')),
        h('h1', {}, e.name), note,
        h('div', { class: 'tabs' }, tabs.map(function (t) { return h('button', { class: t === cur ? 'on' : '', onclick: function () { adminTab[slug] = t; render(); } }, t); })),
        body);
    }

    // --- Event details + scorers ---
    function eventTab() {
      var e = state.event;
      var name = h('input', { value: e.name });
      var date = h('input', { type: 'date', value: e.date });
      var status = h('select', {}, ['draft', 'live', 'done'].map(function (s) { return h('option', { value: s, selected: s === e.status }, s); }));
      var scorersBox = h('div', {}, h('p', { class: 'muted' }, 'Loading scorers…'));
      call('GET', '/api/events/' + slug + '/scorers').then(function (j) {
        var on = {}; j.scorers.forEach(function (s) { on[s.email] = true; });
        var boxes = j.available.map(function (u) { return h('label', { class: 'row' }, h('input', { type: 'checkbox', value: u.email, checked: on[u.email] }), u.name ? u.name + ' (' + u.email + ')' : u.email); });
        scorersBox.replaceChildren(
          boxes.length ? h('div', {}, boxes) : h('p', { class: 'muted' }, 'No scorers yet. A site admin adds them under People.'),
          h('button', { onclick: function () {
            var emails = boxes.map(function (b) { return b.querySelector('input'); }).filter(function (i) { return i.checked; }).map(function (i) { return i.value; });
            call('PUT', '/api/events/' + slug + '/scorers', { emails: emails }).then(function () { flash('Scorers saved', 'ok'); }).catch(fail);
          } }, 'Save scorers'));
      }).catch(function (err) { scorersBox.replaceChildren(msg(err.message, 'err')); });
      return [
        h('div', { class: 'card row' }, h('label', {}, 'Name', name), h('label', {}, 'Date', date), h('label', {}, 'Status (draft is hidden from the public)', status),
          h('button', { class: 'primary', onclick: function () {
            call('PUT', '/api/events/' + slug, { rev: e.rev, name: name.value, date: date.value, status: status.value }).then(function () { flash('Saved', 'ok'); load(); }).catch(fail);
          } }, 'Save')),
        h('h2', {}, 'Scorers for this event'), scorersBox,
        h('h2', {}, 'Delete'),
        h('button', { class: 'danger', onclick: function () {
          if (prompt('Type the event name to delete it for good:') !== e.name) return;
          call('DELETE', '/api/events/' + slug).then(function () { go('/admin'); }).catch(fail);
        } }, 'Delete this event'),
      ];
    }

    // --- Taikai: competitions and entries ---
    function compsTab() {
      var data = state.data;
      var out = [];
      data.comps.forEach(function (c, i) {
        c.settings = c.settings || {};
        var s = c.settings;
        var nm = h('input', { value: c.name });
        var type = h('select', {}, h('option', { value: 'individual', selected: s.type !== 'team' }, 'Individual'), h('option', { value: 'team', selected: s.type === 'team' }, 'Team'));
        var fmt = h('select', {}, FORMATS.map(function (f) { return h('option', { value: f[0], selected: (s.format || 'standard') === f[0] }, f[1]); }));
        var pool = h('input', { type: 'number', min: 2, max: 8, value: s.poolSize || 3, class: 'num' });
        var qual = h('input', { type: 'number', min: 0, max: 8, value: s.qualify == null ? 2 : s.qualify, class: 'num' });
        var courts = h('input', { type: 'number', min: 1, max: 4, value: s.courts || 1, class: 'num' });
        var entries = h('textarea', { placeholder: 'One per line: Name, Dojo, Grade, Pool (pool optional)' },
          (c.fighters || []).map(function (f) { return [f.name, f.dojo || '', f.grade || '', f.pool || ''].join(', ').replace(/(, )+$/, ''); }).join('\n'));
        function collect() {
          c.name = nm.value.trim();
          s.type = type.value; s.format = fmt.value; s.poolSize = Number(pool.value); s.qualify = Number(qual.value); s.courts = Number(courts.value);
          c.fighters = entries.value.split('\n').map(function (l) { var p = l.split(',').map(function (x) { return x.trim(); }); return { name: p[0], dojo: p[1] || '', grade: p[2] || '', pool: (p[3] || '').toUpperCase() }; }).filter(function (f) { return f.name; });
        }
        out.push(h('div', { class: 'card' },
          h('div', { class: 'row' }, h('label', {}, 'Competition', nm), h('label', {}, 'Type', type), h('label', {}, 'Format', fmt),
            h('label', {}, 'Pool size', pool), h('label', {}, 'Qualify per pool', qual), h('label', {}, 'Courts', courts)),
          h('h3', {}, 'Entries (' + (c.fighters || []).length + ')'), entries,
          h('div', { class: 'row' },
            h('button', { class: 'primary', onclick: function () { collect(); saveData(data); } }, 'Save'),
            h('button', { onclick: function () {
              collect();
              call('PUT', '/api/events/' + slug, { rev: state.event.rev, data: data }).then(function (j) {
                return call('POST', '/api/events/' + slug + '/draw', { rev: j.rev, comp: i, redoPools: confirm('Make new pools? (Cancel keeps the pools typed in)') });
              }).then(function () { flash('Draw made', 'ok'); load(); }).catch(fail);
            } }, 'Make the draw'),
            h('span', { class: 'muted' }, (c.fights || []).length + ' fights'),
            h('button', { class: 'danger', onclick: function () {
              if (!confirm('Remove ' + c.name + ' and all its fights?')) return;
              data.comps.splice(i, 1); saveData(data);
            } }, 'Remove'))));
      });
      out.push(h('button', { onclick: function () {
        data.comps.push({ name: 'Competition ' + (data.comps.length + 1), settings: { poolSize: 3, qualify: 2, courts: 1, format: 'standard', type: 'individual' }, fighters: [], fights: [], spirit: [] });
        saveData(data);
      } }, '+ Add competition'));
      return out;
    }

    // --- Taikai: scoring ---
    function scoreTab() {
      var comps = state.view.comps;
      if (!comps.length) return h('p', { class: 'muted' }, 'No competitions yet.');
      var ci = adminTab[slug + ':comp'] || 0; if (ci >= comps.length) ci = 0;
      var c = comps[ci];
      var tabs = h('div', { class: 'tabs' }, comps.map(function (x, i) { return h('button', { class: i === ci ? 'on' : '', onclick: function () { adminTab[slug + ':comp'] = i; render(); } }, x.name); }));
      if (c.error) return [tabs, msg(c.error, 'err')];
      var raw = state.data.comps[ci];
      var showDone = !!adminTab[slug + ':done'];
      var fights = (c.fights || []).filter(function (f) { return showDone || !f.done; });
      return [tabs,
        h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: showDone, onchange: function (ev) { adminTab[slug + ':done'] = ev.target.checked; render(); } }), 'Show finished fights'),
        fights.length ? fights.map(function (f) { return scoreCard(ci, f, raw); }) : h('p', { class: 'muted' }, 'All fights done.')];
    }
    function scoreCard(ci, f, raw) {
      var rf = (raw.fights || []).find(function (x) { return String(x.code).toUpperCase() === f.code; }) || {};
      function markSelects(list) {
        var sels = [0, 1].map(function (k) { return h('select', {}, MARKS.map(function (m) { return h('option', { value: m, selected: (list || [])[k] === m }, m || '·'); })); });
        return { el: h('span', { class: 'marks' }, sels), val: function () { return sels.map(function (s) { return s.value; }).filter(Boolean); } };
      }
      var rm = markSelects(rf.rm), wm = markSelects(rf.wm);
      var dec = h('select', {}, DECISIONS.map(function (d) { return h('option', { value: d, selected: (rf.decision || '') === d }, d || 'Decision…'); }));
      function send(done) {
        call('POST', '/api/events/' + slug + '/result', { rev: state.event.rev, comp: ci, code: f.code, result: { rm: rm.val(), wm: wm.val(), decision: dec.value, done: done } })
          .then(function () { flash(f.code + (done ? ' saved' : ' updated'), 'ok'); load(); }).catch(fail);
      }
      var ready = f.red.name && f.white.name && !f.red.pending && !f.white.pending;
      return h('div', { class: 'card' },
        h('div', { class: 'row' }, h('strong', {}, f.code), h('span', { class: 'muted' }, f.stage), f.done ? h('span', { class: 'tag live' }, 'done') : null),
        h('div', { class: 'fight' }, h('span', {}), h('span', { class: 'r' }, sideName(f.red), ' ', rm.el), h('span', { class: 'score' }, f.red.ippon + ' – ' + f.white.ippon), h('span', { class: 'w' }, wm.el, ' ', sideName(f.white))),
        f.team ? h('p', { class: 'muted' }, 'Team matches: score each bout below the match in the next update.') : null,
        h('div', { class: 'row' }, dec,
          h('button', { onclick: function () { send(false); }, disabled: !ready }, 'Save marks'),
          h('button', { class: 'primary', onclick: function () { send(true); }, disabled: !ready }, 'Fight over'),
          f.done ? h('button', { onclick: function () { send(false); } }, 'Reopen') : null));
    }

    // --- Shinsa: candidates, panels ---
    function candidatesTab() {
      var d = state.data;
      d.panels = d.panels || []; d.candidates = d.candidates || []; d.settings = d.settings || {};
      var parts = h('input', { value: (d.parts || ['Jitsugi', 'Kata']).join(', ') });
      var gating = h('select', {}, h('option', { value: 'none', selected: d.settings.gating !== 'jitsugi' }, 'Everyone does every part'), h('option', { value: 'jitsugi', selected: d.settings.gating === 'jitsugi' }, 'Kata only after passing jitsugi'));
      var panels = h('textarea', { placeholder: 'One panel per line: Panel name | grades (comma separated) | judges (comma separated)' },
        d.panels.map(function (p) { return [p.name, (p.grades || []).join(', '), (p.judges || []).join(', ')].join(' | '); }).join('\n'));
      var cands = h('textarea', { placeholder: 'One per line: Number, Name, Dojo, Grade they are trying for' },
        d.candidates.map(function (c) { return [c.number, c.name, c.dojo, c.grade].join(', '); }).join('\n'));
      return [
        h('div', { class: 'card row' }, h('label', {}, 'Parts judged', parts), h('label', {}, 'Order', gating)),
        h('h3', {}, 'Judging panels'), panels,
        h('h3', {}, 'Candidates (' + d.candidates.length + ')'), cands,
        h('button', { class: 'primary', onclick: function () {
          var old = {}; d.candidates.forEach(function (c) { old[c.number + '|' + c.name] = c.id; });
          var next = 1 + d.candidates.reduce(function (m, c) { return Math.max(m, Number(c.id) || 0); }, 0);
          var data = {
            parts: parts.value.split(',').map(function (x) { return x.trim(); }).filter(Boolean),
            settings: { gating: gating.value },
            marks: d.marks || {},
            panels: panels.value.split('\n').map(function (l) {
              var p = l.split('|').map(function (x) { return x.trim(); });
              var list = function (s) { return (s || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean); };
              return { name: p[0], grades: list(p[1]), judges: list(p[2]) };
            }).filter(function (p) { return p.name; }),
            candidates: cands.value.split('\n').map(function (l) {
              var p = l.split(',').map(function (x) { return x.trim(); });
              return { number: p[0], name: p[1] || '', dojo: p[2] || '', grade: p[3] || '' };
            }).filter(function (c) { return c.name; }).map(function (c) { c.id = old[c.number + '|' + c.name] || next++; return c; }),
          };
          saveData(data);
        } }, 'Save'),
      ];
    }
    function marksTab() {
      var d = state.data;
      var results = state.view.results;
      if (!results.length) return h('p', { class: 'muted' }, 'No candidates yet.');
      var panelOf = {}; (d.panels || []).forEach(function (p) { panelOf[p.name] = p; });
      return results.map(function (r) {
        var p = panelOf[r.panel] || { judges: [] };
        return h('div', { class: 'card' },
          h('div', { class: 'row' }, h('strong', {}, (r.number ? r.number + ' ' : '') + r.name), h('span', { class: 'muted' }, r.grade + (r.panel ? ' · ' + r.panel : '')),
            h('span', { class: r.outcome === 'pass' ? 'pass' : r.outcome === 'fail' ? 'fail' : 'muted' }, r.outcome === 'pass' ? 'Pass' : r.outcome === 'fail' ? 'Not yet' : '')),
          r.parts.map(function (part) {
            var m = ((d.marks || {})[r.id] || {})[part.part] || {};
            return h('div', { class: 'row' }, h('span', { class: 'part' }, part.part),
              part.skipped ? h('span', { class: 'muted' }, 'not judged') : p.judges.map(function (j) {
                var v = m[j];
                return h('button', { class: 'judge', title: j, onclick: function () {
                  var nextV = v === true ? false : v === false ? null : true;
                  call('POST', '/api/events/' + slug + '/mark', { rev: state.event.rev, candidate: r.id, part: part.part, judge: j, value: nextV }).then(load).catch(fail);
                } }, v === true ? '○' : v === false ? '×' : '·');
              }),
              h('span', { class: 'muted' }, part.circles + '/' + part.judges + ' (needs ' + part.need + ')'));
          }));
      });
    }
    load(); poll(function () { if (!document.querySelector('main :focus')) load(); });
  }

  // ---------- router ----------
  function route() {
    clearInterval(timer);
    var p = location.pathname.replace(/\/+$/, '') || '/';
    var m;
    drawNav();
    if (p === '/') return listPage();
    if ((m = p.match(/^\/e\/([a-z0-9-]+)$/))) return boardPage(m[1]);
    if (p === '/admin') return adminHome();
    if ((m = p.match(/^\/admin\/e\/([a-z0-9-]+)$/))) {
      if (!me.signedIn) return adminHome();
      return adminEvent(m[1]);
    }
    show(h('p', {}, 'Page not found. ', link('/', 'Go home')));
  }
  call('GET', '/api/me').then(function (j) { me = j; }).catch(function () {}).then(route);
})();
