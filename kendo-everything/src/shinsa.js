// Shinsa (grading) data kept in events.data, and the results view.
//
// data = {
//   parts: ['Jitsugi', 'Kata'],            // what is judged, in order
//   panels: [{ name, grades: ['1 kyu', '1 dan', ...], judges: ['Name', ...] }],
//   candidates: [{ id, number, name, dojo, grade }],   // grade = the grade they are trying for
//   marks: { [candidateId]: { [part]: { [judge]: true | false } } }   // true = circle, false = X
// }
// Pass rule (person, Dec 2026): a part is passed with a majority of the panel's judges' circles.
// Whether failing jitsugi stops a candidate going on to kata is still to be decided, so
// settings.gating is 'none' (both parts are judged) or 'jitsugi' (kata only after a jitsugi pass).

export function emptyShinsa() {
  return { parts: ['Jitsugi', 'Kata'], panels: [], candidates: [], marks: {}, settings: { gating: 'none' } };
}

export function parseShinsa(d) {
  d = d && typeof d === 'object' ? d : {};
  return {
    parts: Array.isArray(d.parts) && d.parts.length ? d.parts.map(String) : ['Jitsugi', 'Kata'],
    panels: Array.isArray(d.panels) ? d.panels : [],
    candidates: Array.isArray(d.candidates) ? d.candidates : [],
    marks: d.marks && typeof d.marks === 'object' ? d.marks : {},
    settings: { gating: d.settings && d.settings.gating === 'jitsugi' ? 'jitsugi' : 'none' },
  };
}

const norm = (s) => String(s == null ? '' : s).trim().toLowerCase();

export function panelFor(data, grade) {
  return data.panels.find((p) => (p.grades || []).some((g) => norm(g) === norm(grade))) || data.panels[0] || null;
}

// Result per candidate: each part's circles, whether it is decided, and the overall outcome.
export function shinsaResults(raw) {
  const data = parseShinsa(raw);
  return data.candidates.map((c) => {
    const panel = panelFor(data, c.grade);
    const judges = panel ? panel.judges || [] : [];
    const need = Math.floor(judges.length / 2) + 1;
    let blocked = false;
    const parts = data.parts.map((part, i) => {
      const m = ((data.marks[c.id] || {})[part]) || {};
      const circles = judges.filter((j) => m[j] === true).length;
      const marked = judges.filter((j) => m[j] === true || m[j] === false).length;
      const skipped = blocked;
      const decided = !skipped && judges.length > 0 && (circles >= need || marked - circles > judges.length - need || marked === judges.length);
      const pass = decided && circles >= need;
      if (data.settings.gating === 'jitsugi' && i === 0 && decided && !pass) blocked = true;
      return { part, circles, marked, judges: judges.length, need, decided, pass, skipped };
    });
    const judged = parts.filter((p) => !p.skipped);
    const outcome = blocked ? 'fail' : judged.every((p) => p.decided) && judged.length ? (judged.every((p) => p.pass) ? 'pass' : 'fail') : 'pending';
    return { id: c.id, number: c.number, name: c.name, dojo: c.dojo, grade: c.grade, panel: panel ? panel.name : '', parts, outcome };
  });
}

// One judge's circle or X (or null to clear) for one candidate and part.
export function applyMark(raw, candidateId, part, judge, value) {
  const data = parseShinsa(raw);
  const c = data.candidates.find((x) => String(x.id) === String(candidateId));
  if (!c) throw new Error('No such candidate');
  if (!data.parts.includes(part)) throw new Error('No such part');
  const panel = panelFor(data, c.grade);
  if (!panel || !(panel.judges || []).includes(judge)) throw new Error('That judge is not on this candidate\'s panel');
  const forCand = (data.marks[c.id] = data.marks[c.id] || {});
  const byPart = (forCand[part] = forCand[part] || {});
  if (value === null) delete byPart[judge]; else byPart[judge] = !!value;
  return data;
}

export function checkShinsa(d) {
  const s = parseShinsa(d);
  if (s.candidates.length > 1000) throw new Error('Too many candidates');
  if (s.panels.length > 50) throw new Error('Too many panels');
  return s;
}
