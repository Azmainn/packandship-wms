import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Users the auth story creates, shared with the projects that run after it
 * (playwright.config.ts `dependencies`).
 */
export const OPERATOR = "operator.e2e@example.com";
/** The operator's password once the forgot password test has reset it. */
export const OPERATOR_FINAL_PASSWORD = "operator new passphrase 333";

export const ADMIN_PASSWORD = "first admin long passphrase 1";
/** The first admin's two factor secret, written by the auth story for later specs. */
export const ADMIN_FILE = join(tmpdir(), "pns-e2e-admin.json");

export const CLIENT_ADMIN = "client.admin.e2e@example.com";
export const CLIENT_ADMIN_PASSWORD = "client admin long passphrase 4";
