"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { ConfirmDialog } from "@/components/app/confirm-dialog";
import { Button } from "@/components/ui/button";
import { api, messageOf } from "@/lib/api";
import { invitesKey } from "@/lib/invites";

/** Resend and revoke for one open invite (spec 0004 AC-12). Both reload every invite list. */
export function InviteActions({ id, email }: { id: string; email: string }) {
  const [resending, setResending] = useState(false);
  const queryClient = useQueryClient();
  const reload = () => queryClient.invalidateQueries({ queryKey: invitesKey });

  async function resend() {
    setResending(true);
    try {
      await api(`/api/v1/invites/${id}/resend`, { body: {}, schema: z.unknown() });
      toast.success("A new link was sent. The old one stops working.");
      await reload();
    } catch (err) {
      toast.error(messageOf(err));
    } finally {
      setResending(false);
    }
  }

  // Revoking is destructive, so it is confirmed in a dialog; a failure stays there.
  async function revoke() {
    await api(`/api/v1/invites/${id}/revoke`, { body: {}, schema: z.unknown() });
    toast.success("Invite revoked");
    await reload();
  }

  return (
    <span className="inline-flex gap-2">
      <Button size="sm" loading={resending} onClick={() => void resend()}>
        Resend
      </Button>
      <ConfirmDialog
        title="Revoke this invite?"
        description={`The link sent to ${email} stops working at once.`}
        actionLabel="Revoke invite"
        variant="danger"
        onConfirm={revoke}
        trigger={<Button size="sm">Revoke</Button>}
      />
    </span>
  );
}
