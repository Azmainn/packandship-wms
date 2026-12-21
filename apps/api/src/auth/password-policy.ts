import { createHash } from "node:crypto";

export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;

export type PasswordProblem = "too_short" | "too_long" | "breached";

export interface PasswordPolicyOptions {
  fetch?: typeof fetch;
  /** How long to wait for Pwned Passwords before failing open (spec: 3 seconds). */
  timeoutMs?: number;
  /** Told when the breach check could not run; the password is then judged on length only. */
  onUnavailable?: () => void;
}

/**
 * AC-9: 12 to 128 characters and never seen in the Have I Been Pwned breach list.
 * Only the first 5 hex characters of the SHA1 leave the server (k-anonymity range
 * API, padded responses). Never call this inside an open database transaction:
 * the lookup can take up to `timeoutMs`.
 */
export class PasswordPolicy {
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;
  readonly #onUnavailable: () => void;

  constructor(options: PasswordPolicyOptions = {}) {
    this.#fetch = options.fetch ?? fetch;
    this.#timeoutMs = options.timeoutMs ?? 3_000;
    this.#onUnavailable = options.onUnavailable ?? (() => undefined);
  }

  /** `null` when the password is acceptable, else the reason it is refused. */
  async check(password: string): Promise<PasswordProblem | null> {
    // Counted in code points, so an emoji counts once, as a person would count it.
    const length = [...password].length;
    if (length < PASSWORD_MIN) return "too_short";
    if (length > PASSWORD_MAX) return "too_long";
    return (await this.#breached(password)) ? "breached" : null;
  }

  async #breached(password: string): Promise<boolean> {
    const sha1 = createHash("sha1").update(password, "utf8").digest("hex").toUpperCase();
    const prefix = sha1.slice(0, 5);
    const suffix = sha1.slice(5);
    let body: string;
    try {
      const res = await this.#fetch(`https://api.pwnedpasswords.com/range/${prefix}`, {
        headers: { "add-padding": "true", "user-agent": "pack-and-ship-wms" },
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
      if (!res.ok) throw new Error(`status ${res.status}`);
      body = await res.text();
    } catch {
      this.#onUnavailable();
      return false; // fail open: the length rule still holds
    }
    for (const line of body.split(/\r?\n/)) {
      const [s, count] = line.trim().split(":");
      // Padding rows carry a count of 0 and are ignored.
      if (s === suffix && Number(count) >= 1) return true;
    }
    return false;
  }
}
