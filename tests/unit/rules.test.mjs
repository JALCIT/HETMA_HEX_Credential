import { describe, it, expect } from 'vitest';
import { evaluate } from '../../worker/lib/rules.js';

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
});
