"use client";

import type { Role } from "@pns/domain";
import { actorText } from "@/lib/order-detail";
import { useOrderHistory } from "@/lib/order-detail-query";
import { LocalDate } from "./local-date";
import { DrawerSection, PartList } from "./order-part";

/** What happened to the order, newest first, in the server's own sentences (spec 0018 AC-16). */
export function OrderHistory({ orderId, role }: { orderId: string; role: Role }) {
  return (
    <DrawerSection title="History">
      <PartList part={useOrderHistory(orderId)} what="history" empty="Nothing happened yet.">
        {({ text, actor, at }) => (
          <>
            <p className="wrap-anywhere">{text}</p>
            <p className="text-xs text-muted-foreground">
              {actorText(actor, role)} · <LocalDate iso={at} withTime />
            </p>
          </>
        )}
      </PartList>
    </DrawerSection>
  );
}
