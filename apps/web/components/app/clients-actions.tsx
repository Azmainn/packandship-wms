"use client";

import type { ClientCommand } from "@pns/domain/browser";
import { DotsThreeIcon } from "@phosphor-icons/react";
import Link from "next/link";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ApiFailure } from "@/lib/api";
import {
  type ClientAction,
  clientActions,
  type ClientDetail,
  commandLanded,
  isUnsure,
  saveFailure,
} from "@/lib/clients";
import { useClientWrites } from "@/lib/clients-query";
import { inviteLink } from "@/lib/invites";
import { ConfirmDialog } from "./confirm-dialog";
import { EditClientDialog } from "./clients-edit-dialog";
import { useMounted } from "@/lib/use-mounted";

const LABELS: Record<ClientAction, string> = {
  edit: "Edit",
  activate: "Activate",
  pause: "Pause",
  resume: "Resume",
  archive: "Archive",
  restore: "Restore",
};
const DONE = {
  activate: "Client activated",
  pause: "Client paused",
  resume: "Client resumed",
  archive: "Client archived",
  restore: "Client restored. It is paused until you resume it.",
} as const;
/** The commands that ask first: what will happen, in one or two sentences. */
const ASKS = {
  pause: "Orders keep arriving, but nothing ships for this client until you resume it.",
  archive: "This client's users lose access at once. You can restore it later.",
} as const;
type Asks = keyof typeof ASKS;
const asksFirst = (action: ClientAction): action is Asks => Object.hasOwn(ASKS, action);

/**
 * What an admin can do with one client (spec 0015 AC-15): one main button by status, and a
 * menu with the rest. Activate, Resume and Restore act at once; Pause and Archive ask
 * first, and show a refusal in their dialog. The server decides again.
 */
export function ClientActions({ client, canInvite }: { client: ClientDetail; canInvite: boolean }) {
  const [dialog, setDialog] = useState<"edit" | Asks | null>(null);
  const [busy, setBusy] = useState(false);
  const writes = useClientWrites(client.id);
  const mounted = useMounted();
  const { main, menu } = clientActions(client.status);
  const close = (open: boolean) => {
    if (!open) setDialog(null);
  };

  // The command whose last try had no clear answer.
  const unsure = useRef<ClientCommand | null>(null);
  /**
   * Sends one command. After a try with no clear answer, a refusal that says the client is
   * already where the command leads means that try went through.
   */
  async function run(command: ClientCommand) {
    try {
      await writes.command(command);
    } catch (error) {
      if (!(unsure.current === command && commandLanded(command, error))) {
        unsure.current = isUnsure(error) ? command : null;
        throw error;
      }
    }
    unsure.current = null;
    toast.success(DONE[command]);
  }

  async function start(action: ClientAction) {
    if (action === "edit" || asksFirst(action)) {
      setDialog(action);
      return;
    }
    if (busy) return;
    setBusy(true);
    try {
      await run(action);
    } catch (error) {
      toast.error(saveFailure(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {menu.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon" aria-label="More actions" disabled={busy}>
              <DotsThreeIcon aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {menu.map((action) => (
              <DropdownMenuItem
                key={action}
                variant={action === "archive" ? "danger" : "default"}
                onSelect={() => void start(action)}
              >
                {LABELS[action]}
              </DropdownMenuItem>
            ))}
            {canInvite ? (
              <DropdownMenuItem asChild className="no-underline">
                <Link href={inviteLink(client.id)}>Invite user</Link>
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      <Button variant="primary" loading={busy} onClick={() => void start(main)}>
        {LABELS[main]}
      </Button>
      <EditClientDialog client={client} open={dialog === "edit"} onOpenChange={close} />
      {(["pause", "archive"] as const).map((action) => (
        <ConfirmDialog
          key={action}
          open={dialog === action}
          onOpenChange={close}
          title={`${LABELS[action]} this client?`}
          description={ASKS[action]}
          actionLabel={`${LABELS[action]} client`}
          variant={action === "archive" ? "danger" : "normal"}
          onConfirm={async () => {
            try {
              await run(action);
            } catch (error) {
              // With the drawer gone a toast says it, else the dialog does.
              if (!mounted.current) toast.error(saveFailure(error));
              else if (isUnsure(error)) throw new ApiFailure(0, "UNSURE", saveFailure(error));
              else throw error;
            }
          }}
        />
      ))}
    </>
  );
}
