# BASIC Partner Support Knowledge Base

A two-layer knowledge base system for BASIC's partner support operations, combining a vector-search KB (KB-A) backed by Supabase/pgvector with Zoho Desk KB (KB-B) for live ticket deflection.

---

## Architecture

### KB-A — Supabase / pgvector (this repo)

Structured, curated SOP articles authored by the BASIC ops team. Each article covers a specific partner support intent with:

- A canonical prose answer for agent-assist and auto-reply
- Required fields to collect from the partner before resolution
- An ordered executive checklist for support agents
- Escalation rules and "do not" guardrails

Articles are embedded with OpenAI `text-embedding-3-small` (1536 dims) and stored in Postgres with pgvector for semantic retrieval. A `match_kb_articles` SQL function supports hybrid retrieval (vector similarity + intent filter).

### KB-B — Zoho Desk KB

Live ticket-mined knowledge surfaced directly from resolved Zoho Desk tickets. The `mine_tickets.ts` script extracts closed tickets per intent and outputs JSONL for review. Sync from Zoho Desk to KB-A is automated via the n8n workflow.

---

## Milestone Sequence

| Milestone | Description |
|-----------|-------------|
| M1 | Schema + article scaffolding (this PR) |
| M2 | Ingest pipeline — embed + upsert articles |
| M3 | n8n sync workflow — Zoho webhook → KB-A |
| M4 | Agent-assist integration — semantic search API |
| M5 | Structured lookup tables (payout_status_master, mapping_master, slab_master) |

---

## Project Structure

```
bohodesk/
├── supabase/migrations/001_kb_schema.sql   # Postgres schema with pgvector
├── kb/articles/                            # Curated KB article JSON files
├── kb/raw/                                 # Output from mine_tickets (gitignored)
├── scripts/
│   ├── ingest_articles.ts                  # Embed + upsert articles to Supabase
│   └── mine_tickets.ts                     # Mine closed Zoho Desk tickets
├── n8n/kb_sync_workflow.json               # n8n automation workflow
├── .env.example
└── package.json
```

---

## Setup

### 1. Prerequisites

- Node.js 18+
- A Supabase project with pgvector enabled
- OpenAI API key
- Zoho Desk OAuth token (for mining and sync)

### 2. Install dependencies

```bash
npm install
```

### 3. Configure environment

```bash
cp .env.example .env
# Edit .env with your actual values
```

### 4. Run Supabase migration

Apply the schema migration to your Supabase project:

```bash
# Using Supabase CLI
supabase db push

# Or paste the SQL directly in the Supabase SQL editor:
# supabase/migrations/001_kb_schema.sql
```

---

## Ingesting Articles

The ingest script reads all JSON files from `kb/articles/`, generates embeddings via OpenAI, and upserts them into the `kb_articles` table.

```bash
npm run ingest
```

This will:
1. Read each `.json` file from `kb/articles/`
2. Build embedding text: `title + question_patterns + canonical_answer`
3. Call OpenAI `text-embedding-3-small` API (1536 dims)
4. Upsert the record into `kb_articles` (update if intent exists, insert if new)
5. Mark articles as `published: true`

---

## Mining Tickets (KB-B)

The mine script fetches closed Zoho Desk tickets by intent tag and extracts subject + last agent reply.

```bash
npm run mine
```

Output: JSONL files written to `kb/raw/{intent}.jsonl`. Review and refine before promoting entries to curated KB articles.

---

## n8n Sync Workflow

The n8n workflow (`n8n/kb_sync_workflow.json`) automates KB-A sync whenever a Zoho Desk KB article is created or updated.

### Import

1. Open your n8n instance
2. Go to **Workflows** → **Import from file**
3. Select `n8n/kb_sync_workflow.json`

### Configure credentials

- **OpenAI API**: Add your OpenAI API key under n8n credentials
- **Supabase API**: Add your Supabase URL + service role key

### Configure Zoho Desk webhook

In Zoho Desk:
1. Go to **Setup** → **Automation** → **Webhooks**
2. Create a webhook for Article **Create** and **Update** events
3. Set the URL to your n8n webhook URL (shown in the Webhook node)

### Flow

```
Zoho Webhook → Fetch Article → Transform → OpenAI Embed → Merge → Supabase Upsert → 200 OK
```

---

## Article Schema

Each article in `kb/articles/` follows this structure:

```typescript
interface KBArticle {
  intent: string;              // unique identifier, e.g. "payout_status_partner"
  title: string;
  question_patterns: string[]; // 5–8 example phrasings for retrieval
  canonical_answer: string;    // 150–300 word SOP prose
  required_fields: {
    field: string;
    description: string;
    example?: string;
  }[];
  executive_checklist: string[];  // ordered steps for the support agent
  escalation_rule: string;
  do_not: string[];
  source_ticket_ids: string[];    // Zoho Desk ticket IDs used to author this article
  version: number;
  owner: string;
}
```

---

## Covered Intents

| File | Intent | Description |
|------|--------|-------------|
| 01_payout_status.json | `payout_status_partner` | Partner asking about payout status / not received |
| 02_payout_discrepancy.json | `payout_discrepancy` | Payout amount mismatch / slab dispute |
| 03_mis_payin.json | `mis_payin_confirmation` | Case not reflecting in MIS or pay-in |
| 04_add_to_payout_sheet.json | `add_case_payout_sheet` | Add unmapped case to payout sheet |
| 05_mapping_rm_change.json | `mapping_rm_change` | RM change / agent code mapping update |
| 06_kyc_osv_otp.json | `kyc_osv_otp_activation` | KYC / OSV / OTP activation issues |
| 07_invoice_gst.json | `invoice_gst` | Invoice generation and GST queries |
| 08_recovery_clawback.json | `recovery_clawback` | Recovery notice / clawback / NPA |
| 99_stub_rm_fraud.json | `rm_fraud_complaint` | RM fraud complaint — escalation only |
| 99_stub_suspense.json | `suspense_approval_pending` | Case in suspense queue — escalation only |
