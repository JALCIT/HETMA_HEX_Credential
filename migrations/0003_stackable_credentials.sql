-- Stackable credentials (Dec 2026): HEx Basic, HEx Networking and HEx Audio replace the
-- single credential built from competency areas. Each credential has core courses
-- (every one needed; a core course can list other courses accepted instead) and a pool
-- of electives (a set number needed). AVIXA credentials (CTS, CTS-D, CTS-I, ANP) that a
-- member holds can cover courses. One upload counts toward every credential that uses
-- the course, but within one credential a course counts only once.
-- The old area-based tables are replaced; the live database had no uploads when this ran.

drop table if exists credentials;
drop table if exists submissions;
drop table if exists provider_areas;
drop table if exists competency_areas;
delete from providers;

create table credential_types (
  id text primary key,
  key text not null unique check (length(key) between 1 and 30 and key not glob '*[^a-z0-9_-]*'),
  name text not null check (length(trim(name)) between 1 and 80),
  description text check (length(description) <= 1000),
  sort_order integer not null default 100,
  electives_required integer not null default 0 check (electives_required between 0 and 50),
  prerequisite_id text references credential_types (id) on delete set null,
  badge_id text check (badge_id is null or (badge_id glob '[1-9]*' and badge_id not glob '*[^0-9]*' and length(badge_id) <= 18)),
  created_at text not null,
  updated_at text not null,
  check (prerequisite_id is null or prerequisite_id <> id)
);

create table courses (
  id text primary key,
  provider_id text not null references providers (id) on delete restrict,
  name text not null check (length(trim(name)) between 1 and 200),
  url text check (url is null or (length(url) <= 500 and url like 'https://%')),
  hours real check (hours is null or hours between 0 and 1000),   -- planning hours
  notes text check (length(notes) <= 1000),                        -- staff only
  is_active integer not null default 1 check (is_active in (0, 1)),
  created_at text not null,
  updated_at text not null,
  unique (provider_id, name)
);

-- Where a course sits in each credential: core (required) or elective.
create table credential_courses (
  credential_type_id text not null references credential_types (id) on delete cascade,
  course_id text not null references courses (id) on delete cascade,
  role text not null check (role in ('core', 'elective')),
  label text check (label is null or length(trim(label)) between 1 and 120),  -- e.g. "DSP platform (choose one)"
  sort_order integer not null default 100,
  primary key (credential_type_id, course_id)
);
create index credential_courses_course on credential_courses (course_id);

-- Other courses accepted instead of a core course (in that credential only).
create table core_alternatives (
  credential_type_id text not null,
  course_id text not null,
  alt_course_id text not null references courses (id) on delete cascade,
  primary key (credential_type_id, course_id, alt_course_id),
  foreign key (credential_type_id, course_id) references credential_courses (credential_type_id, course_id) on delete cascade,
  check (alt_course_id <> course_id)
);

-- AVIXA credentials members can hold, and the courses each one covers.
create table designations (
  id text primary key,
  code text not null unique check (length(code) between 1 and 20),
  name text not null check (length(trim(name)) between 1 and 120),
  sort_order integer not null default 100
);
create table designation_courses (
  designation_id text not null references designations (id) on delete cascade,
  course_id text not null references courses (id) on delete cascade,
  primary key (designation_id, course_id)
);
create index designation_courses_course on designation_courses (course_id);

-- One uploaded certificate: either a course certificate or proof of an AVIXA credential
-- (which must have an expiry date, since AVIXA credentials are renewed).
create table submissions (
  id text primary key,
  user_id text not null references users (id) on delete cascade,
  course_id text references courses (id) on delete restrict,
  designation_id text references designations (id) on delete restrict,
  completion_date text not null,
  expires_on text,
  file_key text not null unique,                         -- R2 object key: <user id>/<uuid>.<pdf|png|jpg>
  file_name text not null check (length(trim(file_name)) between 1 and 200),
  file_type text not null check (file_type in ('application/pdf', 'image/png', 'image/jpeg')),
  file_size integer not null check (file_size between 1 and 10485760),
  attested_at text not null,
  status text not null default 'active' check (status in ('active', 'revoked')),
  verified_at text,
  verified_by text references users (id) on delete set null,
  revoked_at text,
  revoked_by text references users (id) on delete set null,
  revoke_reason text check (length(revoke_reason) <= 1000),
  submitted_at text not null,
  check ((course_id is null) <> (designation_id is null)),
  check (designation_id is null or expires_on is not null),
  check (expires_on is null or expires_on >= completion_date),
  check ((status = 'revoked') = (revoked_at is not null)),
  check (status = 'active' or verified_at is null)
);
create index submissions_user on submissions (user_id, status);
create index submissions_review on submissions (status, verified_at, submitted_at);

-- One row per member per credential once earned. none/active/inactive as before:
-- inactive = was active, then an upload was revoked or expired, or a requirement changed.
create table member_credentials (
  user_id text not null references users (id) on delete cascade,
  credential_type_id text not null references credential_types (id) on delete restrict,
  slug text unique check (slug is null or (length(slug) = 24 and slug not glob '*[^0-9a-f]*')),
  status text not null default 'none' check (status in ('none', 'active', 'inactive')),
  first_earned_at text,
  earned_at text,
  ended_at text,
  badge_desired integer not null default 0 check (badge_desired in (0, 1)),   -- follows status
  badge_awarded integer not null default 0 check (badge_awarded in (0, 1)),   -- what Mighty had at the last good sync
  badge_synced_at text,
  badge_error text check (length(badge_error) <= 500),
  updated_at text not null,
  primary key (user_id, credential_type_id)
);
create index member_credentials_badges on member_credentials (badge_desired, badge_awarded);

-- Starting program data, from HEX_Training_Resources.xlsx (Dec 2026). Admins change it in Admin → Credentials and Admin → Courses.

insert into providers (id, name, created_at) values
  ('914ea0d4-5294-4d7d-b550-b04c33399906', 'AVIXA', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('aa277274-a61f-4a7b-a289-912ccceb80f7', 'AVIXA / Microsoft', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('87c3aaa7-2d95-4dc3-8494-546dae525984', 'Atlona', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('214fb877-3f26-4387-a2b4-2fdb8f98bc75', 'Audinate', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('aaee8de5-fe4f-4291-ab95-7973b7aaa885', 'BICSI', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('1e575c87-9cd4-40fc-aba0-a9fa8ded39ee', 'Biamp', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('840d9a40-3200-4c6b-9950-fdabf69b1909', 'CEDIA', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('2c6eab13-86a6-4225-8bc0-77651d3a2f7e', 'Cisco', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('cf9bd938-59ac-404a-aa58-1e007bad0621', 'CompTIA', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('3929bbab-9d2a-453d-aa14-b2d773ec4999', 'Crestron', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('2d8d5d9f-298a-4416-b7e1-8ce82e1a8f63', 'Extron', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('50cfbb4b-ac03-4358-9ac9-b66ec9c35a15', 'HDBaseT Alliance', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('89e34d93-9d0a-4e6d-bdc2-d5ca5577da48', 'Harman', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('bd1390ec-8843-4c82-aa51-2fb161b3617d', 'Kramer', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('f1a5de74-a313-4d55-9ba5-a57b4128db58', 'Legrand', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('a1b14c9a-5325-462f-bc36-60ca6af57b4c', 'Liberty', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('2bff173e-e731-4897-8882-89fd3017ef6d', 'Microsoft', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('4fabda72-a503-402c-9eee-530fa0e7da9a', 'Netgear', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('cbe6bf50-ca18-48b3-9712-8845418244ba', 'OSHA', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('3c23150b-a3d7-4ddf-9f1d-0f4d5627c6d8', 'Q-SYS', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('ca46d996-00ef-486f-ac3e-50a8ef1cdf33', 'SDVoE Alliance', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('ff07a376-b9fd-44f4-973e-c0196c82b637', 'Shure', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('3eca5829-3390-4c0b-b9fd-580e38d170f4', 'Symetrix', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('aff88800-9cf6-4372-b244-1071c5df4c1e', 'SynAudCon', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

insert into courses (id, provider_id, name, url, hours, notes, created_at, updated_at) values
  ('aedf581e-8cd2-45b2-91bd-d1efe0e3a2f5', '2d8d5d9f-298a-4416-b7e1-8ce82e1a8f63', 'AV Associate', 'https://www.extron.com/article/avassociate', 27, 'Extron charges a certification fee (contact rep); decide whether course completion alone counts.', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('428ca2ab-f176-4f01-b9bf-d202b2fc6447', '214fb877-3f26-4387-a2b4-2fdb8f98bc75', 'Dante Certification Level 1 (3rd Edition)', 'https://www.getdante.com/resources/training/dante-certification-program/', 5.5, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('df0dcb8d-e9c7-404f-9ec0-8b1a6651afad', '214fb877-3f26-4387-a2b4-2fdb8f98bc75', 'Dante Certification Level 2 (3rd Edition)', 'https://www.getdante.com/resources/training/dante-certification-program/', 8, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('e3ad9510-dd1f-44a4-a9d9-afba6ecf54bf', '214fb877-3f26-4387-a2b4-2fdb8f98bc75', 'Dante Certification Level 3 (3rd Edition)', 'https://www.getdante.com/resources/training/dante-certification-program/', 6.25, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('af445cbb-4e48-4d6a-82c4-8e780d6a7b38', '214fb877-3f26-4387-a2b4-2fdb8f98bc75', 'Dante Domain Manager Administrator Certification', null, 2.75, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('a4ac1f1b-fe72-4487-8e15-6abc89cee46b', '914ea0d4-5294-4d7d-b550-b04c33399906', 'CTS 1: AV Technology', 'https://www.avixa.org/training-certification/courses/cts-1-av-technology', 9, 'Hours estimated; free with AVIXA Elite membership.', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('e6db3e87-2b34-4d81-99f7-a78497cfaa13', '914ea0d4-5294-4d7d-b550-b04c33399906', 'CTS 2: Applied AV and AV Project Process', 'https://www.avixa.org/training-certification/courses/cts-2-applied-av-and-av-project-process', 8, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('8fe95d26-19b2-4214-9f00-151fa9d26482', '914ea0d4-5294-4d7d-b550-b04c33399906', 'Quick Start: Onboarding the AV Industry', 'https://www.avixa.org/training-section', 4, 'Hours not published (4 is a placeholder). Requires AVIXA Premium or Elite.', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('b28e7716-3b17-49f5-8801-3ff0daa43494', '914ea0d4-5294-4d7d-b550-b04c33399906', 'Math Basics', 'https://www.avixa.org/training-certification/courses/math-basics', 3, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('45229852-0f77-4d6e-b4fc-f34850ed1f01', '914ea0d4-5294-4d7d-b550-b04c33399906', 'Networking Technology Online', 'https://www.avixa.org/training-section/on-demand-training/Networking-Technology-Online', 22.5, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('b9f9261d-314d-4b68-933a-04e448dda2b4', '914ea0d4-5294-4d7d-b550-b04c33399906', 'AVoIP Foundations', 'https://www.avixa.org/training-certification/courses/avoip-foundations', 12, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('1aa36042-c820-48fc-8eac-1d530a49d229', 'aa277274-a61f-4a7b-a289-912ccceb80f7', 'Microsoft Teams Rooms Fundamentals', 'https://www.avixa.org/training-certification/training-catalog', 1.75, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('830f080e-a930-48d4-a831-9f1f5e441a7b', '89e34d93-9d0a-4e6d-bdc2-d5ca5577da48', 'Audio Essentials | Core Curriculum', null, 1, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('329b815f-06b3-451f-b0d6-255fbc0ef1ff', '89e34d93-9d0a-4e6d-bdc2-d5ca5577da48', 'Video Essentials | Core Curriculum', null, 1, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('4811bbc3-3992-43b5-a6ab-162e5847514f', '89e34d93-9d0a-4e6d-bdc2-d5ca5577da48', 'Networking Essentials | Core Curriculum', 'https://training.harmanpro.com/course/view.php?id=827', 1.5, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('8865cf80-cf7d-41a9-b049-9d055d3da58c', '89e34d93-9d0a-4e6d-bdc2-d5ca5577da48', 'AMX Certifications (incl. N-Series / SVSi)', 'https://training.harmanpro.com/mod/page/view.php?id=412', null, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('443c5491-afc5-4f1f-adfb-0a4c0e078ac7', '4fabda72-a503-402c-9eee-530fa0e7da9a', 'AV Certification Level 1', 'https://academy.netgear.com/', 6, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('d48e69b5-9fbf-4d3d-b1b1-b9c17d0cb126', '4fabda72-a503-402c-9eee-530fa0e7da9a', 'AV Certification Level 2', 'https://academy.netgear.com/', 6, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('ae9536a2-56cd-4562-991e-97030e8e66d7', '4fabda72-a503-402c-9eee-530fa0e7da9a', 'AV Certification Level 3', 'https://academy.netgear.com/', 5, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('09838556-184f-4eee-b30a-57e680dc8cd1', 'ff07a376-b9fd-44f4-973e-c0196c82b637', 'Pro Audio Learning Path – Level 1', 'https://www.shure.com/en-US/shure-academy/certification', 4.5, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('533931d4-a036-4d55-ba5a-47ca96971df9', 'ff07a376-b9fd-44f4-973e-c0196c82b637', 'Pro Audio Learning Path – Level 2', 'https://www.shure.com/en-US/shure-academy/certification', 7, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('11524ed9-1d94-4890-825c-a7d2740f8c6d', 'ff07a376-b9fd-44f4-973e-c0196c82b637', 'Pro Audio Learning Path – Level 3', 'https://www.shure.com/en-US/shure-academy/certification', 14, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('01757cfd-2b39-43cb-bc6e-849a096ac6c2', 'ff07a376-b9fd-44f4-973e-c0196c82b637', 'Collaboration and Conferencing Certification', 'https://www.shure.com/en-US/shure-academy/certification', 4, 'Hours not published (4 is a placeholder).', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('2530513e-3f2c-449e-8a9f-8fbf2c9178dc', '3c23150b-a3d7-4ddf-9f1d-0f4d5627c6d8', 'Q-SYS Level Zero', 'https://training.qsc.com/', null, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('c45f87ea-c7f2-4320-b4b7-c363443a3178', '3c23150b-a3d7-4ddf-9f1d-0f4d5627c6d8', 'Q-SYS Level One', 'https://training.qsc.com/mod/page/view.php?id=560', 16, 'Hours estimated.', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('8262586d-6b37-4ba7-afaf-509fc3bf3fc3', '3c23150b-a3d7-4ddf-9f1d-0f4d5627c6d8', 'Q-SYS Level Two (live, on-site or remote)', 'https://training.qsc.com/mod/facetoface/view.php?f=4', 8, 'Prerequisites: Q-SYS Level One + Control 101.', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('1bf60515-f1e3-4a26-a83c-37d85ece2bdb', 'bd1390ec-8843-4c82-aa51-2fb161b3617d', 'AV Fundamentals', 'https://www1.kramerav.com/us/academy/certification/av-fundamentals', 1, 'Not re-verified (site blocked automated check).', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('8a1974fb-2c7b-40a0-a7a2-8863427829cc', 'f1a5de74-a313-4d55-9ba5-a57b4128db58', 'Legrand University – Audio Visual Campus', 'https://go.bluevolt.com/legrand/s/categorydetail/31457/av-university', null, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('6ae262a2-4d1b-4c6b-894a-52bfe16f77a7', '50cfbb4b-ac03-4358-9ac9-b66ec9c35a15', 'HDBaseT Master Program', 'https://experts.hdbaset.org/', 4, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('8f9f8897-82eb-4c3f-aea7-5600fae7f670', 'ca46d996-00ef-486f-ac3e-50a8ef1cdf33', 'SDVoE Design Partner Certification', 'https://academy.sdvoe.org/', null, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('bb87de9d-d37c-406d-8ada-e95924e60943', 'aff88800-9cf6-4372-b244-1071c5df4c1e', 'Course 50 - How Sound Systems Work', 'https://www.prosoundtraining.com/how-sound-systems-work/', 12, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('5e728318-6f9a-4c59-a350-275b75539dd8', 'aff88800-9cf6-4372-b244-1071c5df4c1e', 'Course 100 - Principles of Audio', 'https://www.prosoundtraining.com/principles-of-audio/', 16, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('e0017948-67ee-45c3-93f7-6374a031bd68', 'aff88800-9cf6-4372-b244-1071c5df4c1e', 'Course 110 - Transformer-Distributed Loudspeaker Systems', 'https://www.prosoundtraining.com/transformer-distributed-loudspeaker-systems/', 9, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('443d4c36-d7a0-4588-a3d9-a275c2a84951', 'aff88800-9cf6-4372-b244-1071c5df4c1e', 'Course 120 - Digital Signal Processing', 'https://www.prosoundtraining.com/digital-signal-processing/', 12, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('47cd90bb-fc20-4b94-9a97-6da195afd46f', 'aff88800-9cf6-4372-b244-1071c5df4c1e', 'Course 130 - Equalization', 'https://www.prosoundtraining.com/equalization/', 18, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('7eeaea9b-715d-48e6-afd2-ea19a8fa12d7', 'aff88800-9cf6-4372-b244-1071c5df4c1e', 'Course 140 - Speech Intelligibility for Public Address Systems', 'https://www.prosoundtraining.com/speech-intelligibility-for-public-address-systems/', 14, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('b823d175-5003-4fa6-97fe-21ff540406a5', 'aff88800-9cf6-4372-b244-1071c5df4c1e', 'Course 200 - Signal Chain Optimization', 'https://www.prosoundtraining.com/signal-chain-optimization/', 18, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('4c0ef608-5ae2-40e9-91f9-9654093ae654', 'aff88800-9cf6-4372-b244-1071c5df4c1e', 'Sound System Design – Direct Field', 'https://www.prosoundtraining.com/sound-system-design-direct-field/', 18, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('19050e95-6ad4-4a32-bef8-16524ce9de88', '840d9a40-3200-4c6b-9950-fdabf69b1909', 'CIT – Cabling & Infrastructure Technician', 'https://cedia.org/smart-home-professionals/certifications/cit-certification/', null, 'Exam only.', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('8199100a-a556-4a55-9ece-bc6d0d8308b3', '840d9a40-3200-4c6b-9950-fdabf69b1909', 'RNS – Residential Networking Specialist', 'https://cedia.org/smart-home-professionals/certifications/residential-networking-specialist-certification/', null, 'Exam only.', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('5ceac1f5-9988-4675-b01d-3cb7e5634fdb', 'cbe6bf50-ca18-48b3-9712-8845418244ba', 'OSHA 10 – Construction', 'https://www.osha.gov/training/outreach', 10, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('24b4b0a9-3b36-4b96-9652-a5a4a518e220', '3929bbab-9d2a-453d-aa14-b2d773ec4999', 'Technician Track', 'https://trainingapps.crestron.com/BrowseTracks/8', null, 'Crestron launches a new LMS in Nov 2026; link may change.', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('97efe1cc-bec3-4af6-b58f-fa0092da16b8', '3929bbab-9d2a-453d-aa14-b2d773ec4999', 'DM NVX Technology – Certified Designer / Certified Engineer', 'https://www.crestron.com/Training-Events/Training', null, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('15f4194f-e16a-45fd-8af6-122af0c7ca51', '87c3aaa7-2d95-4dc3-8494-546dae525984', 'Atlona Academy', 'https://atlona.litmos.com/home/library', null, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('f9d8f96e-e39d-4411-b2b0-8e4563509582', 'a1b14c9a-5325-462f-bc36-60ca6af57b4c', 'Liberty AV e-Learning (webinars + training modules)', 'https://secure.libertycable.com/e-learning', null, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('5ce44a3e-8c6a-4b46-ab90-c9b2fe73700e', '2d8d5d9f-298a-4416-b7e1-8ce82e1a8f63', 'Extron Network AV Specialist', 'https://www.extron.com/training/', 16, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('90a4a6ef-060c-4e41-bdae-4491619dcd91', '2d8d5d9f-298a-4416-b7e1-8ce82e1a8f63', 'Extron ProDSP Specialist', 'https://www.extron.com/training/', 6, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('eed5de0c-5764-4ef2-b2d0-bfa024140717', '2c6eab13-86a6-4225-8bc0-77651d3a2f7e', 'CCST – Cisco Certified Support Technician Networking', 'https://www.cisco.com/site/us/en/learn/training-certifications/exams/ccst-networking.html', 30, 'Hours estimated.', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('2ea75bfc-17b3-40f7-9b36-713592fb3295', '2c6eab13-86a6-4225-8bc0-77651d3a2f7e', 'CCNA (200-301)', 'https://www.cisco.com/site/us/en/learn/training-certifications/exams/ccna.html', 120, 'Hours estimated.', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('7e183028-678b-4018-a42d-dadd9878c1fc', 'cf9bd938-59ac-404a-aa58-1e007bad0621', 'Security+ (SY0-701)', 'https://www.comptia.org/en-us/certifications/security/', 60, 'Hours estimated. New version (SY0-801) Nov 17, 2026.', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('3073b85a-991d-4233-90b1-6942d3311758', 'cf9bd938-59ac-404a-aa58-1e007bad0621', 'Network+ (N10-009)', 'https://www.comptia.org/en-us/certifications/network/', 60, 'Hours estimated.', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('94823ee7-86a2-4983-86ba-dcc8449b05b3', '2bff173e-e731-4897-8882-89fd3017ef6d', 'Microsoft 365 Certified: Collaboration Communications Systems Engineer Associate (MS-721)', 'https://learn.microsoft.com/en-us/credentials/certifications/m365-collaboration-communications-systems-engineer/', 15, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('3a18f0db-c3f4-427c-ad62-63686442d6ec', 'aaee8de5-fe4f-4291-ab95-7973b7aaa885', 'BICSI Installer 1 (INST1) Certificate', 'https://www.bicsi.org/certifications/certification-types/cabling-installation/installer-1-inst1/', null, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('8e012879-1447-49d5-b341-17e1c7aa09dd', '1e575c87-9cd4-40fc-aba0-a9fa8ded39ee', 'Tesira 101', 'https://training.biamp.com/', null, 'Confirm course name in the new Biamp training portal.', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('0b3170ff-f757-4dc5-a09d-a2042da626e3', '1e575c87-9cd4-40fc-aba0-a9fa8ded39ee', 'TesiraForte', 'https://training.biamp.com/', null, 'Confirm course is still offered in the new Biamp training portal.', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('531e4ca6-fa66-4d3c-be77-e21d0b5281da', '3eca5829-3390-4c0b-b9fd-580e38d170f4', 'Integrator Series Basic Training', 'https://www.symetrix.co/training', null, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

insert into credential_types (id, key, name, description, sort_order, electives_required, prerequisite_id, badge_id, created_at, updated_at) values
  ('fe5a427b-725e-4e8b-b4e2-1794795e98d4', 'basic', 'HEx Basic', 'Foundation credential for all HEx holders. Required before HEx Networking or HEx Audio.', 10, 4, null, '25410134', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('7b10beeb-a114-4e4a-84c8-60bc6675f7d8', 'networking', 'HEx Networking', 'Managed AV networks, AV-over-IP and enterprise-scale Dante. Requires HEx Basic.', 20, 3, 'fe5a427b-725e-4e8b-b4e2-1794795e98d4', null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('e44f20fd-82ba-4af3-8201-b33e6375bd3e', 'audio', 'HEx Audio', 'Audio principles, networked audio, microphones and conferencing, and one DSP platform. Requires HEx Basic.', 30, 3, 'fe5a427b-725e-4e8b-b4e2-1794795e98d4', null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

insert into credential_courses (credential_type_id, course_id, role, label, sort_order) values
  ('fe5a427b-725e-4e8b-b4e2-1794795e98d4', 'aedf581e-8cd2-45b2-91bd-d1efe0e3a2f5', 'core', null, 10),
  ('fe5a427b-725e-4e8b-b4e2-1794795e98d4', '428ca2ab-f176-4f01-b9bf-d202b2fc6447', 'core', null, 20),
  ('fe5a427b-725e-4e8b-b4e2-1794795e98d4', 'a4ac1f1b-fe72-4487-8e15-6abc89cee46b', 'core', null, 30),
  ('fe5a427b-725e-4e8b-b4e2-1794795e98d4', '8fe95d26-19b2-4214-9f00-151fa9d26482', 'core', null, 40),
  ('fe5a427b-725e-4e8b-b4e2-1794795e98d4', '830f080e-a930-48d4-a831-9f1f5e441a7b', 'core', null, 50),
  ('fe5a427b-725e-4e8b-b4e2-1794795e98d4', '329b815f-06b3-451f-b0d6-255fbc0ef1ff', 'core', null, 60),
  ('fe5a427b-725e-4e8b-b4e2-1794795e98d4', '4811bbc3-3992-43b5-a6ab-162e5847514f', 'core', null, 70),
  ('fe5a427b-725e-4e8b-b4e2-1794795e98d4', '443c5491-afc5-4f1f-adfb-0a4c0e078ac7', 'core', null, 80),
  ('fe5a427b-725e-4e8b-b4e2-1794795e98d4', '09838556-184f-4eee-b30a-57e680dc8cd1', 'elective', null, 90),
  ('fe5a427b-725e-4e8b-b4e2-1794795e98d4', '2530513e-3f2c-449e-8a9f-8fbf2c9178dc', 'elective', null, 100),
  ('fe5a427b-725e-4e8b-b4e2-1794795e98d4', 'c45f87ea-c7f2-4320-b4b7-c363443a3178', 'elective', null, 110),
  ('fe5a427b-725e-4e8b-b4e2-1794795e98d4', '1bf60515-f1e3-4a26-a83c-37d85ece2bdb', 'elective', null, 120),
  ('fe5a427b-725e-4e8b-b4e2-1794795e98d4', '8a1974fb-2c7b-40a0-a7a2-8863427829cc', 'elective', null, 130),
  ('fe5a427b-725e-4e8b-b4e2-1794795e98d4', '6ae262a2-4d1b-4c6b-894a-52bfe16f77a7', 'elective', null, 140),
  ('fe5a427b-725e-4e8b-b4e2-1794795e98d4', '1aa36042-c820-48fc-8eac-1d530a49d229', 'elective', null, 150),
  ('fe5a427b-725e-4e8b-b4e2-1794795e98d4', 'b28e7716-3b17-49f5-8801-3ff0daa43494', 'elective', null, 160),
  ('fe5a427b-725e-4e8b-b4e2-1794795e98d4', 'bb87de9d-d37c-406d-8ada-e95924e60943', 'elective', null, 170),
  ('fe5a427b-725e-4e8b-b4e2-1794795e98d4', 'e6db3e87-2b34-4d81-99f7-a78497cfaa13', 'elective', null, 180),
  ('fe5a427b-725e-4e8b-b4e2-1794795e98d4', '19050e95-6ad4-4a32-bef8-16524ce9de88', 'elective', null, 190),
  ('fe5a427b-725e-4e8b-b4e2-1794795e98d4', '5ceac1f5-9988-4675-b01d-3cb7e5634fdb', 'elective', null, 200),
  ('fe5a427b-725e-4e8b-b4e2-1794795e98d4', '24b4b0a9-3b36-4b96-9652-a5a4a518e220', 'elective', null, 210),
  ('fe5a427b-725e-4e8b-b4e2-1794795e98d4', '15f4194f-e16a-45fd-8af6-122af0c7ca51', 'elective', null, 220),
  ('fe5a427b-725e-4e8b-b4e2-1794795e98d4', 'f9d8f96e-e39d-4411-b2b0-8e4563509582', 'elective', null, 230),
  ('7b10beeb-a114-4e4a-84c8-60bc6675f7d8', 'df0dcb8d-e9c7-404f-9ec0-8b1a6651afad', 'core', null, 10),
  ('7b10beeb-a114-4e4a-84c8-60bc6675f7d8', 'e3ad9510-dd1f-44a4-a9d9-afba6ecf54bf', 'core', null, 20),
  ('7b10beeb-a114-4e4a-84c8-60bc6675f7d8', 'd48e69b5-9fbf-4d3d-b1b1-b9c17d0cb126', 'core', null, 30),
  ('7b10beeb-a114-4e4a-84c8-60bc6675f7d8', 'ae9536a2-56cd-4562-991e-97030e8e66d7', 'core', null, 40),
  ('7b10beeb-a114-4e4a-84c8-60bc6675f7d8', '45229852-0f77-4d6e-b4fc-f34850ed1f01', 'core', null, 50),
  ('7b10beeb-a114-4e4a-84c8-60bc6675f7d8', 'b9f9261d-314d-4b68-933a-04e448dda2b4', 'core', null, 60),
  ('7b10beeb-a114-4e4a-84c8-60bc6675f7d8', 'af445cbb-4e48-4d6a-82c4-8e780d6a7b38', 'elective', null, 70),
  ('7b10beeb-a114-4e4a-84c8-60bc6675f7d8', '6ae262a2-4d1b-4c6b-894a-52bfe16f77a7', 'elective', null, 80),
  ('7b10beeb-a114-4e4a-84c8-60bc6675f7d8', '8f9f8897-82eb-4c3f-aea7-5600fae7f670', 'elective', null, 90),
  ('7b10beeb-a114-4e4a-84c8-60bc6675f7d8', '97efe1cc-bec3-4af6-b58f-fa0092da16b8', 'elective', null, 100),
  ('7b10beeb-a114-4e4a-84c8-60bc6675f7d8', '5ce44a3e-8c6a-4b46-ab90-c9b2fe73700e', 'elective', null, 110),
  ('7b10beeb-a114-4e4a-84c8-60bc6675f7d8', '8865cf80-cf7d-41a9-b049-9d055d3da58c', 'elective', null, 120),
  ('7b10beeb-a114-4e4a-84c8-60bc6675f7d8', 'eed5de0c-5764-4ef2-b2d0-bfa024140717', 'elective', null, 130),
  ('7b10beeb-a114-4e4a-84c8-60bc6675f7d8', '7e183028-678b-4018-a42d-dadd9878c1fc', 'elective', null, 140),
  ('7b10beeb-a114-4e4a-84c8-60bc6675f7d8', '94823ee7-86a2-4983-86ba-dcc8449b05b3', 'elective', null, 150),
  ('7b10beeb-a114-4e4a-84c8-60bc6675f7d8', '8199100a-a556-4a55-9ece-bc6d0d8308b3', 'elective', null, 160),
  ('7b10beeb-a114-4e4a-84c8-60bc6675f7d8', '3a18f0db-c3f4-427c-ad62-63686442d6ec', 'elective', null, 170),
  ('7b10beeb-a114-4e4a-84c8-60bc6675f7d8', '3073b85a-991d-4233-90b1-6942d3311758', 'elective', null, 180),
  ('e44f20fd-82ba-4af3-8201-b33e6375bd3e', '5e728318-6f9a-4c59-a350-275b75539dd8', 'core', null, 10),
  ('e44f20fd-82ba-4af3-8201-b33e6375bd3e', 'df0dcb8d-e9c7-404f-9ec0-8b1a6651afad', 'core', null, 20),
  ('e44f20fd-82ba-4af3-8201-b33e6375bd3e', '533931d4-a036-4d55-ba5a-47ca96971df9', 'core', null, 30),
  ('e44f20fd-82ba-4af3-8201-b33e6375bd3e', '01757cfd-2b39-43cb-bc6e-849a096ac6c2', 'core', null, 40),
  ('e44f20fd-82ba-4af3-8201-b33e6375bd3e', 'c45f87ea-c7f2-4320-b4b7-c363443a3178', 'core', 'DSP platform (choose one)', 50),
  ('e44f20fd-82ba-4af3-8201-b33e6375bd3e', '443d4c36-d7a0-4588-a3d9-a275c2a84951', 'elective', null, 60),
  ('e44f20fd-82ba-4af3-8201-b33e6375bd3e', '47cd90bb-fc20-4b94-9a97-6da195afd46f', 'elective', null, 70),
  ('e44f20fd-82ba-4af3-8201-b33e6375bd3e', '7eeaea9b-715d-48e6-afd2-ea19a8fa12d7', 'elective', null, 80),
  ('e44f20fd-82ba-4af3-8201-b33e6375bd3e', 'e0017948-67ee-45c3-93f7-6374a031bd68', 'elective', null, 90),
  ('e44f20fd-82ba-4af3-8201-b33e6375bd3e', 'b823d175-5003-4fa6-97fe-21ff540406a5', 'elective', null, 100),
  ('e44f20fd-82ba-4af3-8201-b33e6375bd3e', '4c0ef608-5ae2-40e9-91f9-9654093ae654', 'elective', null, 110),
  ('e44f20fd-82ba-4af3-8201-b33e6375bd3e', '8262586d-6b37-4ba7-afaf-509fc3bf3fc3', 'elective', null, 120),
  ('e44f20fd-82ba-4af3-8201-b33e6375bd3e', 'e3ad9510-dd1f-44a4-a9d9-afba6ecf54bf', 'elective', null, 130),
  ('e44f20fd-82ba-4af3-8201-b33e6375bd3e', 'af445cbb-4e48-4d6a-82c4-8e780d6a7b38', 'elective', null, 140),
  ('e44f20fd-82ba-4af3-8201-b33e6375bd3e', '0b3170ff-f757-4dc5-a09d-a2042da626e3', 'elective', null, 150),
  ('e44f20fd-82ba-4af3-8201-b33e6375bd3e', '90a4a6ef-060c-4e41-bdae-4491619dcd91', 'elective', null, 160);

insert into core_alternatives (credential_type_id, course_id, alt_course_id) values
  ('7b10beeb-a114-4e4a-84c8-60bc6675f7d8', '45229852-0f77-4d6e-b4fc-f34850ed1f01', '3073b85a-991d-4233-90b1-6942d3311758'),
  ('7b10beeb-a114-4e4a-84c8-60bc6675f7d8', '45229852-0f77-4d6e-b4fc-f34850ed1f01', '2ea75bfc-17b3-40f7-9b36-713592fb3295'),
  ('7b10beeb-a114-4e4a-84c8-60bc6675f7d8', 'b9f9261d-314d-4b68-933a-04e448dda2b4', '8f9f8897-82eb-4c3f-aea7-5600fae7f670'),
  ('e44f20fd-82ba-4af3-8201-b33e6375bd3e', '5e728318-6f9a-4c59-a350-275b75539dd8', 'b823d175-5003-4fa6-97fe-21ff540406a5'),
  ('e44f20fd-82ba-4af3-8201-b33e6375bd3e', '533931d4-a036-4d55-ba5a-47ca96971df9', '11524ed9-1d94-4890-825c-a7d2740f8c6d'),
  ('e44f20fd-82ba-4af3-8201-b33e6375bd3e', 'c45f87ea-c7f2-4320-b4b7-c363443a3178', '8e012879-1447-49d5-b341-17e1c7aa09dd'),
  ('e44f20fd-82ba-4af3-8201-b33e6375bd3e', 'c45f87ea-c7f2-4320-b4b7-c363443a3178', '531e4ca6-fa66-4d3c-be77-e21d0b5281da'),
  ('e44f20fd-82ba-4af3-8201-b33e6375bd3e', 'c45f87ea-c7f2-4320-b4b7-c363443a3178', '90a4a6ef-060c-4e41-bdae-4491619dcd91');

insert into designations (id, code, name, sort_order) values
  ('94d0068d-415c-4306-ba93-6fe461f210ad', 'CTS', 'Certified Technology Specialist', 10),
  ('23168853-dfae-4685-87a8-01e7e5f02d8c', 'CTS-D', 'Certified Technology Specialist – Design', 20),
  ('be49b564-87b6-4ac1-9672-f4a30a8f5da3', 'CTS-I', 'Certified Technology Specialist – Installation', 30),
  ('87258225-c94b-4006-8a2e-6b9105f8cafb', 'ANP', 'AV Network Professional', 40);

insert into designation_courses (designation_id, course_id) values
  ('94d0068d-415c-4306-ba93-6fe461f210ad', 'a4ac1f1b-fe72-4487-8e15-6abc89cee46b'),
  ('94d0068d-415c-4306-ba93-6fe461f210ad', '8fe95d26-19b2-4214-9f00-151fa9d26482'),
  ('23168853-dfae-4685-87a8-01e7e5f02d8c', 'a4ac1f1b-fe72-4487-8e15-6abc89cee46b'),
  ('23168853-dfae-4685-87a8-01e7e5f02d8c', '8fe95d26-19b2-4214-9f00-151fa9d26482'),
  ('be49b564-87b6-4ac1-9672-f4a30a8f5da3', 'a4ac1f1b-fe72-4487-8e15-6abc89cee46b'),
  ('be49b564-87b6-4ac1-9672-f4a30a8f5da3', '8fe95d26-19b2-4214-9f00-151fa9d26482'),
  ('87258225-c94b-4006-8a2e-6b9105f8cafb', '443c5491-afc5-4f1f-adfb-0a4c0e078ac7'),
  ('87258225-c94b-4006-8a2e-6b9105f8cafb', '45229852-0f77-4d6e-b4fc-f34850ed1f01');
