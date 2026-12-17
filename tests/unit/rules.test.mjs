import { describe, it, expect } from 'vitest';
import { evaluate, expandDesignations } from '../../worker/lib/rules.js';

// A small program shaped like the real one.
const types = [
  { id: 'B', key: 'basic', electives_required: 2, prerequisite_id: null, sort_order: 10 },
  { id: 'N', key: 'networking', electives_required: 1, prerequisite_id: 'B', sort_order: 20 },
];
const link = (t, c, role, i) => ({ credential_type_id: t, course_id: c, role, label: null, sort_order: i });
const defs = {
  types,
  links: [
    link('B', 'cts1', 'core', 1), link('B', 'dante1', 'core', 2),
    link('B', 'e1', 'elective', 3), link('B', 'e2', 'elective', 4), link('B', 'e3', 'elective', 5),
    link('N', 'nto', 'core', 1), link('N', 'dante2', 'core', 2),
    link('N', 'netplus', 'elective', 3), link('N', 'ccst', 'elective', 4),
  ],
  alts: [{ credential_type_id: 'N', course_id: 'nto', alt_course_id: 'netplus' }, { credential_type_id: 'N', course_id: 'nto', alt_course_id: 'ccna' }],
  coverage: [{ designation_id: 'CTS', course_id: 'cts1' }, { designation_id: 'ANP', course_id: 'nto' }],
};
const run = (courses = [], designations = []) => evaluate(defs, { courses, designations });

describe('credential rules', () => {
  it('needs every core course and enough electives', () => {
    expect(run(['cts1', 'dante1', 'e1']).B).toMatchObject({ coreMet: 2, coreTotal: 2, electivesCounted: 1, electivesRequired: 2, met: false });
    expect(run(['cts1', 'dante1', 'e1', 'e3']).B.met).toBe(true);
    expect(run(['cts1', 'e1', 'e2', 'e3']).B).toMatchObject({ coreMet: 1, met: false });
  });

  it('an AVIXA credential covers the courses mapped to it', () => {
    const r = run(['dante1', 'e1', 'e2'], ['CTS']).B;
    expect(r.met).toBe(true);
    expect(r.core[0]).toMatchObject({ course_id: 'cts1', met: true, via: 'designation', designation_id: 'CTS' });
    expect(run(['dante1', 'e1', 'e2'], ['ANP']).B.met).toBe(false); // ANP doesn't cover CTS 1
  });

  it('a course accepted instead of a core course fills it', () => {
    const r = run(['cts1', 'dante1', 'e1', 'e2', 'dante2', 'ccna', 'ccst']).N;
    expect(r.core[0]).toMatchObject({ course_id: 'nto', met: true, satisfied_by: 'ccna', via: 'upload' });
    expect(r.met).toBe(true);
  });

  it('a course counts only once within a credential, and the best arrangement is used', () => {
    // Network+ can fill the NTO slot or count as an elective, not both.
    const once = run(['cts1', 'dante1', 'e1', 'e2', 'dante2', 'netplus']).N;
    expect(once).toMatchObject({ coreMet: 2, electivesCounted: 0, met: false });
    // With NTO itself done, Network+ is free to count as the elective.
    const both = run(['cts1', 'dante1', 'e1', 'e2', 'dante2', 'netplus', 'nto']).N;
    expect(both.core[0].satisfied_by).toBe('nto');
    expect(both).toMatchObject({ electivesCounted: 1, met: true });
    // CCNA fills NTO, leaving Network+ as the elective.
    expect(run(['cts1', 'dante1', 'e1', 'e2', 'dante2', 'netplus', 'ccna']).N.met).toBe(true);
    // ANP covers NTO, so Network+ counts as an elective.
    expect(run(['cts1', 'dante1', 'e1', 'e2', 'dante2', 'netplus'], ['ANP']).N.met).toBe(true);
  });

  it('one upload counts toward every credential that uses the course', () => {
    const shared = { ...defs, links: [...defs.links, link('N', 'e1', 'elective', 9)] };
    const r = evaluate(shared, { courses: ['cts1', 'dante1', 'e1', 'e2', 'dante2', 'nto'], designations: [] });
    expect(r.B.met).toBe(true);
    expect(r.N.met).toBe(true);
  });

  it('a credential with a prerequisite needs it met first', () => {
    const r = run(['dante2', 'nto', 'ccst']).N;
    expect(r).toMatchObject({ requirementsMet: true, prerequisiteMet: false, met: false });
    expect(run(['cts1', 'dante1', 'e1', 'e2', 'dante2', 'nto', 'ccst']).N.met).toBe(true);
  });

  it('a prerequisite loop or an empty credential is never met', () => {
    const loop = { ...defs, types: [{ ...types[0], prerequisite_id: 'N' }, types[1]] };
    const r = evaluate(loop, { courses: ['cts1', 'dante1', 'e1', 'e2', 'dante2', 'nto', 'ccst'], designations: [] });
    expect(r.B.met).toBe(false);
    expect(r.N.met).toBe(false);
    const empty = evaluate({ types: [{ id: 'X', electives_required: 0 }], links: [], alts: [], coverage: [] }, { courses: [], designations: [] });
    expect(empty.X.met).toBe(false);
  });

  it('handles many overlapping alternatives quickly', () => {
    const many = { types: [{ id: 'A', electives_required: 5, prerequisite_id: null }], links: [], alts: [], coverage: [] };
    const all = [];
    for (let i = 0; i < 12; i++) {
      many.links.push(link('A', `c${i}`, 'core', i));
      for (let j = 0; j < 6; j++) many.alts.push({ credential_type_id: 'A', course_id: `c${i}`, alt_course_id: `x${(i + j) % 15}` });
    }
    for (let i = 0; i < 15; i++) { many.links.push(link('A', `x${i}`, 'elective', 100 + i)); all.push(`x${i}`); }
    const t0 = Date.now();
    const r = evaluate(many, { courses: all, designations: [] }).A;
    expect(Date.now() - t0).toBeLessThan(500);
    expect(r).toMatchObject({ coreMet: 12, electivesCounted: 3, met: false });
  });

  it('electives by hours: counted hours must reach the hours needed; courses without hours add nothing', () => {
    const d = { ...defs, types: [{ ...types[0], electives_required: 0, electives_hours: 12 }, types[1]],
      links: defs.links.map(l => ({ ...l, hours: { e1: 8, e2: 4, e3: null, netplus: 60 }[l.course_id] ?? null })) };
    const run2 = c => evaluate(d, { courses: c, designations: [] }).B;
    expect(run2(['cts1', 'dante1', 'e1', 'e3'])).toMatchObject({ electivesHours: 8, electivesHoursRequired: 12, met: false });
    expect(run2(['cts1', 'dante1', 'e1', 'e2'])).toMatchObject({ electivesHours: 12, met: true });
    expect(run2(['cts1', 'dante1', 'e1', 'e3']).electives.find(e => e.course_id === 'e3')).toMatchObject({ counted: true, hours: null });
  });

  it('when a course could fill a core slot or count as an elective, the arrangement keeps the most elective hours', () => {
    const d = { types: [{ id: 'N', electives_required: 0, electives_hours: 12, prerequisite_id: null }],
      links: [link('N', 'nto', 'core', 1), { ...link('N', 'netplus', 'elective', 2), hours: 60 }, { ...link('N', 'ccna', 'elective', 3), hours: 2 }],
      alts: [{ credential_type_id: 'N', course_id: 'nto', alt_course_id: 'netplus' }, { credential_type_id: 'N', course_id: 'nto', alt_course_id: 'ccna' }], coverage: [] };
    const r = evaluate(d, { courses: ['netplus', 'ccna'], designations: [] }).N;
    expect(r.core[0].satisfied_by).toBe('ccna'); // the 2-hour course fills the slot, leaving Network+'s 60 hours
    expect(r).toMatchObject({ electivesHours: 60, met: true });
  });

  it('an AVIXA credential that meets a whole credential grants it, prerequisite still applies', () => {
    const d = { ...defs, grants: [{ designation_id: 'CTS', credential_type_id: 'B' }, { designation_id: 'ANP', credential_type_id: 'N' }] };
    const go = (c, ds) => evaluate(d, { courses: c, designations: ds });
    expect(go([], ['CTS']).B).toMatchObject({ met: true, granted_by: 'CTS', coreMet: 1 }); // CTS also covers CTS 1 course-by-course
    expect(go([], ['ANP']).N).toMatchObject({ requirementsMet: true, granted_by: 'ANP', prerequisiteMet: false, met: false });
    expect(go([], ['ANP', 'CTS']).N.met).toBe(true);
    expect(go(['cts1', 'dante1', 'e1', 'e2'], ['ANP']).N.met).toBe(true);
    expect(go([], []).B.granted_by).toBeNull();
  });

  it('a higher-level course also counts the lower levels it requires, in chains, and cycles stop', () => {
    const d = { ...defs, implies: [{ course_id: 'dante2', implied_course_id: 'dante1' }, { course_id: 'dante3', implied_course_id: 'dante2' }, { course_id: 'dante1', implied_course_id: 'dante3' }] };
    const go = c => evaluate(d, { courses: c, designations: [] });
    const r = go(['cts1', 'dante2', 'e1', 'e2']);
    expect(r.B.core[1]).toMatchObject({ course_id: 'dante1', met: true, via: 'implied', from: 'dante2' });
    expect(r.B.met).toBe(true);
    expect(r.N.core[1]).toMatchObject({ course_id: 'dante2', via: 'upload' });
    // Level 3 counts 2 and (through 2) 1; the cycle back to 3 does nothing.
    const r3 = go(['cts1', 'dante3', 'e1', 'e2']);
    expect(r3.B.core[1]).toMatchObject({ met: true, via: 'implied', from: 'dante3' });
    expect(r3.N.core[1]).toMatchObject({ met: true, via: 'implied', from: 'dante3' });
    // Its own upload wins over being implied; AVIXA coverage carries on down the chain.
    expect(go(['dante1', 'dante2']).B.core[1].via).toBe('upload');
    const viaAvixa = evaluate({ ...d, coverage: [{ designation_id: 'CTS', course_id: 'dante2' }] }, { courses: [], designations: ['CTS'] });
    expect(viaAvixa.B.core[1]).toMatchObject({ met: true, via: 'implied', from: 'dante2' });
    expect(go([]).B.core[1].met).toBe(false);
  });

  it('CTS-D or CTS-I also counts as CTS (its coverage and what it meets), in chains', () => {
    const d = { ...defs, grants: [{ designation_id: 'CTS', credential_type_id: 'B' }],
      designationImplies: [{ designation_id: 'CTSD', implied_designation_id: 'CTS' }, { designation_id: 'X', implied_designation_id: 'CTSD' }] };
    expect(evaluate(d, { courses: [], designations: ['CTSD'] }).B).toMatchObject({ met: true, granted_by: 'CTS' });
    expect(evaluate(d, { courses: [], designations: ['CTSD'] }).B.core[0]).toMatchObject({ via: 'designation', designation_id: 'CTS' });
    expect(evaluate(d, { courses: [], designations: ['X'] }).B.met).toBe(true);
    expect([...expandDesignations(d, ['X'])]).toEqual(['X', 'CTSD', 'CTS']);
    expect(evaluate(d, { courses: [], designations: ['ANP'] }).B.met).toBe(false);
  });
});
