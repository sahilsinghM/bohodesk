import * as fs from "fs";
import * as path from "path";
import { createClient } from "@supabase/supabase-js";
import OpenAI from "openai";
import * as dotenv from "dotenv";

dotenv.config({ path: path.join(__dirname, "../.env") });

const SUPABASE_URL = process.env.SUPABASE_URL!;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY!;
const OPENAI_API_KEY = process.env.OPENAI_API_KEY!;

if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY || !OPENAI_API_KEY) {
  console.error("Missing required environment variables. Check .env file.");
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
const openai = new OpenAI({ apiKey: OPENAI_API_KEY });

interface KBArticle {
  intent: string;
  title: string;
  question_patterns: string[];
  canonical_answer: string;
  required_fields: { field: string; description: string; example?: string }[];
  executive_checklist: string[];
  escalation_rule: string;
  do_not: string[];
  source_ticket_ids: string[];
  version: number;
  owner: string;
}

async function generateEmbedding(text: string): Promise<number[]> {
  const response = await openai.embeddings.create({
    model: "text-embedding-3-small",
    input: text,
    dimensions: 1536,
  });
  return response.data[0].embedding;
}

function buildEmbeddingText(article: KBArticle): string {
  return [
    article.title,
    article.question_patterns.join(" "),
    article.canonical_answer,
  ].join(" ");
}

async function ingestArticle(article: KBArticle): Promise<void> {
  console.log(`[${article.intent}] Generating embedding...`);

  const embeddingText = buildEmbeddingText(article);
  const embedding = await generateEmbedding(embeddingText);

  const record = {
    intent: article.intent,
    title: article.title,
    question_patterns: article.question_patterns,
    canonical_answer: article.canonical_answer,
    required_fields: article.required_fields,
    executive_checklist: article.executive_checklist,
    escalation_rule: article.escalation_rule,
    do_not: article.do_not,
    source_ticket_ids: article.source_ticket_ids,
    version: article.version,
    owner: article.owner,
    embedding: JSON.stringify(embedding),
    published: true,
    updated_at: new Date().toISOString(),
  };

  // Upsert on intent (unique constraint assumed or use update pattern)
  const { data: existing, error: fetchError } = await supabase
    .from("kb_articles")
    .select("id")
    .eq("intent", article.intent)
    .single();

  if (fetchError && fetchError.code !== "PGRST116") {
    throw new Error(`Fetch error for ${article.intent}: ${fetchError.message}`);
  }

  let upsertError: Error | null = null;

  if (existing) {
    const { error } = await supabase
      .from("kb_articles")
      .update(record)
      .eq("intent", article.intent);
    upsertError = error;
  } else {
    const { error } = await supabase.from("kb_articles").insert(record);
    upsertError = error;
  }

  if (upsertError) {
    throw new Error(`Upsert error for ${article.intent}: ${upsertError.message}`);
  }

  console.log(`[${article.intent}] Done. (${existing ? "updated" : "inserted"})`);
}

async function main(): Promise<void> {
  const articlesDir = path.join(__dirname, "../kb/articles");

  if (!fs.existsSync(articlesDir)) {
    console.error(`Articles directory not found: ${articlesDir}`);
    process.exit(1);
  }

  const files = fs
    .readdirSync(articlesDir)
    .filter((f) => f.endsWith(".json"))
    .sort();

  console.log(`Found ${files.length} article files in ${articlesDir}\n`);

  let successCount = 0;
  let failCount = 0;

  for (const file of files) {
    const filePath = path.join(articlesDir, file);
    let article: KBArticle;

    try {
      const raw = fs.readFileSync(filePath, "utf-8");
      article = JSON.parse(raw) as KBArticle;
    } catch (err) {
      console.error(`[${file}] Parse error: ${err}`);
      failCount++;
      continue;
    }

    try {
      await ingestArticle(article);
      successCount++;
    } catch (err) {
      console.error(`[${article.intent}] Ingest failed: ${err}`);
      failCount++;
    }

    // Small delay to avoid OpenAI rate limits
    await new Promise((r) => setTimeout(r, 200));
  }

  console.log(`\nIngestion complete: ${successCount} succeeded, ${failCount} failed.`);
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
