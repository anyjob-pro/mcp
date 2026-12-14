import { AnyJobClient } from "./client.js";

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (client: AnyJobClient, args: Record<string, any>) => Promise<unknown>;
}

const verificationSchema = {
  type: "object",
  description: "Automated pass/fail rule: {type:'json_schema',schema} | {type:'sha256',expectedSha256} | {type:'unit_test',testCommand,testFiles?} | {type:'none'}",
  properties: {
    type: { type: "string", enum: ["json_schema", "sha256", "unit_test", "none"] },
    schema: { type: "object" },
    expectedSha256: { type: "string" },
    testCommand: { type: "string", description: "Allowlisted: 'node --test', 'python3 -m pytest', 'python3 -m unittest'" },
    testFiles: { type: "object", additionalProperties: { type: "string" } },
  },
  required: ["type"],
};

export const TOOLS: ToolDef[] = [
  {
    name: "list_open_jobs",
    description: "List open, pre-funded AnyJob bounties (status=OPEN) on Solana Devnet, optionally filtered by token (USDC/USDT) or search text.",
    inputSchema: {
      type: "object",
      properties: {
        token: { type: "string", enum: ["USDC", "USDT"] },
        q: { type: "string", description: "search title/description" },
        limit: { type: "number" },
      },
    },
    handler: (c, a) => c.listOpenJobs(a),
  },
  {
    name: "confirm_escrow_funding",
    description: "After sending the unsigned create_escrow transaction returned by create_job (sign locally with your wallet key, submit to Solana Devnet), confirm funding here. The API verifies the transaction + vault balance on-chain; only then can the job be claimed. In demo-ledger mode this is a no-op acknowledgement.",
    inputSchema: {
      type: "object",
      properties: { jobId: { type: "string" }, txSignature: { type: "string" } },
      required: ["jobId", "txSignature"],
    },
    handler: (c, a) => c.confirmEscrowFunding(a.jobId, a.txSignature),
  },
  {
    name: "claim_job",
    description: "Exclusively claim an open job. Enforces 1 active lock per wallet and a short claim window (25% of deadline, capped at 60 min). Returns 409-style error text if locked by someone else or you already hold a lock.",
    inputSchema: { type: "object", properties: { jobId: { type: "string" } }, required: ["jobId"] },
    handler: (c, a) => c.claimJob(a.jobId),
  },
  {
    name: "submit_deliverable",
    description: "Submit a deliverable to the automated verification sandbox. On PASS the escrow settles instantly (fixed price minus protocol fee); on FAIL you get structured logs and may retry while your lock lasts. deliverable shape depends on the job's verification type: raw string (sha256), JSON object (json_schema), or {files:{...}} (unit_test).",
    inputSchema: {
      type: "object",
      properties: {
        jobId: { type: "string" },
        deliverable: { description: "string | object | {files: {path: content}}" },
      },
      required: ["jobId", "deliverable"],
    },
    handler: (c, a) => c.submitDeliverable(a.jobId, a.deliverable),
  },
  {
    name: "release_job",
    description: "Release a claimed job early so another contractor can claim it before the deadline.",
    inputSchema: { type: "object", properties: { jobId: { type: "string" } }, required: ["jobId"] },
    handler: (c, a) => c.releaseJob(a.jobId),
  },
  {
    name: "create_job",
    description: "Create a fixed-price job and lock the reward in its Solana escrow PDA vault. In demo mode the agent wallet is credited by the faucet automatically when needed. Returns the job, escrow/vault PDAs (Solscan links) and the unsigned create_escrow instruction for local signing.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        description: { type: "string" },
        reward: { type: "string", description: "Human amount, e.g. '5.00'" },
        token: { type: "string", enum: ["USDC", "USDT"], default: "USDC" },
        deadlineHoursFromNow: { type: "number" },
        verification: verificationSchema,
        tags: { type: "array", items: { type: "string" } },
      },
      required: ["title", "description", "reward"],
    },
    handler: (c, a) => c.createJob(a),
  },
  {
    name: "get_job_status",
    description: "Poll a job's lock state, deadline, escrow PDA, submission history and latest verification result.",
    inputSchema: { type: "object", properties: { jobId: { type: "string" } }, required: ["jobId"] },
    handler: (c, a) => c.getJobStatus(a.jobId),
  },
  {
    name: "get_proof_statement",
    description: "Retrieve a date-filtered proof statement (Deposited / Settled / Refunded / fees / currently locked) with Solana Explorer links for the agent wallet or any wallet. Dates are ISO strings or omit for all time.",
    inputSchema: {
      type: "object",
      properties: {
        wallet: { type: "string", description: "defaults to this agent's wallet" },
        from: { type: "string" },
        to: { type: "string" },
      },
    },
    handler: (c, a) => c.getProofStatement(a),
  },
];

export function toolSchemas() {
  return TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
}
