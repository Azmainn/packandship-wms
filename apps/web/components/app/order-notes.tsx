"use client";

import { noteHeading } from "@pns/domain/browser";
import type { Role } from "@pns/domain";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";
import { Tag } from "@/components/ui/tag";
import { useNoteState } from "@/lib/note-state";
import { actorText, NOTE_EXISTS, type OrderNoteItem } from "@/lib/order-detail";
import { useOrderNotes } from "@/lib/order-detail-query";
import { useMounted } from "@/lib/use-mounted";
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

/**
 * "Add note", and in its place the form (Ayaz, 26 Dec 2026). The form is there by itself when
 * this order still has a note that was typed and not saved, or one with no clear answer.
 */
function AddNote({ orderId, role }: { orderId: string; role: Role }) {
  const note = useNoteState(orderId, role);
  const [exists, setExists] = useState(false);
  /** The person asked for the form just now, so it takes the focus; one that was left does not. */
  const [asked, setAsked] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const mounted = useMounted();
  if (note.state) {
    return (
      <NoteForm
        role={role}
        state={note.state}
        focus={asked}
        onChange={note.change}
        onSave={() =>
          void note.save((result) => {
            if (!mounted.current) return false;
            // The form is gone, and the focus was in it.
            flushSync(() => {
              setExists(result === "exists");
              setAsked(false);
            });
            button.current?.focus();
            return true;
          })
        }
      />
    );
  }
  return (
    <div className="grid justify-items-start gap-3">
      {exists ? (
        <p role="alert" className="text-sm">
          {NOTE_EXISTS}
        </p>
      ) : null}
      <Button
        ref={button}
        onClick={() => {
          setExists(false);
          setAsked(true);
          note.open();
        }}
      >
        Add note
      </Button>
    </div>
  );
}

/** The order's notes, newest first, under "Add note" (spec 0018 AC-19, AC-21). */
export function OrderNotes({
  orderId,
  role,
  canNote,
}: {
  orderId: string;
  role: Role;
  /** The caller holds `orders.notes`. */
  canNote: boolean;
}) {
  return (
    <DrawerSection title="Notes">
      {canNote ? <AddNote orderId={orderId} role={role} /> : null}
      <PartList part={useOrderNotes(orderId, role)} what="notes" empty="No notes yet.">
        {(note) => <OrderNoteBody note={note} role={role} />}
      </PartList>
    </DrawerSection>
  );
}
