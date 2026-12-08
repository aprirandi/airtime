-- The tables behind a client's page for their website. Run this once in Supabase: SQL Editor, New query, paste, Run.
--
-- Only the server reads and writes these, with the service role key (SUPABASE_SERVICE_ROLE_KEY on Vercel). Row level
-- security is switched on with no policies, so the public anon key can read nothing here.

create extension if not exists pgcrypto;

create table if not exists sites (
  id          uuid primary key default gen_random_uuid(),
  token_hash  text not null unique,           -- sha256 of the private link; the link itself is never stored
  url         text not null,                  -- the origin that is scanned, e.g. https://example.com
  host        text not null,
  platform    text not null default '',       -- shopify | wordpress | woocommerce | wix | squarespace | empty if unknown
  name        text not null default '',
  created_at  timestamptz not null default now()
);

create table if not exists scans (
  id          uuid primary key default gen_random_uuid(),
  site_id     uuid not null references sites(id) on delete cascade,
  scanned_at  timestamptz not null default now(),
  score       numeric,
  label       text not null default '',
  result      jsonb not null                  -- the whole audit: checks, evidence, fixes, prepared drafts
);
create index if not exists scans_site_time on scans (site_id, scanned_at);

create table if not exists fix_states (
  site_id     uuid not null references sites(id) on delete cascade,
  check_id    text not null,
  state       text not null check (state in ('open', 'self', 'asked_fixer')),
  updated_at  timestamptz not null default now(),
  primary key (site_id, check_id)
);

-- The Asker: what the client told us about their business, and every time we asked AI assistants about it.
create table if not exists profiles (
  site_id     uuid primary key references sites(id) on delete cascade,
  name        text not null,
  aliases     text[] not null default '{}',
  city        text not null default '',
  country     text not null default '',
  areas       text[] not null default '{}',
  categories  text[] not null default '{}',
  updated_at  timestamptz not null default now()
);

create table if not exists asker_runs (
  id          uuid primary key default gen_random_uuid(),
  site_id     uuid not null references sites(id) on delete cascade,
  ran_at      timestamptz not null default now(),
  status      text not null default 'done',   -- running while the questions are being asked, then done or failed
  model       text not null default '',
  asked       int not null,
  answered    int not null,
  named       int not null,                   -- answers that named the business
  result      jsonb not null                  -- the questions, the answers, the other shops named
);
-- for a table made by an earlier version of this file
alter table asker_runs add column if not exists status text not null default 'done';
create index if not exists asker_runs_site_time on asker_runs (site_id, ran_at);
create index if not exists asker_runs_time on asker_runs (ran_at);

-- A run is asked a question at a time, each in its own request, so each answer is kept as it arrives.
create table if not exists asker_answers (
  run_id      uuid not null references asker_runs(id) on delete cascade,
  idx         int not null,
  answer      text not null default '',
  named       boolean not null default false,
  failed      boolean not null default false,
  error       text not null default '',
  primary key (run_id, idx)
);

-- A page's connected Shopify store. The tokens are stored encrypted (TOKEN_ENCRYPTION_KEY on Vercel); the server decrypts them
-- only to call Shopify for that page.
create table if not exists shopify_connections (
  site_id            uuid primary key references sites(id) on delete cascade,
  shop               text not null,           -- my-store.myshopify.com
  access_enc         text not null,
  refresh_enc        text not null,
  scopes             text not null default '',
  expires_at         timestamptz not null,
  refresh_expires_at timestamptz not null,
  connected_at       timestamptz not null default now()
);

-- A page's storefront password, for a Shopify store that is not public yet (a store being built, a dev store). Stored encrypted;
-- the server uses it only to read that store for that page, and never returns it.
create table if not exists storefront_passwords (
  site_id      uuid primary key references sites(id) on delete cascade,
  password_enc text not null,
  saved_at     timestamptz not null default now()
);

alter table sites enable row level security;
alter table scans enable row level security;
alter table fix_states enable row level security;
alter table profiles enable row level security;
alter table asker_runs enable row level security;
alter table asker_answers enable row level security;
-- A copy of the theme files the Fixer may change, taken before it changes anything, so a change can be undone. One row per
-- file; the first copy is kept. existed = false: the theme had no such file, so undo removes it.
create table if not exists shopify_backups (
  site_id   uuid not null references sites(id) on delete cascade,
  theme_id  text not null,
  filename  text not null,
  existed   boolean not null,
  content   text,
  checksum  text not null default '',
  size      bigint not null default 0,
  taken_at  timestamptz not null default now(),
  primary key (site_id, theme_id, filename)
);

-- Contact details and address the owner gives for the business card (published to AI assistants).
create table if not exists business_contacts (
  site_id   uuid primary key references sites(id) on delete cascade,
  phone     text not null default '',
  email     text not null default '',
  street    text not null default '',
  locality  text not null default '',
  region    text not null default '',
  postcode  text not null default '',
  country   text not null default '',
  saved_at  timestamptz not null default now()
);

-- A run of the Fixer agent (a GitHub Actions job) that writes a fix to the owner's theme code as a patch.
create table if not exists agent_jobs (
  id          uuid primary key default gen_random_uuid(),
  site_id     uuid not null references sites(id) on delete cascade,
  check_id    text not null,
  status      text not null default 'job_created',
  prompt      text not null default '',
  patch       text not null default '',
  summary     text not null default '',
  error       text not null default '',
  created_at  timestamptz not null default now(),
  finished_at timestamptz
);
-- Lifecycle of a job: job_created, agent_started, analyzing, preparing_fix, validating, awaiting_approval, ready_to_apply,
-- applying, verifying, completed, failed. These columns are added with "if not exists" so this file can be run again.
alter table agent_jobs add column if not exists error_code  text not null default '';
alter table agent_jobs add column if not exists updated_at  timestamptz not null default now();
alter table agent_jobs add column if not exists shop        text not null default '';
alter table agent_jobs add column if not exists mode        text not null default 'production';
alter table agent_jobs add column if not exists idem        text not null default '';
alter table agent_jobs add column if not exists attempt     int  not null default 1;
alter table agent_jobs add column if not exists proposal    jsonb;
alter table agent_jobs add column if not exists validation  jsonb;
alter table agent_jobs add column if not exists logs        jsonb not null default '[]'::jsonb;
alter table agent_jobs add column if not exists result      jsonb;
alter table agent_jobs add column if not exists approved_at timestamptz;
alter table agent_jobs alter column status set default 'job_created';
update agent_jobs set status = 'job_created' where status = 'queued';
update agent_jobs set status = 'analyzing' where status = 'running';
update agent_jobs set status = 'awaiting_approval' where status = 'done';
create index if not exists agent_jobs_site on agent_jobs (site_id, check_id, created_at desc);
-- one job per scan and recommendation that is not failed: two clicks at once cannot start two agents
create unique index if not exists agent_jobs_one_per_scan on agent_jobs (site_id, idem) where idem <> '' and status <> 'failed';
alter table agent_jobs enable row level security;

alter table business_contacts enable row level security;
alter table shopify_connections enable row level security;
alter table shopify_backups enable row level security;
alter table storefront_passwords enable row level security;

-- Newer Supabase projects do not give the API roles access to new tables by themselves. The server uses the service
-- role, so that is the only role given access; the public anon and authenticated roles still see nothing.
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
alter default privileges in schema public grant all on tables to service_role;

notify pgrst, 'reload schema';
