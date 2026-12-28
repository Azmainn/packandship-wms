import { ClientsPanel } from "@/components/app/clients-panel";
import { Sheet } from "@/components/app/sheet";

/**
 * Overview's "Your clients" (spec 0009 AC-10): every client the server puts in the
 * caller's scope, with the same table and read only drawer as Store management. It
 * ignores the client switcher, which is only a browser filter.
 */
export function YourClients({
  canInvite,
  canMatch,
  whenEmpty,
}: {
  canInvite: boolean;
  canMatch: boolean;
  /** What to do about an empty list, for someone who can't add a client. */
  whenEmpty?: string | undefined;
}) {
  return (
    <Sheet aria-labelledby="your-clients-h" data-testid="your-clients" className="p-0 pb-4">
      <h2 id="your-clients-h" className="p-4 text-md font-semibold">
        Your clients
      </h2>
      <ClientsPanel
        canInvite={canInvite}
        canMatch={canMatch}
        empty={{ title: "No clients yet", description: whenEmpty }}
      />
    </Sheet>
  );
}
