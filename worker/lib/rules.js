// Credential rules, as a pure function (unit tested; no database, no I/O).
//
// A credential is met when:
//   • every core requirement is filled by a different course the member has done
//     (the core course itself, or one of the courses accepted instead of it),
//   • enough electives from its pool are done and not already used for a core
//     requirement in the same credential: at least `electives_required` courses and at
//     least `electives_hours` hours (courses without hours count 0 hours), and
//   • its prerequisite credential (if any) is met.
// Or: the member holds a current AVIXA credential that meets the whole credential
// (designation_grants, e.g. CTS → HEx Basic); the prerequisite still applies.
// A course is "done" when the member has an active, unexpired upload for it, holds an
// AVIXA credential (CTS, CTS-D, CTS-I, ANP) that covers it, or has done a course that
// also counts as it (e.g. Q-SYS Level Two also counts Level One; followed in chains). One course counts toward
// every credential that uses it, but only once within a credential.

/**
 * @param defs {{ types, links, alts, coverage, grants }} rows from the database:
 *   types    [{ id, key, name, electives_required, electives_hours, prerequisite_id, sort_order }]
 *   links    [{ credential_type_id, course_id, role, label, sort_order, hours }]  (active courses only)
 *   grants   [{ designation_id, credential_type_id }]
 *   implies  [{ course_id, implied_course_id }]   (doing course_id also counts implied_course_id)
 *   alts     [{ credential_type_id, course_id, alt_course_id }]            (active courses only)
 *   coverage [{ designation_id, course_id }]
 *   designationImplies [{ designation_id, implied_designation_id }]  (holding CTS-D or CTS-I also means CTS)
 * @param held {{ courses: Iterable<string>, designations: Iterable<string> }}
 *   courses with an active, unexpired upload; AVIXA credentials with active, unexpired proof.
 * @returns {Record<string, Result>} keyed by credential type id.
 */
export function evaluate(defs, held) {
  const program = compile(defs);
  const uploaded = held.courses instanceof Set ? held.courses : new Set(held.courses || []);
  const designations = expandDesignations(defs, held.designations);
  // How each course is done: its own upload first, then AVIXA coverage, then through a
  // higher-level course that also counts as it (followed in chains: 3 → 2 → 1).
  const how = new Map();
  for (const c of uploaded) how.set(c, { via: 'upload' });
  for (const d of designations) for (const c of program.covers.get(d) || []) if (!how.has(c)) how.set(c, { via: 'designation', designation_id: d });
  const queue = [...how.keys()];
  while (queue.length) {
    const c = queue.shift();
    for (const lower of program.implies.get(c) || []) {
      if (how.has(lower)) continue;
      const src = how.get(c);
      how.set(lower, { via: 'implied', from: src.via === 'implied' ? src.from : c });
      queue.push(lower);
    }
  }
  const doneVia = course => how.get(course) || null;

  const results = {};
  for (const t of program.types) {
    const r = evaluateOne(t, doneVia);
    const grant = [...designations].find(d => program.grants.get(t.type.id)?.has(d));
    if (grant) { r.granted_by = grant; r.requirementsMet = true; }
    results[t.type.id] = r;
  }
  // Prerequisites (follows chains; a loop never counts as met).
  const byId = Object.fromEntries(defs.types.map(t => [t.id, t]));
  const prereqMet = (id, seen = new Set()) => {
    const t = byId[id];
    if (!t?.prerequisite_id) return true;
    if (seen.has(id) || !results[t.prerequisite_id]) return false;
    seen.add(id);
    return results[t.prerequisite_id].requirementsMet && prereqMet(t.prerequisite_id, seen);
  };
  for (const t of defs.types) {
    const r = results[t.id];
    r.prerequisiteMet = prereqMet(t.id);
    r.met = r.requirementsMet && r.prerequisiteMet;
  }
  return results;
}

// The program indexed once and reused for every member (re-checking everyone runs
// this per member, within the Worker's CPU budget).
const compiled = new WeakMap();
/**
 * The AVIXA credentials a member holds, including ones implied by a higher one
 * (CTS-D and CTS-I require a CTS, so proof of either also counts as CTS). Chains are
 * followed. Returns a Set; the ones they uploaded come first.
 */
export function expandDesignations(defs, held) {
  const out = new Set(held || []);
  const queue = [...out];
  while (queue.length) {
    const d = queue.shift();
    for (const i of defs.designationImplies || []) if (i.designation_id === d && !out.has(i.implied_designation_id)) { out.add(i.implied_designation_id); queue.push(i.implied_designation_id); }
  }
  return out;
}

function compile(defs) {
  if (compiled.has(defs)) return compiled.get(defs);
  const covers = new Map();
  for (const c of defs.coverage || []) { if (!covers.has(c.designation_id)) covers.set(c.designation_id, []); covers.get(c.designation_id).push(c.course_id); }
  const grants = new Map(); // credential type -> Set(designation ids that meet it entirely)
  for (const g of defs.grants || []) { if (!grants.has(g.credential_type_id)) grants.set(g.credential_type_id, new Set()); grants.get(g.credential_type_id).add(g.designation_id); }
  const implies = new Map(); // course -> courses it also counts as
  for (const i of defs.implies || []) { if (!implies.has(i.course_id)) implies.set(i.course_id, []); implies.get(i.course_id).push(i.implied_course_id); }
  const hours = new Map();
  for (const l of defs.links) if (l.hours !== undefined && l.hours !== null) hours.set(l.course_id, Number(l.hours));
  const types = defs.types.map(type => {
    const links = defs.links.filter(l => l.credential_type_id === type.id).sort((a, b) => a.sort_order - b.sort_order);
    const core = links.filter(l => l.role === 'core').map(l => {
      const alts = (defs.alts || []).filter(a => a.credential_type_id === type.id && a.course_id === l.course_id).map(a => a.alt_course_id);
      return { course_id: l.course_id, label: l.label || null, alternatives: alts, options: [l.course_id, ...alts] };
    });
    const electives = links.filter(l => l.role === 'elective').map(l => l.course_id);
    // Do any core requirements share a course? If not, each can be filled on its own.
    const seen = new Set();
    let overlap = false;
    for (const r of core) for (const c of r.options) { if (seen.has(c)) overlap = true; seen.add(c); }
    return { type, core, electives, overlap, hours };
  });
  const out = { types, covers, grants, implies };
  compiled.set(defs, out);
  return out;
}

function evaluateOne({ type, core: coreDefs, electives: electiveIds, overlap, hours }, doneVia) {
  const core = coreDefs.map(r => ({ ...r, candidates: r.options.filter(c => doneVia(c)) }));
  const electiveDone = new Set(electiveIds.filter(c => doneVia(c)));
  const hoursOf = c => hours.get(c) || 0;
  // Cost of using a done elective for a core requirement: its hours, then one course.
  const cost = c => (electiveDone.has(c) ? hoursOf(c) + 0.001 : 0);
  // Fill core requirements with distinct courses: as many as possible, and among those,
  // using as little of the elective pool as possible (so it can still count as electives).
  let pick;
  if (!overlap) {
    pick = core.map(r => r.candidates.reduce((best, c) => (best === null || cost(c) < cost(best) ? c : best), null));
  } else {
    pick = matchCore(core.map(r => r.candidates), cost);
  }
  const usedForCore = new Set(pick.filter(Boolean));

  const coreOut = core.map((req, i) => {
    const by = pick[i];
    return { course_id: req.course_id, label: req.label, alternatives: req.alternatives, met: Boolean(by), satisfied_by: by || null, ...(by ? doneVia(by) : {}) };
  });
  const electivesOut = electiveIds.map(c => ({
    course_id: c, hours: hours.has(c) ? hours.get(c) : null,
    done: electiveDone.has(c), counted: electiveDone.has(c) && !usedForCore.has(c), ...(doneVia(c) || {}),
  }));
  const counted = electivesOut.filter(e => e.counted);
  const electivesCounted = counted.length;
  const electivesHours = Math.round(counted.reduce((n, e) => n + (e.hours || 0), 0) * 100) / 100;
  const electivesRequired = Number(type.electives_required) || 0; // the admin page warns if the pool is too small
  const electivesHoursRequired = Number(type.electives_hours) || 0;
  const coreMet = coreOut.filter(c => c.met).length;
  return {
    core: coreOut,
    electives: electivesOut,
    coreMet,
    coreTotal: coreOut.length,
    electivesCounted,
    electivesRequired,
    electivesHours,
    electivesHoursRequired,
    granted_by: null,
    // A credential with nothing in it can't be earned.
    requirementsMet: coreOut.length + electivesRequired + electivesHoursRequired > 0 && coreMet === coreOut.length
      && electivesCounted >= electivesRequired && electivesHours >= electivesHoursRequired,
  };
}

// Fills core requirements when they share candidate courses: min-cost max matching
// (successive shortest paths). Fills as many requirements as possible, then keeps the
// total cost (elective hours used up) lowest. Small graphs, so this runs in well under
// a millisecond.
function matchCore(candidates, cost) {
  const courses = [...new Set(candidates.flat())];
  const n = candidates.length, m = courses.length;
  const S = 0, T = 1 + n + m, N = T + 1;
  const graph = Array.from({ length: N }, () => []);
  const edge = (u, v, c) => { graph[u].push({ v, cap: 1, cost: c, rev: graph[v].length }); graph[v].push({ v: u, cap: 0, cost: -c, rev: graph[u].length - 1 }); };
  const idx = new Map(courses.map((c, i) => [c, 1 + n + i]));
  candidates.forEach((list, i) => { edge(S, 1 + i, 0); for (const c of list) edge(1 + i, idx.get(c), cost(c)); });
  courses.forEach((c, i) => edge(1 + n + i, T, 0));
  for (;;) {
    const dist = new Array(N).fill(Infinity), prev = new Array(N).fill(null), inQ = new Array(N).fill(false);
    dist[S] = 0; const q = [S]; inQ[S] = true;
    while (q.length) {
      const u = q.shift(); inQ[u] = false;
      graph[u].forEach((e, k) => {
        if (e.cap > 0 && dist[u] + e.cost < dist[e.v] - 1e-9) { dist[e.v] = dist[u] + e.cost; prev[e.v] = [u, k]; if (!inQ[e.v]) { q.push(e.v); inQ[e.v] = true; } }
      });
    }
    if (dist[T] === Infinity) break;
    for (let v = T; v !== S; v = prev[v][0]) { const [u, k] = prev[v]; const e = graph[u][k]; e.cap -= 1; graph[v][e.rev].cap += 1; }
  }
  return candidates.map((list, i) => {
    const used = graph[1 + i].find(e => e.v > n && e.v < T && e.cap === 0);
    return used ? courses[used.v - 1 - n] : null;
  });
}
