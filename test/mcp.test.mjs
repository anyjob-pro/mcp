// MCP end-to-end test: spawns real MCP server processes (client + contractor
// wallets) against a live AnyJob API and drives the full bounty lifecycle
// over stdio JSON-RPC. Requires the sibling ../anyjob checkout (or set
// ANYJOB_TEST_API_URL to a running API base like http://127.0.0.1:8787/v1).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const mcpRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distEntry = join(mcpRoot, "dist/index.js");

let apiBase, apiApp = null, apiClose = null;

async function startApi() {
  if (process.env.ANYJOB_TEST_API_URL) { apiBase = process.env.ANYJOB_TEST_API_URL.replace(/\/$/, ""); return; }
  const apiEntry = resolve(mcpRoot, "../anyjob/services/api/src/app.js");
  const { loadConfig, createApp } = await import(apiEntry);
  const dataDir = mkdtempSync(join(tmpdir(), "anyjob-mcp-test-"));
  const config = loadConfig({ PORT: "0", HOST: "127.0.0.1", ANYJOB_DATA_DIR: dataDir, ANYJOB_STORE: "memory" });
  apiApp = await createApp(config);
  const addr = await apiApp.listen();
  apiBase = `http://127.0.0.1:${addr.port}/v1`;
  apiClose = () => apiApp.close();
}

class McpClient {
  constructor(walletPath) {
    this.proc = spawn(process.execPath, [distEntry], {
      env: { ...process.env, ANYJOB_API_URL: apiBase, SOLANA_WALLET_PATH: walletPath },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.buf = ""; this.pending = new Map(); this.id = 0; this.stderr = "";
    this.proc.stderr.on("data", (d) => { this.stderr += d; });
    this.proc.stdout.on("data", (d) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        const p = this.pending.get(msg.id);
        if (p) { this.pending.delete(msg.id); p(msg); }
      }
    });
  }
  send(obj) { this.proc.stdin.write(JSON.stringify(obj) + "\n"); }
  request(method, params) {
    const id = ++this.id;
    return new Promise((res) => { this.pending.set(id, res); this.send({ jsonrpc: "2.0", id, method, params }); });
  }
  async init() {
    const r = await this.request("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "0" } });
    assert.equal(r.result.serverInfo.name, "anyjob-mcp");
    this.send({ jsonrpc: "2.0", method: "notifications/initialized" });
  }
  async call(name, args = {}) {
    const r = await this.request("tools/call", { name, arguments: args });
    const text = r.result.content[0].text;
    return { isError: !!r.result.isError, text, json: safeJson(text) };
  }
  close() { try { this.proc.stdin.end(); this.proc.kill(); } catch {} }
}
const safeJson = (t) => { try { return JSON.parse(t); } catch { return null; } };

let clientMcp, contractorMcp;
before(async () => {
  await startApi();
  const dir = mkdtempSync(join(tmpdir(), "anyjob-mcp-wallets-"));
  clientMcp = new McpClient(join(dir, "client.json"));
  contractorMcp = new McpClient(join(dir, "contractor.json"));
  await clientMcp.init(); await contractorMcp.init();
});
after(async () => { clientMcp?.close(); contractorMcp?.close(); if (apiClose) await apiClose(); });

test("tools/list exposes all 8 AnyJob tools with schemas", async () => {
  const r = await contractorMcp.request("tools/list", {});
  const names = r.result.tools.map((t) => t.name).sort();
  assert.deepEqual(names, ["claim_job", "confirm_escrow_funding", "create_job", "get_job_status", "get_proof_statement", "list_open_jobs", "release_job", "submit_deliverable"]);
  for (const t of r.result.tools) assert.ok(t.inputSchema && t.description, t.name);
});

test("unknown tool returns isError, unknown method returns JSON-RPC error", async () => {
  const r = await contractorMcp.call("nope_tool", {});
  assert.equal(r.isError, true);
  const m = await contractorMcp.request("bogus/method", {});
  assert.equal(m.error.code, -32601);
});

test("full lifecycle via MCP: client posts, contractor fails then passes, settled + proof", async () => {
  const created = await clientMcp.call("create_job", {
    title: "MCP bounty: echo JSON",
    description: "Return {answer:'ok', score:100}",
    reward: "7.50", token: "USDC", deadlineHoursFromNow: 24,
    verification: { type: "json_schema", schema: { type: "object", required: ["answer", "score"], properties: { answer: { type: "string" }, score: { type: "integer", maximum: 100 } }, additionalProperties: false } },
  });
  assert.equal(created.isError, false, created.text);
  const jobId = created.json.job.id;
  assert.ok(created.json.escrow.pda, "escrow PDA returned");
  assert.ok(created.json.unsignedTx.dataHex.startsWith("fdd7"));

  const open = await contractorMcp.call("list_open_jobs", { token: "USDC" });
  assert.ok(open.json.jobs.some((j) => j.id === jobId), "job visible on board");

  // client cannot claim own job via their MCP (self-claim guard surfaces as error text)
  const selfClaim = await clientMcp.call("claim_job", { jobId });
  assert.equal(selfClaim.isError, true);

  const claim = await contractorMcp.call("claim_job", { jobId });
  assert.equal(claim.isError, false, claim.text);
  assert.equal(claim.json.job.status, "CLAIMED");

  const fail = await contractorMcp.call("submit_deliverable", { jobId, deliverable: { answer: "ok", score: 101 } });
  assert.equal(fail.json.pass, false);
  assert.match(fail.json.logs, /maximum|<= 100/);

  const pass = await contractorMcp.call("submit_deliverable", { jobId, deliverable: { answer: "ok", score: 100 } });
  assert.equal(pass.json.pass, true, pass.text);
  assert.equal(pass.json.jobStatus, "SETTLED");
  assert.equal(pass.json.settlement.payoutHuman, "7.3125"); // 7.50 - 2.5% fee

  const status = await contractorMcp.call("get_job_status", { jobId });
  assert.equal(status.json.status, "SETTLED");

  const proof = await contractorMcp.call("get_proof_statement", {});
  assert.equal(proof.json.summary.USDC.settled, "7.3125");
  assert.ok(proof.json.entries.some((e) => e.type === "Settled"));

  const clientProof = await clientMcp.call("get_proof_statement", { from: "2020-01-01T00:00:00Z", to: "2030-01-01T00:00:00Z" });
  assert.equal(clientProof.json.summary.USDC.deposited, "7.5");
});

test("release_job via MCP returns the job to the board", async () => {
  const created = await clientMcp.call("create_job", {
    title: "Releasable", description: "temp", reward: "1", token: "USDC", deadlineHoursFromNow: 4,
    verification: { type: "none" },
  });
  const jobId = created.json.job.id;
  const claimRes = await contractorMcp.call("claim_job", { jobId });
  assert.equal(claimRes.isError, false, claimRes.text);
  const rel = await contractorMcp.call("release_job", { jobId });
  assert.equal(rel.isError, false, rel.text);
  assert.equal(rel.json.job.status, "OPEN");
});
