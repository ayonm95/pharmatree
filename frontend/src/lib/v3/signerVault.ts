import crypto from "crypto";
import { ethers } from "ethers";
import {
  withV3Transaction,
  requireV3Pool,
  normalizeAddress,
  DurableStoreUnavailable,
} from "./db";
import type { AnyPgPool } from "../db";

export class SignerVaultError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "SignerVaultError";
    this.code = code;
  }
}

export interface V3PosSignerRecord {
  tenantId: string;
  signerAddress: string;
  keyVersion: number;
  dailyLimit: number;
  status: "ACTIVE" | "REVOKED";
  createdAt: string;
  rotatedAt: string | null;
}

export interface V3SignerAuditEntry {
  tenantId: string;
  signerAddress: string;
  opType: string;
  targetId: string;
  txHash?: string | null;
  outcome: string;
  clientIpHash?: string | null;
}

export const RECEIVE_BOX_EIP712_TYPES = {
  ReceiveBox: [
    { name: "boxId", type: "uint128" },
    { name: "exceptionUnitsHash", type: "bytes32" },
    { name: "reasonHash", type: "bytes32" },
    { name: "nonce", type: "uint64" },
    { name: "deadline", type: "uint256" },
  ],
};

export const FORWARD_REQUEST_EIP712_TYPES = {
  ForwardRequest: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "gas", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint48" },
    { name: "data", type: "bytes" },
  ],
};

function parseEncryptionKey(overrideKey?: string): Buffer {
  const raw = (overrideKey ?? process.env.SIGNER_ENCRYPTION_KEY ?? "").trim();
  if (!raw) {
    throw new SignerVaultError(
      "SIGNER_ENCRYPTION_KEY_MISSING",
      "SIGNER_ENCRYPTION_KEY is required for managed signer envelope encryption."
    );
  }

  const hexCandidate = raw.startsWith("0x") ? raw.slice(2) : raw;
  if (/^[0-9a-fA-F]{64}$/.test(hexCandidate)) {
    return Buffer.from(hexCandidate, "hex");
  }

  const b64Buf = Buffer.from(raw, "base64");
  if (b64Buf.length === 32) {
    return b64Buf;
  }

  throw new SignerVaultError(
    "SIGNER_ENCRYPTION_KEY_INVALID",
    "SIGNER_ENCRYPTION_KEY must be a 32-byte key encoded as 64 hex chars or base64."
  );
}

function buildAad(tenantId: string, signerAddress: string): Buffer {
  return Buffer.from(`${tenantId.trim()}:${normalizeAddress(signerAddress)}`, "utf8");
}

export function encryptSignerPrivateKey(
  privateKey: string,
  tenantId: string,
  signerAddress: string,
  overrideKey?: string
): string {
  const wallet = new ethers.Wallet(privateKey.trim());
  if (normalizeAddress(wallet.address) !== normalizeAddress(signerAddress)) {
    throw new SignerVaultError(
      "SIGNER_ADDRESS_MISMATCH",
      "Provided private key does not derive the expected signer address."
    );
  }

  const masterKey = parseEncryptionKey(overrideKey);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", masterKey, iv, { authTagLength: 16 });
  cipher.setAAD(buildAad(tenantId, signerAddress));

  const encrypted = Buffer.concat([cipher.update(wallet.privateKey, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `v1:${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted.toString("hex")}`;
}

export function decryptSignerPrivateKey(
  envelope: string,
  tenantId: string,
  signerAddress: string,
  overrideKey?: string
): string {
  const parts = String(envelope || "").split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new SignerVaultError(
      "INVALID_KEY_ENVELOPE",
      "Encrypted signer key envelope format is invalid."
    );
  }

  const iv = Buffer.from(parts[1], "hex");
  const authTag = Buffer.from(parts[2], "hex");
  const ciphertext = Buffer.from(parts[3], "hex");
  if (iv.length !== 12 || authTag.length !== 16 || ciphertext.length === 0) {
    throw new SignerVaultError(
      "INVALID_KEY_ENVELOPE",
      "Encrypted signer key envelope has invalid component lengths."
    );
  }

  const masterKey = parseEncryptionKey(overrideKey);
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", masterKey, iv, { authTagLength: 16 });
    decipher.setAAD(buildAad(tenantId, signerAddress));
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    const wallet = new ethers.Wallet(decrypted);
    if (normalizeAddress(wallet.address) !== normalizeAddress(signerAddress)) {
      throw new SignerVaultError(
        "SIGNER_ADDRESS_MISMATCH",
        "Decrypted key does not match signer address."
      );
    }
    return decrypted;
  } catch (err) {
    if (err instanceof SignerVaultError) throw err;
    throw new SignerVaultError(
      "SIGNER_DECRYPT_FAILED",
      "Failed to authenticate and decrypt managed signer key envelope."
    );
  }
}

export async function registerPosSigner(
  opts: {
    tenantId: string;
    signerAddress: string;
    privateKey: string;
    dailyLimit?: number;
    encryptionKey?: string;
  },
  customPool?: AnyPgPool | null
): Promise<V3PosSignerRecord> {
  const pool = requireV3Pool(customPool);
  const tenantId = opts.tenantId.trim();
  const signerAddress = normalizeAddress(opts.signerAddress);
  const dailyLimit = opts.dailyLimit && opts.dailyLimit > 0 ? Math.floor(opts.dailyLimit) : 50;
  const envelope = encryptSignerPrivateKey(
    opts.privateKey,
    tenantId,
    signerAddress,
    opts.encryptionKey
  );

  const res = await pool.query(
    `INSERT INTO v3_pos_signers (
       tenant_id, signer_address, encrypted_private_key, key_version, daily_limit, status, created_at
     ) VALUES ($1, $2, $3, 1, $4, 'ACTIVE', NOW())
     ON CONFLICT (tenant_id, signer_address) DO UPDATE SET
       encrypted_private_key = EXCLUDED.encrypted_private_key,
       key_version = v3_pos_signers.key_version + 1,
       daily_limit = EXCLUDED.daily_limit,
       status = 'ACTIVE',
       rotated_at = NOW()
     RETURNING tenant_id, signer_address, key_version, daily_limit, status, created_at, rotated_at;`,
    [tenantId, signerAddress, envelope, dailyLimit]
  );

  const r = res.rows[0];
  return {
    tenantId: r.tenant_id,
    signerAddress: normalizeAddress(r.signer_address),
    keyVersion: Number(r.key_version),
    dailyLimit: Number(r.daily_limit),
    status: r.status,
    createdAt: new Date(r.created_at).toISOString(),
    rotatedAt: r.rotated_at ? new Date(r.rotated_at).toISOString() : null,
  };
}

export async function revokePosSigner(
  tenantId: string,
  signerAddress: string,
  customPool?: AnyPgPool | null
): Promise<boolean> {
  const pool = requireV3Pool(customPool);
  const res = await pool.query(
    `UPDATE v3_pos_signers
     SET status = 'REVOKED'
     WHERE tenant_id = $1 AND LOWER(signer_address) = $2
     RETURNING signer_address;`,
    [tenantId.trim(), normalizeAddress(signerAddress)]
  );
  return res.rows.length > 0;
}

export async function recordSignerAuditLog(
  entry: V3SignerAuditEntry,
  customPool?: AnyPgPool | null
): Promise<void> {
  const pool = requireV3Pool(customPool);
  await pool.query(
    `INSERT INTO v3_signer_audit_log (
       tenant_id, signer_address, op_type, target_id, tx_hash, outcome, client_ip_hash, created_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW());`,
    [
      entry.tenantId.trim(),
      normalizeAddress(entry.signerAddress),
      entry.opType,
      entry.targetId,
      entry.txHash ? entry.txHash.toLowerCase() : null,
      entry.outcome,
      entry.clientIpHash || null,
    ]
  );
}

async function authorizeAndSignWithVault(
  opts: {
    tenantId: string;
    signerAddress: string;
    opType: string;
    targetId: string;
    clientIpHash?: string;
    encryptionKey?: string;
    signFn: (wallet: ethers.Wallet) => Promise<string>;
  },
  customPool?: AnyPgPool | null
): Promise<{ signature: string; signerAddress: string }> {
  const tenantId = opts.tenantId.trim();
  const signerAddress = normalizeAddress(opts.signerAddress);

  const txOutcome = await withV3Transaction(async (client) => {
    const signerRes = await client.query(
      `SELECT * FROM v3_pos_signers
       WHERE tenant_id = $1 AND LOWER(signer_address) = $2
       FOR UPDATE;`,
      [tenantId, signerAddress]
    );

    if (signerRes.rows.length === 0) {
      await client.query(
        `INSERT INTO v3_signer_audit_log (
           tenant_id, signer_address, op_type, target_id, outcome, client_ip_hash, created_at
         ) VALUES ($1, $2, $3, $4, 'DENIED_NOT_FOUND', $5, NOW());`,
        [tenantId, signerAddress, opts.opType, opts.targetId, opts.clientIpHash || null]
      );
      return { ok: false as const, code: "SIGNER_NOT_FOUND", message: "Managed signer not found for tenant." };
    }

    const signerRow = signerRes.rows[0];
    if (signerRow.status !== "ACTIVE") {
      await client.query(
        `INSERT INTO v3_signer_audit_log (
           tenant_id, signer_address, op_type, target_id, outcome, client_ip_hash, created_at
         ) VALUES ($1, $2, $3, $4, 'DENIED_REVOKED', $5, NOW());`,
        [tenantId, signerAddress, opts.opType, opts.targetId, opts.clientIpHash || null]
      );
      return { ok: false as const, code: "SIGNER_REVOKED", message: "Managed signer is revoked." };
    }

    const dailyRes = await client.query(
      `SELECT COUNT(*)::INTEGER AS cnt
       FROM v3_signer_audit_log
       WHERE tenant_id = $1
         AND LOWER(signer_address) = $2
         AND outcome = 'SIGNED'
         AND created_at >= DATE_TRUNC('day', NOW());`,
      [tenantId, signerAddress]
    );
    const usedToday = Number(dailyRes.rows[0]?.cnt || 0);
    const limit = Number(signerRow.daily_limit);

    if (usedToday >= limit) {
      await client.query(
        `INSERT INTO v3_signer_audit_log (
           tenant_id, signer_address, op_type, target_id, outcome, client_ip_hash, created_at
         ) VALUES ($1, $2, $3, $4, 'DENIED_DAILY_LIMIT', $5, NOW());`,
        [tenantId, signerAddress, opts.opType, opts.targetId, opts.clientIpHash || null]
      );
      return {
        ok: false as const,
        code: "SIGNER_DAILY_LIMIT_EXCEEDED",
        message: `Managed signer daily limit (${limit}) exceeded.`,
      };
    }

    const privateKey = decryptSignerPrivateKey(
      signerRow.encrypted_private_key,
      tenantId,
      signerAddress,
      opts.encryptionKey
    );

    const wallet = new ethers.Wallet(privateKey);
    const signature = await opts.signFn(wallet);

    await client.query(
      `INSERT INTO v3_signer_audit_log (
         tenant_id, signer_address, op_type, target_id, outcome, client_ip_hash, created_at
       ) VALUES ($1, $2, $3, $4, 'SIGNED', $5, NOW());`,
      [tenantId, signerAddress, opts.opType, opts.targetId, opts.clientIpHash || null]
    );

    return {
      ok: true as const,
      signature,
      signerAddress: normalizeAddress(wallet.address),
    };
  }, customPool);

  if (!txOutcome.ok) {
    throw new SignerVaultError(txOutcome.code, txOutcome.message);
  }

  return {
    signature: txOutcome.signature,
    signerAddress: txOutcome.signerAddress,
  };
}

export async function signReceiveBoxWithVault(
  opts: {
    tenantId: string;
    signerAddress: string;
    chainId: number;
    contractAddress: string;
    boxId: bigint | string;
    exceptionUnits: string[];
    reason: string;
    nonce: bigint | number;
    deadline: bigint | number;
    clientIpHash?: string;
    encryptionKey?: string;
  },
  customPool?: AnyPgPool | null
): Promise<{ signature: string; signerAddress: string }> {
  const boxIdBig = BigInt(opts.boxId);
  const exceptionUnitsHash =
    opts.exceptionUnits.length === 0
      ? ethers.keccak256("0x")
      : ethers.solidityPackedKeccak256(
          opts.exceptionUnits.map(() => "bytes32"),
          opts.exceptionUnits
        );
  const reasonHash = ethers.keccak256(ethers.toUtf8Bytes(opts.reason));

  const domain = {
    name: "PharmaTreeV3",
    version: "3",
    chainId: BigInt(opts.chainId),
    verifyingContract: ethers.getAddress(opts.contractAddress),
  };

  return authorizeAndSignWithVault(
    {
      tenantId: opts.tenantId,
      signerAddress: opts.signerAddress,
      opType: "RECEIVE_BOX",
      targetId: boxIdBig.toString(),
      clientIpHash: opts.clientIpHash,
      encryptionKey: opts.encryptionKey,
      signFn: (wallet) =>
        wallet.signTypedData(domain, RECEIVE_BOX_EIP712_TYPES, {
          boxId: boxIdBig,
          exceptionUnitsHash,
          reasonHash,
          nonce: BigInt(opts.nonce),
          deadline: BigInt(opts.deadline),
        }),
    },
    customPool
  );
}

export async function signForwardRequestWithVault(
  opts: {
    tenantId: string;
    signerAddress: string;
    chainId: number;
    forwarderAddress: string;
    opType: string;
    targetId: string;
    request: {
      from: string;
      to: string;
      value: bigint | number;
      gas: bigint | number;
      nonce: bigint | number;
      deadline: number;
      data: string;
    };
    clientIpHash?: string;
    encryptionKey?: string;
  },
  customPool?: AnyPgPool | null
): Promise<{ signature: string; signerAddress: string }> {
  if (normalizeAddress(opts.request.from) !== normalizeAddress(opts.signerAddress)) {
    throw new SignerVaultError(
      "SIGNER_FROM_MISMATCH",
      "ForwardRequest.from does not match requested managed signer address."
    );
  }

  const domain = {
    name: "PharmaTreeForwarder",
    version: "1",
    chainId: BigInt(opts.chainId),
    verifyingContract: ethers.getAddress(opts.forwarderAddress),
  };

  return authorizeAndSignWithVault(
    {
      tenantId: opts.tenantId,
      signerAddress: opts.signerAddress,
      opType: opts.opType,
      targetId: opts.targetId,
      clientIpHash: opts.clientIpHash,
      encryptionKey: opts.encryptionKey,
      signFn: (wallet) =>
        wallet.signTypedData(domain, FORWARD_REQUEST_EIP712_TYPES, {
          from: ethers.getAddress(opts.request.from),
          to: ethers.getAddress(opts.request.to),
          value: BigInt(opts.request.value),
          gas: BigInt(opts.request.gas),
          nonce: BigInt(opts.request.nonce),
          deadline: Number(opts.request.deadline),
          data: opts.request.data,
        }),
    },
    customPool
  );
}

export { DurableStoreUnavailable };
