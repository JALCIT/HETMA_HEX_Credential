// Credential rules, as a pure function (unit tested; no database, no I/O).
//
// A credential is met when:
//   • every core requirement is filled by a different course the member has done
//     (the core course itself, or one of the courses accepted instead of it),
//   • at least `electives_required` courses from its elective pool are done and not
//     already used for a core requirement in the same credential, and
//   • its prerequisite credential (if any) is met.
// A course is "done" when the member has an active, unexpired upload for it, or holds
// an AVIXA credential (CTS, CTS-D, CTS-I, ANP) that covers it. One course counts toward
// every credential that uses it, but only once within a credential.

/**
 * @param defs {{ types, links, alts, coverage }} rows from the database:
 *   types    [{ id, key, name, electives_required, prerequisite_id, sort_order }]
 *   links    [{ credential_type_id, course_id, role, label, sort_order }]  (active courses only)
 *   alts     [{ credential_type_id, course_id, alt_course_id }]            (active courses only)
 *   coverage [{ designation_id, course_id }]
 * @param held {{ courses: Iterable<string>, designations: Iterable<string> }}
 *   courses with an active, unexpired upload; AVIXA credentials with active, unexpired proof.
 * @returns {Record<string, Result>} keyed by credential type id.
 */
export function evaluate(defs, held) {
  const program = compile(defs);
  const uploaded = held.courses instanceof Set ? held.courses : new Set(held.courses || []);
  const designations = held.designations instanceof Set ? held.designations : new Set(held.designations || []);
  const coveredBy = new Map(); // course -> designation id that covers it
  for (const d of designations) for (const c of program.covers.get(d) || []) if (!coveredBy.has(c)) coveredBy.set(c, d);
  const doneVia = course => (uploaded.has(course) ? { via: 'upload' } : coveredBy.has(course) ? { via: 'designation', designation_id: coveredBy.get(course) } : null);

  const results = {};
  for (const t of program.types) results[t.type.id] = evaluateOne(t, doneVia);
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
function compile(defs) {
  if (compiled.has(defs)) return compiled.get(defs);
  const covers = new Map();
  for (const c of defs.coverage || []) { if (!covers.has(c.designation_id)) covers.set(c.designation_id, []); covers.get(c.designation_id).push(c.course_id); }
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
    return { type, core, electives, overlap };
  });
  const out = { types, covers };
  compiled.set(defs, out);
  return out;
}

function evaluateOne({ type, core: coreDefs, electives: electiveIds, overlap }, doneVia) {
  const core = coreDefs.map(r => ({ ...r, candidates: r.options.filter(c => doneVia(c)) }));
  const electiveDone = new Set(electiveIds.filter(c => doneVia(c)));
  // Fill core requirements with distinct courses: as many as possible, and among those,
  // using as few elective-pool courses as possible (so they can still count as electives).
  let pick;
  if (!overlap) {
    pick = core.map(r => r.candidates.find(c => !electiveDone.has(c)) || r.candidates[0] || null);
  } else {
    const memo = new Map();
    const best = (i, used) => {
      if (i === core.length) return { filled: 0, lost: 0, pick: [] };
      const key = `${i}|${[...used].sort().join(',')}`;
      if (memo.has(key)) return memo.get(key);
      const skip = best(i + 1, used);
      let top = { filled: skip.filled, lost: skip.lost, pick: [null, ...skip.pick] };
      for (const c of core[i].candidates) {
        if (used.has(c)) continue;
        const next = new Set(used); next.add(c);
        const r = best(i + 1, next);
        const cand = { filled: r.filled + 1, lost: r.lost + (electiveDone.has(c) ? 1 : 0), pick: [c, ...r.pick] };
        if (cand.filled > top.filled || (cand.filled === top.filled && cand.lost < top.lost)) top = cand;
      }
      memo.set(key, top);
      return top;
    };
    pick = best(0, new Set()).pick;
  }
  const usedForCore = new Set(pick.filter(Boolean));

  const coreOut = core.map((req, i) => {
    const by = pick[i];
    return { course_id: req.course_id, label: req.label, alternatives: req.alternatives, met: Boolean(by), satisfied_by: by || null, ...(by ? doneVia(by) : {}) };
  });
  const electivesOut = electiveIds.map(c => ({ course_id: c, done: electiveDone.has(c), counted: electiveDone.has(c) && !usedForCore.has(c), ...(doneVia(c) || {}) }));
  const electivesCounted = electivesOut.filter(e => e.counted).length;
  const electivesRequired = Number(type.electives_required) || 0; // the admin page warns if the pool is smaller
  const coreMet = coreOut.filter(c => c.met).length;
  return {
    core: coreOut,
    electives: electivesOut,
    coreMet,
    coreTotal: coreOut.length,
    electivesCounted,
    electivesRequired,
    // A credential with nothing in it can't be earned.
    requirementsMet: coreOut.length + electivesRequired > 0 && coreMet === coreOut.length && electivesCounted >= electivesRequired,
  };
}
