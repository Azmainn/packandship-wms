/**
 * Mailer port (spec 0004). The app sends a typed message; a transport delivers it.
 * Transports: `resend` (staging and production once the `mail.` domain is verified),
 * `log` (prints the message, links included, while no real customer data exists)
 * and `memory` (tests). Feature 8 may move sending onto the outbox.
 */

export type EmailMessage =
  | { kind: "invite"; to: string; name: string; orgName: string; link: string }
  | { kind: "recovery"; to: string; name: string; orgName: string; link: string }
  | { kind: "reset_password"; to: string; name: string; link: string }
  | { kind: "existing_account"; to: string; name: string };

export interface Mailer {
  /** Resolves once the transport accepted the message; rejects with `EmailSendError`. */
  send(message: EmailMessage): Promise<void>;
}

/** The transport refused or could not be reached. Never carries the message or address. */
export class EmailSendError extends Error {
  constructor(reason: string) {
    super(`Email not sent: ${reason}`);
    this.name = "EmailSendError";
  }
}

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

const escapeHtml = (v: string) =>
  v.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );

function layout(paragraphs: string[], link?: { href: string; label: string }): string {
  const body = paragraphs
    .map((p) => `<p style="margin:0 0 16px;color:#111">${escapeHtml(p)}</p>`)
    .join("");
  const button = link
    ? `<p style="margin:24px 0"><a href="${escapeHtml(link.href)}" style="background:#1F5EFF;color:#fff;padding:10px 18px;border-radius:999px;text-decoration:none">${escapeHtml(link.label)}</a></p>`
    : "";
  return `<!doctype html><html><body style="margin:0;background:#f4f4f4;font-family:Inter,system-ui,sans-serif"><div style="max-width:520px;margin:32px auto;background:#fff;border:1px solid #e5e5e5;border-radius:8px;padding:32px;font-size:14px;line-height:1.5">${body}${button}<p style="margin:24px 0 0;color:#6b6b6b;font-size:12px">Pack and Ship</p></div></body></html>`;
}

/** Subject, plain text and HTML for a message. Names are escaped; links are ours. */
export function renderEmail(message: EmailMessage): RenderedEmail {
  switch (message.kind) {
    case "invite": {
      const lines = [
        `Hi ${message.name},`,
        `You have been invited to ${message.orgName} on Pack and Ship.`,
        "Open the link below to set your password. It works once and expires in 7 days.",
      ];
      return {
        subject: `You're invited to ${message.orgName}`,
        text: [...lines, message.link].join("\n\n"),
        html: layout(lines, { href: message.link, label: "Set your password" }),
      };
    }
    case "recovery": {
      const lines = [
        `Hi ${message.name},`,
        `An admin of ${message.orgName} reset your two factor sign in.`,
        "Open the link below to set a new password. It works once and expires in 7 days.",
        "If you didn't ask for this, tell your admin.",
      ];
      return {
        subject: "Set a new password for Pack and Ship",
        text: [...lines, message.link].join("\n\n"),
        html: layout(lines, { href: message.link, label: "Set a new password" }),
      };
    }
    case "reset_password": {
      const lines = [
        `Hi ${message.name},`,
        "Open the link below to reset your password. It works once and expires in 30 minutes.",
        "If you didn't ask for this, you can ignore this email.",
      ];
      return {
        subject: "Reset your Pack and Ship password",
        text: [...lines, message.link].join("\n\n"),
        html: layout(lines, { href: message.link, label: "Reset password" }),
      };
    }
    case "existing_account": {
      const lines = [
        `Hi ${message.name},`,
        "Someone tried to invite this email address to Pack and Ship, but it already has an account.",
        "Nothing changed. Sign in as usual, or ignore this email.",
      ];
      return {
        subject: "Someone tried to invite you to Pack and Ship",
        text: lines.join("\n\n"),
        html: layout(lines),
      };
    }
  }
}

/** Keeps every message; tests read `sent`. */
export class MemoryMailer implements Mailer {
  readonly sent: EmailMessage[] = [];
  /** Set to make the next sends fail, as an outage would. */
  failing = false;

  send(message: EmailMessage): Promise<void> {
    if (this.failing) return Promise.reject(new EmailSendError("memory transport set to fail"));
    this.sent.push(message);
    return Promise.resolve();
  }

  /** The last message sent to `to`, if any. */
  lastTo(to: string): EmailMessage | undefined {
    return this.sent.findLast((m) => m.to.toLowerCase() === to.toLowerCase());
  }
}

/**
 * Prints the message to a log function, link included. The one exception to "never
 * log tokens"; the API refuses it at boot once `REAL_CUSTOMER_DATA=true`.
 */
export class LogMailer implements Mailer {
  constructor(private readonly log: (line: string) => void) {}

  send(message: EmailMessage): Promise<void> {
    const { subject } = renderEmail(message);
    const link = "link" in message ? ` link=${message.link}` : "";
    this.log(`[mail:log] kind=${message.kind} to=${message.to} subject="${subject}"${link}`);
    return Promise.resolve();
  }
}

export interface ResendOptions {
  apiKey: string;
  /** Sender, e.g. `Pack and Ship <no-reply@mail.example.com>` (the verified `mail.` domain). */
  from: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Resend's send email API: `POST https://api.resend.com/emails`, bearer key, JSON
 * `{ from, to, subject, html, text }`, answers `{ id }`
 * (https://resend.com/docs/api-reference/emails/send-email).
 */
export class ResendMailer implements Mailer {
  readonly #fetch: typeof fetch;

  constructor(private readonly options: ResendOptions) {
    this.#fetch = options.fetch ?? fetch;
  }

  async send(message: EmailMessage): Promise<void> {
    const rendered = renderEmail(message);
    let res: Response;
    try {
      res = await this.#fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.options.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          from: this.options.from,
          to: [message.to],
          subject: rendered.subject,
          html: rendered.html,
          text: rendered.text,
        }),
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 10_000),
      });
    } catch {
      throw new EmailSendError("provider unreachable");
    }
    if (!res.ok) throw new EmailSendError(`provider answered ${res.status}`);
  }
}
