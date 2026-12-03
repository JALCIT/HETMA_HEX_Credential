-- Dec 2026 program changes:
--  • An AVIXA credential can meet a whole HEx credential: CTS, CTS-D or CTS-I meets all
--    of HEx Basic; ANP meets all of HEx Networking (which still needs HEx Basic first).
--    Per-course AVIXA coverage (designation_courses) stays as an extra option.
--  • Electives are measured in hours: 12 elective hours for each credential.
--  • AVIXA credentials get their own Mighty badges while a member's proof is current.

alter table credential_types add column electives_hours real check (electives_hours is null or electives_hours between 0 and 500);
update credential_types set electives_hours = 12, electives_required = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now');

alter table designations add column badge_id text check (badge_id is null or (badge_id glob '[1-9]*' and badge_id not glob '*[^0-9]*' and length(badge_id) <= 18));

-- Holding a current AVIXA credential meets every requirement of these HEx credentials.
create table designation_grants (
  designation_id text not null references designations (id) on delete cascade,
  credential_type_id text not null references credential_types (id) on delete cascade,
  primary key (designation_id, credential_type_id)
);
insert into designation_grants (designation_id, credential_type_id)
  select d.id, t.id from designations d join credential_types t
   where (d.code in ('CTS', 'CTS-D', 'CTS-I') and t.key = 'basic') or (d.code = 'ANP' and t.key = 'networking');

-- Mighty badge state for each member's AVIXA credentials (desired = proof is current).
create table member_designations (
  user_id text not null references users (id) on delete cascade,
  designation_id text not null references designations (id) on delete cascade,
  badge_desired integer not null default 0 check (badge_desired in (0, 1)),
  badge_awarded integer not null default 0 check (badge_awarded in (0, 1)),
  badge_synced_at text,
  badge_error text check (length(badge_error) <= 500),
  updated_at text not null,
  primary key (user_id, designation_id)
);
