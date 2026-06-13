-- Enable pgvector
create extension if not exists vector;

-- Main KB articles table
create table kb_articles (
  id            uuid primary key default gen_random_uuid(),
  intent        text not null,               -- e.g. payout_status_partner
  title         text not null,
  question_patterns  text[] not null,        -- example phrasings for retrieval
  canonical_answer   text not null,
  required_fields    jsonb not null default '[]',
  executive_checklist jsonb not null default '[]',
  escalation_rule    text,
  do_not             text[],
  source_ticket_ids  text[],
  version            integer not null default 1,
  updated_at         timestamptz not null default now(),
  owner              text,
  embedding          vector(1536),            -- dimension for text-embedding-3-small
  published          boolean not null default false,
  created_at         timestamptz not null default now()
);

-- Index for vector similarity search
create index on kb_articles using ivfflat (embedding vector_cosine_ops)
  with (lists = 100);

-- Index for intent filtering
create index on kb_articles (intent);

-- Structured lookup tables (M5 milestone stubs -- empty for now)
create table payout_status_master (
  id              uuid primary key default gen_random_uuid(),
  agent_code      text not null,
  app_id          text,
  month           text,
  status          text,
  amount          numeric,
  bank            text,
  updated_at      timestamptz not null default now()
);

create table mapping_master (
  id              uuid primary key default gen_random_uuid(),
  agent_code      text not null,
  rm_name         text,
  rm_email        text,
  team            text,
  effective_from  date,
  updated_at      timestamptz not null default now()
);

create table slab_master (
  id              uuid primary key default gen_random_uuid(),
  product         text not null,
  slab_name       text,
  min_cases       integer,
  max_cases       integer,
  payout_pct      numeric,
  effective_from  date,
  updated_at      timestamptz not null default now()
);

-- Function for hybrid retrieval: vector similarity filtered by intent
create or replace function match_kb_articles (
  query_embedding  vector(1536),
  match_intent     text default null,
  match_threshold  float default 0.7,
  match_count      int default 5
)
returns table (
  id               uuid,
  intent           text,
  title            text,
  canonical_answer text,
  required_fields  jsonb,
  executive_checklist jsonb,
  escalation_rule  text,
  do_not           text[],
  similarity       float
)
language sql stable
as $$
  select
    a.id,
    a.intent,
    a.title,
    a.canonical_answer,
    a.required_fields,
    a.executive_checklist,
    a.escalation_rule,
    a.do_not,
    1 - (a.embedding <=> query_embedding) as similarity
  from kb_articles a
  where
    a.published = true
    and (match_intent is null or a.intent = match_intent)
    and 1 - (a.embedding <=> query_embedding) > match_threshold
  order by a.embedding <=> query_embedding
  limit match_count;
$$;
