-- One AVIXA credential that requires another: CTS-D and CTS-I both require a CTS, so
-- current proof of either also counts as holding CTS (its coverage, what it meets and
-- its Mighty badge) for as long as that proof is current. Followed in chains.
create table designation_implies (
  designation_id text not null references designations (id) on delete cascade,
  implied_designation_id text not null references designations (id) on delete cascade,
  primary key (designation_id, implied_designation_id),
  check (designation_id <> implied_designation_id)
);

insert or ignore into designation_implies (designation_id, implied_designation_id)
select hi.id, lo.id from designations hi join designations lo on lo.code = 'CTS' where hi.code in ('CTS-D', 'CTS-I');
