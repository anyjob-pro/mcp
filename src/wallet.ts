// Local Solana wallet loading + Ed25519 signing (no API keys, no custodial
// service): solana-cli keypair JSON, hex/base58 secret, or an auto-generated
// agent keypair persisted at SOLANA_WALLET_PATH (mode 0600).
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const B58_MAP = new Map([...B58].map((c, i) => [c, BigInt(i)]));

export function bs58encode(bytes: Uint8Array): string {
  const b = Buffer.from(bytes);
  let n = BigInt("0x" + (b.toString("hex") || "0"));
  let out = "";
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  let zeros = 0; while (zeros < b.length && b[zeros] === 0) zeros++;
  return "1".repeat(zeros) + out;
}
export function bs58decode(str: string): Buffer {
  let n = 0n;
  for (const ch of str) { const v = B58_MAP.get(ch); if (v === undefined) throw new Error(`invalid base58 char ${ch}`); n = n * 58n + v; }
  let zeros = 0; while (zeros < str.length && str[zeros] === "1") zeros++;
  const hex = n === 0n ? "" : n.toString(16).padStart(Math.ceil(n.toString(16).length / 2) * 2, "0");
  return Buffer.concat([Buffer.alloc(zeros), hex ? Buffer.from(hex, "hex") : Buffer.alloc(0)]);
}

const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

export interface AgentWallet {
  publicKey: string;
  secretKey: Buffer; // 64 bytes (seed||pubkey), solana-cli format
  sign(message: string | Buffer): string; // base58 signature
  source: string;
}

function walletFromSecret(secret: Buffer, source: string): AgentWallet {
  const seed = secret.length === 64 ? secret.subarray(0, 32) : secret;
  if (seed.length !== 32) throw new Error("secret key must be 32 (seed) or 64 (solana-cli) bytes");
  const priv = createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, seed]), format: "der", type: "pkcs8" });
  const pubDer = createPublicKey(priv).export({ format: "der", type: "spki" }) as Buffer;
  const pub = pubDer.subarray(pubDer.length - 32);
  return {
    publicKey: bs58encode(pub),
    secretKey: Buffer.concat([seed, pub]),
    sign: (m) => bs58encode(cryptoSign(null, Buffer.from(m as string), priv)),
    source,
  };
}

function parseSecretString(value: string): Buffer {
  const v = value.trim();
  if (v.startsWith("[")) return Buffer.from(JSON.parse(v) as number[]);
  const hex = v.replace(/^0x/, "");
  if (/^[0-9a-fA-F]+$/.test(hex) && (hex.length === 64 || hex.length === 128)) return Buffer.from(hex, "hex");
  return bs58decode(v);
}

export function expandHome(p: string): string {
  return p.startsWith("~") ? join(homedir(), p.slice(1)) : p;
}

/** Load the agent wallet: ANYJOB_PRIVATE_KEY > SOLANA_WALLET_PATH file > generated file. */
export function loadAgentWallet(env: NodeJS.ProcessEnv = process.env): AgentWallet {
  if (env.ANYJOB_PRIVATE_KEY) {
    return walletFromSecret(parseSecretString(env.ANYJOB_PRIVATE_KEY), "ANYJOB_PRIVATE_KEY");
  }
  const keyPath = expandHome(env.SOLANA_WALLET_PATH || "~/.config/anyjob/agent.json");
  if (existsSync(keyPath)) {
    const raw = readFileSync(keyPath, "utf8").trim();
    const secret = raw.startsWith("[") ? Buffer.from(JSON.parse(raw) as number[]) : parseSecretString(raw);
    return walletFromSecret(secret, keyPath);
  }
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const privDer = privateKey.export({ format: "der", type: "pkcs8" }) as Buffer;
  const pubDer = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  const secret = Buffer.concat([privDer.subarray(privDer.length - 32), pubDer.subarray(pubDer.length - 32)]);
  const wallet = walletFromSecret(secret, keyPath);
  mkdirSync(dirname(keyPath), { recursive: true });
  writeFileSync(keyPath, JSON.stringify([...wallet.secretKey]), { mode: 0o600 });
  try { chmodSync(keyPath, 0o600); } catch {}
  console.error(`[anyjob-mcp] generated agent wallet ${wallet.publicKey} -> ${keyPath}`);
  console.error(`[anyjob-mcp] fund it with demo tokens via the faucet tool flow (create_job auto-credits in demo mode) or transfer Devnet SOL/USDC to it.`);
  return wallet;
}
