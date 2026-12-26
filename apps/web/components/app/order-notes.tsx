"use client";

import { noteHeading } from "@pns/domain/browser";
import type { Role } from "@pns/domain";
import { Tag } from "@/components/ui/tag";
import { actorText, type OrderNoteItem } from "@/lib/order-detail";
import { useOrderNotes } from "@/lib/order-detail-query";
import { LocalDate } from "./local-date";
import { NoteForm } from "./note-form";
import { DrawerSection, PartList } from "./order-part";

/** One note. Its text is plain text: no markup and no link is made from it. */
export function OrderNoteBody({ note, role }: { note: OrderNoteItem; role: Role }) {
  return (
    <>
      <p className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{noteHeading(note.type, note.holdReason)}</span>
        {"visibleToClient" in note && note.visibleToClient ? <Tag>Client can see this</Tag> : null}
      </p>
      {note.unreadable ? (
        <p className="text-muted-foreground">This note can&apos;t be shown right now.</p>
      ) : note.text ? (
        <p className="wrap-anywhere whitespace-pre-wrap">{note.text}</p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {actorText(note.author, role)} · <LocalDate iso={note.createdAt} withTime />
      </p>
    </>
  );
}

/** The order's notes, newest first, under the form for a new one (spec 0018 AC-19, AC-21). */
export function OrderNotes({
  orderId,
  role,
  canNote,
  onSaving,
}: {
  orderId: string;
  role: Role;
  /** The caller holds `orders.notes`. */
  canNote: boolean;
  /** True while a note is on its way. */
  onSaving: (saving: boolean) => void;
}) {
  return (
    <DrawerSection title="Notes">
      {canNote ? <NoteForm orderId={orderId} role={role} onSaving={onSaving} /> : null}
      <PartList part={useOrderNotes(orderId, role)} what="notes" empty="No notes yet.">
        {(note) => <OrderNoteBody note={note} role={role} />}
      </PartList>
    </DrawerSection>
  );
}
