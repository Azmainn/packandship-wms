"use client";

import { DotsThreeIcon } from "@phosphor-icons/react";
import { type User, userSchema } from "@pns/shared/users";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/app/confirm-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { api } from "@/lib/api";
import { type UserAction, userActions, type UserManager } from "@/lib/users";
import { EditUserDialog } from "./edit-user-dialog";

const LABELS: Record<UserAction, string> = {
  edit: "Edit role and access",
  deactivate: "Deactivate",
  reactivate: "Reactivate",
};

/** What the caller may do with one person, behind a menu (spec 0024 AC-10). */
export function UserActions({
  user,
  me,
  onChanged,
}: {
  user: User;
  me: UserManager;
  /** Reads the list again: after a save, and after a refusal that says the row is out of date. */
  onChanged: () => Promise<unknown>;
}) {
  const [dialog, setDialog] = useState<UserAction | null>(null);
  const actions = userActions(user, me);
  const close = (open: boolean) => {
    if (!open) setDialog(null);
  };

  async function run(command: "deactivate" | "reactivate") {
    try {
      await api(`/api/v1/users/${user.id}/${command}`, { body: {}, schema: userSchema });
    } catch (error) {
      void onChanged();
      throw error;
    }
    toast.success(`${user.name} is ${command === "deactivate" ? "deactivated" : "active again"}`);
    await onChanged();
  }

  // The dialogs stay after the menu is gone: a refresh may change the row under an open one.
  return (
    <>
      {actions.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon" aria-label={`Actions for ${user.name}`}>
              <DotsThreeIcon aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {actions.map((action) => (
              <DropdownMenuItem
                key={action}
                variant={action === "deactivate" ? "danger" : "default"}
                onSelect={() => setDialog(action)}
              >
                {LABELS[action]}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      <ConfirmDialog
        open={dialog === "deactivate"}
        onOpenChange={close}
        title={`Deactivate ${user.name}?`}
        description="They are signed out right away and can't sign in until someone reactivates them. Nothing they did is removed."
        actionLabel="Deactivate"
        variant="danger"
        onConfirm={() => run("deactivate")}
      />
      <ConfirmDialog
        open={dialog === "reactivate"}
        onOpenChange={close}
        title={`Reactivate ${user.name}?`}
        description="They have to sign in again, with the password and two factor they had. They then see what they saw before."
        actionLabel="Reactivate"
        onConfirm={() => run("reactivate")}
      />
      <EditUserDialog
        user={user}
        open={dialog === "edit"}
        onOpenChange={close}
        onChanged={onChanged}
      />
    </>
  );
}
