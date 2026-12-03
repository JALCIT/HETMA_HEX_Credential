-- Courses members suggest ("Notice a valuable course missing?"). Admins review them in
-- Admin → Suggestions: add the course (which links it here) or decline with a note.
create table course_suggestions (
  id text primary key,
  user_id text not null references users (id) on delete cascade,
  name text not null,
  url text not null,
  provider text,
  cost text,
  credential_type_id text references credential_types (id) on delete set null, -- null = not sure
  role text check (role in ('core', 'elective')),                             -- null = not sure
  notes text,
  status text not null default 'new' check (status in ('new', 'added', 'declined')),
  course_id text references courses (id) on delete set null,
  reviewed_by text references users (id) on delete set null,
  reviewed_at text,
  review_note text,
  created_at text not null
);
create index course_suggestions_status on course_suggestions (status, created_at);
create index course_suggestions_user on course_suggestions (user_id, created_at);
