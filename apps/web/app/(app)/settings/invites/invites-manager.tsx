"use client";

import { useHydrated } from "../../../../lib/hydrated";
import { useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { api, messageOf } from "../../../../lib/api";
import { ErrorText, Field, Pager } from "../../../ui";

const option = z.object({ id: z.string(), code: z.string(), name: z.string() });
const optionsSchema = z.object({ clients: z.array(option), warehouses: z.array(option) });
const inviteSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  role: z.string(),
  kind: z.string(),
  status: z.string(),
  expiresAt: z.string(),
});
const listSchema = z.object({ items: z.array(inviteSchema), nextCursor: z.string().nullable() });
type Options = z.infer<typeof optionsSchema>;
type Invite = z.infer<typeof inviteSchema>;
const PAGE_SIZE = 50;

const STAFF_ROLES = ["admin", "finance", "supervisor", "operator"] as const;
const CLIENT_ROLES = ["client_admin", "client_viewer"] as const;
const WAREHOUSE_ROLES = new Set(["supervisor", "operator"]);
const label = (role: string) => role.replace("_", " ");

/** Invite form plus the list with resend and revoke (AC-12). */
export function InvitesManager({ isAdmin }: { isAdmin: boolean }) {
  const roles = isAdmin ? [...STAFF_ROLES, ...CLIENT_ROLES] : [...CLIENT_ROLES];
  const [role, setRole] = useState<string>(roles.at(-1)!);
  const [options, setOptions] = useState<Options>({ clients: [], warehouses: [] });
  const [items, setItems] = useState<Invite[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const hydrated = useHydrated();

  const [version, setVersion] = useState(0);
  const reload = () => setVersion((v) => v + 1);
  // Server side pages (CLAUDE.md): the cursor of the page being shown, and the next one.
  const [cursor, setCursor] = useState<string | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [previous, setPrevious] = useState<(string | null)[]>([]);

  useEffect(() => {
    let live = true;
    const query = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
    Promise.all([
      api("/api/v1/invites/options", { schema: optionsSchema }),
      api(`/api/v1/invites?limit=${PAGE_SIZE}${query}`, { schema: listSchema }),
    ])
      .then(([o, l]) => {
        if (!live) return;
        setOptions(o);
        setItems(l.items);
        setNext(l.nextCursor);
      })
      .catch((err: unknown) => live && setError(messageOf(err)));
    return () => {
      live = false;
    };
  }, [version, cursor]);

  const needsClients = (CLIENT_ROLES as readonly string[]).includes(role);
  const needsWarehouses = WAREHOUSE_ROLES.has(role);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formEl = e.currentTarget;
    const form = new FormData(formEl);
    const ids = (name: string) => form.getAll(name).map(String);
    setBusy(true);
    setError("");
    try {
      await api("/api/v1/invites", {
        body: {
          email: form.get("email"),
          name: form.get("name"),
          role,
          ...(needsClients ? { clientIds: ids("clientIds") } : {}),
          ...(needsWarehouses ? { warehouseIds: ids("warehouseIds") } : {}),
        },
        schema: z.unknown(),
      });
      formEl.reset();
      toast.success("Invite sent");
      reload();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  async function act(id: string, action: "resend" | "revoke") {
    try {
      await api(`/api/v1/invites/${id}/${action}`, { body: {}, schema: z.unknown() });
      toast.success(
        action === "resend" ? "A new link was sent. The old one stops working." : "Invite revoked",
      );
      reload();
    } catch (err) {
      toast.error(messageOf(err));
    }
  }

  const choices = needsClients ? options.clients : needsWarehouses ? options.warehouses : [];
  return (
    <>
      <form method="post" onSubmit={(e) => void onSubmit(e)}>
        <ErrorText>{error}</ErrorText>
        <Field label="Email" name="email" type="email" required />
        <Field label="Name" name="name" required maxLength={120} />
        <label className="field">
          <span>Role</span>
          <select value={role} onChange={(e) => setRole(e.target.value)} name="role">
            {roles.map((r) => (
              <option key={r} value={r}>
                {label(r)}
              </option>
            ))}
          </select>
        </label>
        {choices.length > 0 && (
          <fieldset className="checks" style={{ border: 0, padding: 0 }}>
            <span className="muted">{needsClients ? "Clients" : "Warehouses"}</span>
            {choices.map((c) => (
              <label key={c.id}>
                <input
                  type="checkbox"
                  name={needsClients ? "clientIds" : "warehouseIds"}
                  value={c.id}
                />
                {c.code} · {c.name}
              </label>
            ))}
          </fieldset>
        )}
        <button className="primary" type="submit" disabled={busy || !hydrated}>
          Send invite
        </button>
      </form>

      <h2>Sent</h2>
      {items.length === 0 ? (
        <p className="muted">No invites yet.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Person</th>
              <th>Role</th>
              <th>Status</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {items.map((i) => {
              const open = i.status === "pending" || i.status === "sent" || i.status === "expired";
              return (
                <tr key={i.id}>
                  <td>
                    {i.name}
                    <br />
                    <span className="muted">{i.email}</span>
                  </td>
                  <td>
                    {label(i.role)}
                    {i.kind === "recovery" ? " (recovery)" : ""}
                  </td>
                  <td>
                    <span className="pill">{i.status}</span>
                  </td>
                  <td>
                    {open && (
                      <div className="row">
                        <button type="button" onClick={() => void act(i.id, "resend")}>
                          Resend
                        </button>
                        <button type="button" onClick={() => void act(i.id, "revoke")}>
                          Revoke
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <Pager
        hasPrevious={previous.length > 0}
        hasNext={next !== null}
        onPrevious={() => {
          setCursor(previous.at(-1) ?? null);
          setPrevious(previous.slice(0, -1));
        }}
        onNext={() => {
          setPrevious([...previous, cursor]);
          setCursor(next);
        }}
      />
    </>
  );
}
