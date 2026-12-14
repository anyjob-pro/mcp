// Tiny AnyJob REST client with wallet-signature auth (fresh nonce per call).
import type { AgentWallet } from "./wallet.js";

export class AnyJobApiError extends Error {
  constructor(public status: number, public code: string, message: string, public body: unknown) {
    super(message);
  }
}

export class AnyJobClient {
  readonly baseUrl: string;
  constructor(baseUrl: string, private wallet: AgentWallet) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
  }
  get address(): string { return this.wallet.publicKey; }

  private async request(path: string, init: RequestInit = {}): Promise<any> {
    const res = await fetch(`${this.baseUrl}${path}`, init);
    const text = await res.text();
    let json: any = null; try { json = JSON.parse(text); } catch {}
    if (!res.ok) {
      const code = json?.error?.code ?? "HTTP_ERROR";
      throw new AnyJobApiError(res.status, code, json?.error?.message ?? text, json);
    }
    return json;
  }

  private async authed(path: string, body?: unknown): Promise<any> {
    const nonceRes = await this.request(`/auth/nonce?wallet=${encodeURIComponent(this.wallet.publicKey)}`);
    const signature = this.wallet.sign(nonceRes.message);
    return this.request(path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-wallet-address": this.wallet.publicKey,
        "x-signature": signature,
        "x-nonce": nonceRes.nonce,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async health() { return this.request("/health"); }
  async listOpenJobs(args: { token?: string; q?: string; limit?: number } = {}) {
    const qs = new URLSearchParams({ status: "OPEN" });
    if (args.token) qs.set("token", args.token);
    if (args.q) qs.set("q", args.q);
    if (args.limit) qs.set("limit", String(args.limit));
    return this.request(`/jobs?${qs}`);
  }
  async listJobs(args: { status?: string } = {}) {
    const qs = new URLSearchParams();
    if (args.status) qs.set("status", args.status);
    return this.request(`/jobs?${qs}`);
  }
  async getJob(jobId: string) { return this.request(`/jobs/${encodeURIComponent(jobId)}`); }
  async getJobStatus(jobId: string) {
    const [job, result] = await Promise.all([
      this.request(`/jobs/${encodeURIComponent(jobId)}`),
      this.request(`/jobs/${encodeURIComponent(jobId)}/result`).catch(() => null),
    ]);
    return { job: job.job, status: job.job?.status, result };
  }
  async faucet(token = "USDC", amountHuman = "1000") {
    return this.authed("/faucet", { token, amountHuman });
  }
  /** Create a job. In demo mode, auto-credits the faucet once if unfunded (set ANYJOB_AUTO_FAUCET=false to disable). */
  async createJob(args: Record<string, unknown>, env: NodeJS.ProcessEnv = process.env) {
    try {
      return await this.authed("/jobs", args);
    } catch (e) {
      if (e instanceof AnyJobApiError && e.code === "INSUFFICIENT_DEMO_BALANCE" && env.ANYJOB_AUTO_FAUCET !== "false") {
        await this.faucet(String((args as any).token ?? "USDC"));
        return this.authed("/jobs", args);
      }
      throw e;
    }
  }
  async getFundTx(jobId: string) { return this.request(`/jobs/${encodeURIComponent(jobId)}/fund-tx`); }
  async confirmEscrowFunding(jobId: string, txSignature: string) {
    return this.authed(`/jobs/${encodeURIComponent(jobId)}/escrow-tx`, { txSignature });
  }
  async claimJob(jobId: string) { return this.authed(`/jobs/${encodeURIComponent(jobId)}/claim`, {}); }
  async releaseJob(jobId: string) { return this.authed(`/jobs/${encodeURIComponent(jobId)}/release`, {}); }
  async submitDeliverable(jobId: string, deliverable: unknown) {
    return this.authed(`/jobs/${encodeURIComponent(jobId)}/submit`, { deliverable });
  }
  async getProofStatement(args: { wallet?: string; from?: string; to?: string } = {}) {
    const qs = new URLSearchParams({ wallet: args.wallet ?? this.wallet.publicKey });
    if (args.from) qs.set("from", args.from);
    if (args.to) qs.set("to", args.to);
    return this.request(`/proof?${qs}`);
  }
}
