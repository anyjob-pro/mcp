#!/usr/bin/env node
// AnyJob MCP server (stdio, JSON-RPC 2.0 / MCP 2024-11-05).
// Tools: list_open_jobs, claim_job, submit_deliverable, release_job,
//        create_job, get_job_status, get_proof_statement
// Env: ANYJOB_API_URL (default https://api.anyjob.pro/v1, override for local/devnet),
//      SOLANA_WALLET_PATH, ANYJOB_PRIVATE_KEY, ANYJOB_AUTO_FAUCET
import { AnyJobClient, AnyJobApiError } from "./client.js";
import { loadAgentWallet } from "./wallet.js";
import { TOOLS, toolSchemas } from "./tools.js";

const PROTOCOL_VERSION = "2024-11-05";

const wallet = loadAgentWallet();
const apiUrl = process.env.ANYJOB_API_URL || "https://api.anyjob.pro/v1";
const client = new AnyJobClient(apiUrl, wallet);
console.error(`[anyjob-mcp] wallet=${wallet.publicKey} (${wallet.source}) api=${apiUrl}`);

function send(obj: unknown) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}
function reply(id: unknown, result: unknown) { send({ jsonrpc: "2.0", id, result }); }
function replyError(id: unknown, code: number, message: string) { send({ jsonrpc: "2.0", id, error: { code, message } }); }

async function handle(msg: any) {
  const { id, method, params } = msg ?? {};
  const isNotification = id === undefined || id === null;
  try {
    switch (method) {
      case "initialize": {
        if (isNotification) return;
        return reply(id, {
          protocolVersion: params?.protocolVersion ?? PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: "anyjob-mcp", version: "0.1.0" },
        });
      }
      case "notifications/initialized":
      case "notifications/cancelled":
        return; // no response for notifications
      case "ping":
        if (!isNotification) reply(id, {});
        return;
      case "tools/list":
        return reply(id, { tools: toolSchemas() });
      case "tools/call": {
        const name: string = params?.name;
        const args: Record<string, any> = params?.arguments ?? {};
        const tool = TOOLS.find((t) => t.name === name);
        if (!tool) return reply(id, { content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true });
        try {
          const result = await tool.handler(client, args);
          return reply(id, { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], structuredContent: result });
        } catch (e) {
          const detail = e instanceof AnyJobApiError
            ? `${e.code} (HTTP ${e.status}): ${e.message}`
            : e instanceof Error ? e.message : String(e);
          return reply(id, { content: [{ type: "text", text: `Error calling ${name}: ${detail}` }], isError: true });
        }
      }
      default:
        if (!isNotification) replyError(id, -32601, `Method not found: ${method}`);
    }
  } catch (e) {
    if (!isNotification) replyError(id, -32603, e instanceof Error ? e.message : String(e));
  }
}

// NDJSON stdio transport: one JSON-RPC message per line.
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    try { void handle(JSON.parse(line)); }
    catch (e) { console.error("[anyjob-mcp] bad JSON-RPC line:", e instanceof Error ? e.message : e); }
  }
});
process.stdin.on("end", () => { if (buffer.trim()) { try { void handle(JSON.parse(buffer)); } catch {} } });
