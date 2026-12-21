"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { api, messageOf } from "../../../../lib/api";
import { ErrorText, Pager } from "../../../ui";

const userSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.string(),
  status: z.string(),
  mfaEnabled: z.boolean(),
});
const listSchema = z.object({ items: z.array(userSchema), nextCursor: z.string().nullable() });
type User = z.infer<typeof userSchema>;
const PAGE_SIZE = 50;

/** Users in the org, with the admin's two factor reset (AC-13). */
export function UsersList({ myId }: { myId: string }) {
  const [items, setItems] = useState<User[]>([]);
  const [error, setError] = useState("");

  const [version, setVersion] = useState(0);
  // Server side pages (CLAUDE.md): the cursor of the page being shown, and the next one.
  const [cursor, setCursor] = useState<string | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [previous, setPrevious] = useState<(string | null)[]>([]);

  useEffect(() => {
    let live = true;
    const query = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
    api(`/api/v1/users?limit=${PAGE_SIZE}${query}`, { schema: listSchema })
      .then((l) => {
        if (!live) return;
        setItems(l.items);
        setNext(l.nextCursor);
      })
      .catch((err: unknown) => live && setError(messageOf(err)));
    return () => {
      live = false;
    };
  }, [version, cursor]);

  async function reset(u: User) {
    try {
      await api(`/api/v1/users/${u.id}/two-factor/reset`, { body: {}, schema: z.unknown() });
      toast.success(`Two factor reset. ${u.email} got a link to set up again.`);
      setVersion((v) => v + 1);
    } catch (err) {
      toast.error(messageOf(err));
    }
  }

  return (
    <>
      <ErrorText>{error}</ErrorText>
      <table>
        <thead>
          <tr>
            <th>Person</th>
            <th>Role</th>
            <th>Status</th>
            <th>Two factor</th>
            <th aria-label="Actions" />
          </tr>
        </thead>
        <tbody>
          {items.map((u) => (
            <tr key={u.id}>
              <td>
                {u.name}
                <br />
                <span className="muted">{u.email}</span>
              </td>
              <td>{u.role.replace("_", " ")}</td>
              <td>
                <span className="pill">{u.status}</span>
              </td>
              <td>{u.mfaEnabled ? "On" : "Off"}</td>
              <td>
                {u.mfaEnabled && u.id !== myId && (
                  <button type="button" onClick={() => void reset(u)}>
                    Reset two factor
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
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
