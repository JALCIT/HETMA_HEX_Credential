-- HEx Credential on Cloudflare D1 (SQLite). Identity comes from the HETMA community
-- on Mighty: every account is keyed to its Mighty member ID. Mighty is the source of
-- truth for who people are and their membership tier; this database keeps only
-- credential activity. Authorization is enforced in the Worker (worker/), which is the
-- only thing that can reach this database.
-- Times are ISO-8601 UTC strings; calendar dates are YYYY-MM-DD. Booleans are 0/1.

create table users (
  id text primary key,                                   -- random UUID
  mighty_member_id text not null unique check (mighty_member_id glob '[1-9]*' and mighty_member_id not glob '*[^0-9]*' and length(mighty_member_id) <= 18),
  full_name text not null default '' check (length(full_name) <= 120),
  membership_tier text not null default 'none' check (membership_tier in ('none', 'general', 'higher_ed')),
  tier_checked_at text,
  upload_blocked integer not null default 0 check (upload_blocked in (0, 1)),
  blocked_reason text check (length(blocked_reason) <= 1000),
  last_sign_in_at text,
  created_at text not null,
  updated_at text not null
);

create table staff_roles (
  user_id text primary key references users (id) on delete cascade,
  role text not null check (role in ('super_admin', 'admin')),
  granted_by text references users (id) on delete set null,
  granted_at text not null
);

create table competency_areas (
  id text primary key,
  code text unique,                                      -- internal only (seed data); not shown in the app
  name text not null check (length(trim(name)) between 1 and 120),
  description text check (length(description) <= 1000),
  sort_order integer not null default 100,
  is_required integer not null default 1 check (is_required in (0, 1)),
  is_active integer not null default 1 check (is_active in (0, 1)),
  created_at text not null,
  updated_at text not null
);

create table providers (
  id text primary key,
  name text not null unique collate nocase check (length(trim(name)) between 1 and 120),
  website_url text check (website_url is null or (length(website_url) <= 500 and website_url like 'https://%')),
  is_active integer not null default 1 check (is_active in (0, 1)),
  created_at text not null
);

create table provider_areas (
  provider_id text not null references providers (id) on delete cascade,
  area_id text not null references competency_areas (id) on delete cascade,
  primary key (provider_id, area_id)
);
create index provider_areas_area on provider_areas (area_id);

create table submissions (
  id text primary key,
  user_id text not null references users (id) on delete cascade,
  area_id text not null references competency_areas (id) on delete restrict,
  provider_id text references providers (id) on delete set null,
  provider_other text check (provider_other is null or length(trim(provider_other)) between 1 and 120),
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
  check (expires_on is null or expires_on >= completion_date),
  check ((status = 'revoked') = (revoked_at is not null)),
  check (status = 'active' or verified_at is null)
);
create index submissions_user_area on submissions (user_id, area_id);
create index submissions_review on submissions (status, verified_at, submitted_at);

-- none: never earned · active: every required area covered · inactive: was active,
-- then an upload was revoked or expired (the public page says "no longer active").
create table credentials (
  user_id text primary key references users (id) on delete cascade,
  slug text unique check (slug is null or (length(slug) = 24 and slug not glob '*[^0-9a-f]*')),
  status text not null default 'none' check (status in ('none', 'active', 'inactive')),
  first_earned_at text,
  earned_at text,
  ended_at text,
  badge_desired integer not null default 0 check (badge_desired in (0, 1)),   -- follows status
  badge_awarded integer not null default 0 check (badge_awarded in (0, 1)),   -- what Mighty had at the last good sync
  badge_synced_at text,
  badge_error text check (length(badge_error) <= 500),
  updated_at text not null
);

create table audit_log (
  id integer primary key autoincrement,
  at text not null,
  actor text,                                            -- users.id, or null for the system
  action text not null,
  target_user text,
  target_type text,
  target_id text,
  details text not null default '{}'                     -- JSON
);
create index audit_at on audit_log (id desc);
create index audit_target on audit_log (target_user, id desc);

-- ---------------------------------------------------------------- sign-in plumbing
-- One row per Mighty sign-in in progress: state + PKCE verifier, and the hash of a
-- nonce kept in an HttpOnly cookie in the browser that started it.
create table oauth_transactions (
  state text primary key check (length(state) between 32 and 128),
  nonce_hash text not null,
  code_verifier text not null,
  mode text not null default 'signin' check (mode in ('signin', 'join')),
  created_at text not null
);

-- Signed-in browsers. The cookie holds a random token; only its SHA-256 is stored.
create table sessions (
  token_hash text primary key,
  user_id text not null references users (id) on delete cascade,
  created_at text not null,
  expires_at text not null,
  last_seen_at text not null
);
create index sessions_user on sessions (user_id);
create index sessions_expiry on sessions (expires_at);

create table rate_limit_hits (
  id integer primary key autoincrement,
  user_id text not null,
  bucket text not null,
  at text not null
);
create index rate_limit_lookup on rate_limit_hits (user_id, bucket, at);
