import { describe, expect, it, vi } from "vitest";
import { EmailSendError, LogMailer, MemoryMailer, renderEmail, ResendMailer } from "./index";

const invite = {
  kind: "invite" as const,
  to: "ann@example.com",
  name: "Ann <script>",
  orgName: "Pack & Ship",
  link: "https://app.test/invite#t=abc",
};

describe("renderEmail", () => {
  it("escapes names in HTML and keeps the link in both parts", () => {
    const r = renderEmail(invite);
    expect(r.subject).toBe("You're invited to Pack & Ship");
    expect(r.html).toContain("Ann &lt;script&gt;");
    expect(r.html).not.toContain("<script>");
    expect(r.html).toContain('href="https://app.test/invite#t=abc"');
    expect(r.text).toContain("https://app.test/invite#t=abc");
  });

  it("the existing account notice carries no link", () => {
    const r = renderEmail({ kind: "existing_account", to: "a@b.c", name: "A" });
    expect(r.html).not.toContain("href");
  });
});

describe("transports", () => {
  it("memory keeps messages and can fail", async () => {
    const m = new MemoryMailer();
    await m.send(invite);
    expect(m.lastTo("ANN@example.com")).toEqual(invite);
    m.failing = true;
    await expect(m.send(invite)).rejects.toBeInstanceOf(EmailSendError);
  });

  it("log prints the kind and link", async () => {
    const lines: string[] = [];
    await new LogMailer((l) => lines.push(l)).send(invite);
    expect(lines[0]).toContain("kind=invite");
    expect(lines[0]).toContain("link=https://app.test/invite#t=abc");
  });

  it("resend posts the documented request and maps failures", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('{"id":"x"}', { status: 200 }));
    const mailer = new ResendMailer({ apiKey: "re_test", from: "P <no-reply@mail.x.test>", fetch });
    await mailer.send(invite);
    const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer re_test");
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body).toMatchObject({ from: "P <no-reply@mail.x.test>", to: ["ann@example.com"] });

    fetch.mockResolvedValueOnce(new Response("{}", { status: 422 }));
    await expect(mailer.send(invite)).rejects.toThrow("provider answered 422");
    fetch.mockRejectedValueOnce(new Error("ECONNRESET re_test"));
    const err = (await mailer.send(invite).catch((e: unknown) => e)) as Error;
    expect(err.message).toBe("Email not sent: provider unreachable"); // no key, no address
  });
});
