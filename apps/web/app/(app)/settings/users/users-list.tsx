"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { useCursorPages } from "../../../../lib/cursor-pages";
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

/** Users the caller may see, with the admin's two factor reset (spec 0004 AC-13). */
export function UsersList({ myId, canReset }: { myId: string; canReset: boolean }) {
  const [items, setItems] = useState<User[]>([]);
  const [error, setError] = useState("");

  const [version, setVersion] = useState(0);
  const pages = useCursorPages();
  const { cursor, loaded, failed } = pages;

  useEffect(() => {
    let live = true;
    const query = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
    api(`/api/v1/users?limit=${PAGE_SIZE}${query}`, { schema: listSchema })
      .then((l) => {
        if (!live) return;
        setItems(l.items);
        loaded(l.nextCursor);
      })
      .catch((err: unknown) => {
        if (!live) return;
        failed();
        setError(messageOf(err));
      });
    return () => {
      live = false;
    };
  }, [version, cursor, loaded, failed]);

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
                {canReset && u.mfaEnabled && u.id !== myId && (
                  <button type="button" onClick={() => void reset(u)}>
                    Reset two factor
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Pager {...pages.pager} />
    </>
  );
}
