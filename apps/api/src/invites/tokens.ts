import { createHash, randomBytes } from "node:crypto";

/** 32 random bytes, base64url: the link token. Only its SHA256 is stored. */
export const newToken = (): string => randomBytes(32).toString("base64url");
export const hashToken = (token: string): string =>
  createHash("sha256").update(token, "utf8").digest("hex");

export const INVITE_TTL_MS = 7 * 24 * 3_600_000;
