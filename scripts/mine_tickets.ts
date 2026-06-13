import * as fs from "fs";
import * as path from "path";
import axios from "axios";
import * as dotenv from "dotenv";

dotenv.config({ path: path.join(__dirname, "../.env") });

const ZOHO_DESK_ORG_ID = process.env.ZOHO_DESK_ORG_ID!;
const ZOHO_DESK_TOKEN = process.env.ZOHO_DESK_TOKEN!;
const ZOHO_DESK_DEPARTMENT_ID = process.env.ZOHO_DESK_DEPARTMENT_ID;

if (!ZOHO_DESK_ORG_ID || !ZOHO_DESK_TOKEN) {
  console.error("Missing ZOHO_DESK_ORG_ID or ZOHO_DESK_TOKEN in environment.");
  process.exit(1);
}

const BASE_URL = "https://desk.zoho.in/api/v1";

const headers = {
  Authorization: `Zoho-oauthtoken ${ZOHO_DESK_TOKEN}`,
  orgId: ZOHO_DESK_ORG_ID,
  "Content-Type": "application/json",
};

// Intent → search tags / categories config
interface IntentConfig {
  intent: string;
  tags: string[];
  keywords: string[];
  maxTickets: number;
}

const INTENT_CONFIGS: IntentConfig[] = [
  {
    intent: "payout_status_partner",
    tags: ["payout-status", "payment-pending"],
    keywords: ["payout status", "not received", "payment when"],
    maxTickets: 50,
  },
  {
    intent: "payout_discrepancy",
    tags: ["payout-discrepancy", "amount-mismatch", "slab-dispute"],
    keywords: ["less amount", "discrepancy", "wrong payout", "slab"],
    maxTickets: 50,
  },
  {
    intent: "mis_payin_confirmation",
    tags: ["mis-missing", "payin-not-reflecting"],
    keywords: ["MIS", "pay-in", "case not reflecting", "disbursement"],
    maxTickets: 40,
  },
  {
    intent: "add_case_payout_sheet",
    tags: ["add-to-payout", "unmapped-case"],
    keywords: ["add case", "payout sheet", "unmapped"],
    maxTickets: 40,
  },
  {
    intent: "mapping_rm_change",
    tags: ["rm-change", "mapping-update", "agent-mapping"],
    keywords: ["RM change", "mapping", "agent code"],
    maxTickets: 30,
  },
  {
    intent: "kyc_osv_otp_activation",
    tags: ["kyc-pending", "otp-issue", "osv-pending", "activation"],
    keywords: ["KYC", "OTP", "OSV", "activation", "activate"],
    maxTickets: 40,
  },
  {
    intent: "invoice_gst",
    tags: ["invoice", "gst-issue", "invoice-amendment"],
    keywords: ["invoice", "GST", "GSTIN", "billing"],
    maxTickets: 30,
  },
  {
    intent: "recovery_clawback",
    tags: ["recovery", "clawback", "npa"],
    keywords: ["recovery", "clawback", "foreclosure", "NPA"],
    maxTickets: 30,
  },
  {
    intent: "rm_fraud_complaint",
    tags: ["rm-fraud", "misconduct", "fraud-complaint"],
    keywords: ["fraud", "cheating", "misconduct", "RM complaint"],
    maxTickets: 10,
  },
  {
    intent: "suspense_approval_pending",
    tags: ["suspense", "approval-pending"],
    keywords: ["suspense", "stuck", "approval pending"],
    maxTickets: 20,
  },
];

interface ZohoTicket {
  id: string;
  subject: string;
  status: string;
  ticketNumber: string;
  departmentId?: string;
  tags?: string[];
}

interface ZohoThread {
  id: string;
  type: string;
  body: string;
  summary?: string;
  actor?: { name: string; type: string };
  createdTime: string;
}

interface MinedEntry {
  ticket_id: string;
  ticket_number: string;
  subject: string;
  last_agent_reply: string;
  tags: string[];
  intent: string;
}

async function fetchClosedTicketsByTag(tag: string, limit: number): Promise<ZohoTicket[]> {
  const tickets: ZohoTicket[] = [];
  let from = 1;
  const pageSize = 50;

  while (tickets.length < limit) {
    try {
      const response = await axios.get(`${BASE_URL}/tickets`, {
        headers,
        params: {
          status: "Closed",
          tags: tag,
          departmentId: ZOHO_DESK_DEPARTMENT_ID,
          from,
          limit: Math.min(pageSize, limit - tickets.length),
          sortBy: "-closedTime",
        },
      });

      const data = response.data?.data ?? [];
      if (data.length === 0) break;

      tickets.push(...data);
      from += data.length;

      if (data.length < pageSize) break;
    } catch (err: unknown) {
      if (axios.isAxiosError(err)) {
        console.warn(`  Tag "${tag}" fetch error: ${err.response?.status} ${err.message}`);
      }
      break;
    }
  }

  return tickets;
}

async function fetchLastAgentReply(ticketId: string): Promise<string> {
  try {
    const response = await axios.get(`${BASE_URL}/tickets/${ticketId}/threads`, {
      headers,
      params: { limit: 50 },
    });

    const threads: ZohoThread[] = response.data?.data ?? [];

    // Find the last reply from an agent
    const agentReplies = threads
      .filter((t) => t.type === "reply" && t.actor?.type === "agent")
      .reverse();

    if (agentReplies.length === 0) return "";

    // Strip HTML tags from body
    const body = agentReplies[0].body ?? agentReplies[0].summary ?? "";
    return body.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 1000);
  } catch {
    return "";
  }
}

async function mineIntent(config: IntentConfig): Promise<MinedEntry[]> {
  console.log(`\nMining intent: ${config.intent}`);
  const seenIds = new Set<string>();
  const allTickets: ZohoTicket[] = [];

  for (const tag of config.tags) {
    console.log(`  Fetching by tag: ${tag}`);
    const tickets = await fetchClosedTicketsByTag(tag, config.maxTickets);
    console.log(`    Found ${tickets.length} tickets`);

    for (const ticket of tickets) {
      if (!seenIds.has(ticket.id)) {
        seenIds.add(ticket.id);
        allTickets.push(ticket);
      }
    }

    await new Promise((r) => setTimeout(r, 300));
  }

  console.log(`  Total unique tickets for ${config.intent}: ${allTickets.length}`);

  const entries: MinedEntry[] = [];

  for (const ticket of allTickets.slice(0, config.maxTickets)) {
    const lastReply = await fetchLastAgentReply(ticket.id);
    entries.push({
      ticket_id: ticket.id,
      ticket_number: ticket.ticketNumber,
      subject: ticket.subject,
      last_agent_reply: lastReply,
      tags: ticket.tags ?? [],
      intent: config.intent,
    });
    await new Promise((r) => setTimeout(r, 100));
  }

  return entries;
}

async function main(): Promise<void> {
  const outputDir = path.join(__dirname, "../kb/raw");
  fs.mkdirSync(outputDir, { recursive: true });

  console.log("Starting Zoho Desk ticket mining...");
  console.log(`Output directory: ${outputDir}\n`);

  for (const config of INTENT_CONFIGS) {
    const entries = await mineIntent(config);

    const outputFile = path.join(outputDir, `${config.intent}.jsonl`);
    const lines = entries.map((e) => JSON.stringify(e));
    fs.writeFileSync(outputFile, lines.join("\n") + (lines.length ? "\n" : ""), "utf-8");

    console.log(`  Written ${entries.length} entries to ${outputFile}`);
  }

  console.log("\nMining complete.");
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
