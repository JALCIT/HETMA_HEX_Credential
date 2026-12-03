-- "Also counts as": finishing a higher-level course counts the lower-level courses it
-- requires (e.g. Q-SYS Level Two also counts Level One). Followed in chains, so Level 3
-- → Level 2 → Level 1 means a Level 3 certificate counts all three. Admins edit these
-- on a course (Admin → Courses & providers → Edit → Also counts as).

create table course_implies (
  course_id text not null references courses (id) on delete cascade,
  implied_course_id text not null references courses (id) on delete cascade,
  primary key (course_id, implied_course_id),
  check (course_id <> implied_course_id)
);
create index course_implies_implied on course_implies (implied_course_id);

insert or ignore into course_implies (course_id, implied_course_id)
with v(hi_name, lo_name) as (values
  ('Q-SYS Level Two (live, on-site or remote)', 'Q-SYS Level One'),
  ('Dante Certification Level 3 (3rd Edition)', 'Dante Certification Level 2 (3rd Edition)'),
  ('Dante Certification Level 2 (3rd Edition)', 'Dante Certification Level 1 (3rd Edition)'),
  ('AV Certification Level 3', 'AV Certification Level 2'),
  ('AV Certification Level 2', 'AV Certification Level 1'),
  ('Pro Audio Learning Path – Level 3', 'Pro Audio Learning Path – Level 2'),
  ('Pro Audio Learning Path – Level 2', 'Pro Audio Learning Path – Level 1'))
select hi.id, lo.id from v
  join courses hi on hi.name = v.hi_name
  join courses lo on lo.name = v.lo_name;
