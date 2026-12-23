"use client";

import {
  ArchiveIcon,
  CopyIcon,
  DotsThreeIcon,
  PackageIcon,
  PrinterIcon,
  TagIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import { type ReactNode, useId, useState } from "react";
import { Combobox } from "@/components/app/combobox";
import { ConfirmDialog } from "@/components/app/confirm-dialog";
import { Money, Weight } from "@/components/app/money";
import { FilterBar, type FilterBarItem } from "@/components/app/filter-bar";
import { PageHeader } from "@/components/app/page-header";
import { ProductPhoto } from "@/components/app/product-photo";
import { ScanInput } from "@/components/app/scan-input";
import { EmptyState, ErrorState } from "@/components/app/states";
import { OrderStatusPill, StatusPill } from "@/components/app/status-pill";
import { TabLinks } from "@/components/app/tab-links";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tag } from "@/components/ui/tag";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ApiFailure } from "@/lib/api";
import { ORDER_STATUS_DISPLAY, type OrderStatus } from "@/lib/status";
import { SHOWCASE_CLIENTS } from "./showcase-data";

/** One part of the page, set off by a line, so the examples may hold a Sheet themselves. */
export function ShowcaseSection({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className="min-w-0 border-t border-border pt-6 first:border-t-0 first:pt-0"
    >
      <h2 id={id} className="mb-4 text-md font-semibold">
        {title}
      </h2>
      {children}
    </section>
  );
}

/** A small grey caption over one example. */
function Example({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid content-start gap-2">
      <p className="text-xs text-muted-foreground">{label}</p>
      {children}
    </div>
  );
}

function ChoiceControls() {
  const [carrier, setCarrier] = useState("usps");
  const [client, setClient] = useState<string | null>("c-2");
  const [notify, setNotify] = useState(true);
  const [picked, setPicked] = useState(true);
  return (
    <div className="grid gap-6 md:grid-cols-2">
      <Field label="Carrier">
        {(c) => (
          <Select value={carrier} onValueChange={setCarrier}>
            <SelectTrigger {...c}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="usps">USPS</SelectItem>
              <SelectItem value="ups">UPS</SelectItem>
              <SelectItem value="fedex">FedEx</SelectItem>
              <SelectItem value="dhl" disabled>
                DHL (not connected)
              </SelectItem>
            </SelectContent>
          </Select>
        )}
      </Field>
      <Field label="Service" hint="Placeholder state: nothing chosen yet.">
        {(c) => (
          <Select>
            <SelectTrigger {...c}>
              <SelectValue placeholder="Choose a service" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ground">Ground Advantage</SelectItem>
              <SelectItem value="priority">Priority Mail</SelectItem>
            </SelectContent>
          </Select>
        )}
      </Field>
      <Field label="Client" hint="Type to search.">
        {(c) => (
          <Combobox
            {...c}
            options={SHOWCASE_CLIENTS}
            value={client}
            onChange={setClient}
            placeholder="Choose a client"
            searchLabel="Search clients"
          />
        )}
      </Field>
      <Field label="Package type" error="Choose a package type.">
        {(c) => (
          <Select>
            <SelectTrigger {...c}>
              <SelectValue placeholder="Choose a package type" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="box">Box</SelectItem>
              <SelectItem value="poly">Poly mailer</SelectItem>
            </SelectContent>
          </Select>
        )}
      </Field>
      <Field label="Disabled select">
        {(c) => (
          <Select disabled defaultValue="main">
            <SelectTrigger {...c}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="main">Main warehouse</SelectItem>
            </SelectContent>
          </Select>
        )}
      </Field>
      <Field label="Disabled combobox">
        {(c) => (
          <Combobox
            {...c}
            options={SHOWCASE_CLIENTS}
            value={null}
            onChange={() => undefined}
            disabled
          />
        )}
      </Field>

      <fieldset className="grid content-start gap-3">
        <legend className="mb-2 text-xs text-muted-foreground">Checkboxes</legend>
        <CheckRow id="cb-on" label="Checked" checked={picked} onChange={setPicked} />
        <CheckRow id="cb-off" label="Not checked" checked={false} onChange={() => undefined} />
        <CheckRow
          id="cb-mixed"
          label="Mixed (some rows of a page)"
          checked="indeterminate"
          onChange={() => undefined}
        />
        <CheckRow
          id="cb-dis"
          label="Disabled (at the selection cap)"
          checked={false}
          disabled
          onChange={() => undefined}
        />
      </fieldset>

      <fieldset className="grid content-start gap-3">
        <legend className="mb-2 text-xs text-muted-foreground">Switches</legend>
        <div className="flex items-center gap-3">
          <Switch id="sw-notify" checked={notify} onCheckedChange={setNotify} />
          <Label htmlFor="sw-notify" className="text-sm text-foreground">
            Email the client when a label is bought
          </Label>
        </div>
        <div className="flex items-center gap-3">
          <Switch id="sw-dis" disabled />
          <Label htmlFor="sw-dis" className="text-sm text-foreground">
            Disabled
          </Label>
        </div>
      </fieldset>
    </div>
  );
}

function CheckRow({
  id,
  label,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  checked: boolean | "indeterminate";
  disabled?: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <Checkbox
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(v) => onChange(v === true)}
      />
      <Label htmlFor={id} className="text-sm text-foreground">
        {label}
      </Label>
    </div>
  );
}

/** Each field kind a toolbar can hold, inside a FilterBar. */
export function ToolbarFields() {
  const [tracking, setTracking] = useState("");
  const [zone, setZone] = useState("any");
  const [supplier, setSupplier] = useState<string | null>(null);
  const [late, setLate] = useState(false);
  const [live, setLive] = useState(false);
  const filter = (id: string, label: string, value: string, render: FilterBarItem["render"]) => ({
    id,
    label,
    primary: true,
    value,
    defaultValue: id === "zone" ? "any" : "",
    render,
  });
  return (
    <FilterBar
      label="Toolbar fields"
      filters={[
        filter("tracking", "Tracking", tracking, (id) => (
          <Input
            id={id}
            className="w-44"
            placeholder="Starts with"
            value={tracking}
            onChange={(e) => setTracking(e.target.value)}
          />
        )),
        filter("zone", "Zone", zone, (id) => (
          <Select value={zone} onValueChange={setZone}>
            <SelectTrigger id={id}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="any">Any zone</SelectItem>
              <SelectItem value="1">Zone 1</SelectItem>
            </SelectContent>
          </Select>
        )),
        filter("supplier", "Supplier", supplier ?? "", (id) => (
          <Combobox
            id={id}
            options={SHOWCASE_CLIENTS}
            value={supplier}
            onChange={setSupplier}
            placeholder="Any supplier"
          />
        )),
        filter("late", "Late only", late ? "yes" : "", (id) => (
          <Checkbox id={id} checked={late} onCheckedChange={(v) => setLate(v === true)} />
        )),
        filter("live", "Live only", live ? "yes" : "", (id) => (
          <Switch id={id} checked={live} onCheckedChange={setLive} />
        )),
      ]}
      onClearAll={() => {
        setTracking("");
        setZone("any");
        setSupplier(null);
        setLate(false);
        setLive(false);
      }}
    />
  );
}

const STATUSES = Object.keys(ORDER_STATUS_DISPLAY) as OrderStatus[];

function TagsAndPills() {
  return (
    <div className="grid gap-6">
      <Example label="Tags">
        <div className="flex flex-wrap gap-2">
          <Tag>Fragile</Tag>
          <Tag>
            <TagIcon aria-hidden />
            Gift note
          </Tag>
          <Tag>2 packages</Tag>
          <Tag className="max-w-60">
            <span className="truncate">
              A very long tag that is cut off with an ellipsis at the edge
            </span>
          </Tag>
        </div>
      </Example>
      <Example label="Order status pills (every status)">
        <div className="flex flex-wrap gap-2">
          {STATUSES.map((s) => (
            <OrderStatusPill key={s} status={s} />
          ))}
        </div>
      </Example>
      <Example label="Failure (red is kept for failures)">
        <div className="flex flex-wrap gap-2">
          <StatusPill label="Label failed" tone="red" />
          <StatusPill label="Address invalid" tone="red" />
        </div>
      </Example>
    </div>
  );
}

function Overlays() {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button>
            Actions
            <DotsThreeIcon aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuLabel>Order #1001</DropdownMenuLabel>
          <DropdownMenuItem>
            <PrinterIcon aria-hidden />
            Reprint label
          </DropdownMenuItem>
          <DropdownMenuItem>
            <CopyIcon aria-hidden />
            Copy tracking number
          </DropdownMenuItem>
          <DropdownMenuItem disabled>
            <ArchiveIcon aria-hidden />
            Archive (disabled)
          </DropdownMenuItem>
          <DropdownMenuCheckboxItem checked>Show notes</DropdownMenuCheckboxItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="danger">
            <TrashIcon aria-hidden />
            Void label
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Tooltip>
        <TooltipTrigger asChild>
          <Button size="icon" aria-label="Print packing slip">
            <PrinterIcon aria-hidden />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Print packing slip</TooltipContent>
      </Tooltip>

      <Popover>
        <PopoverTrigger asChild>
          <Button>Package details</Button>
        </PopoverTrigger>
        <PopoverContent className="grid gap-2">
          <p className="font-medium">Box 12 × 10 × 4 in</p>
          <p className="text-muted-foreground">
            <Weight ounces={36} /> packed, <Weight ounces={2.5} /> of filler.
          </p>
        </PopoverContent>
      </Popover>
    </div>
  );
}

function ProgressAndSkeleton() {
  return (
    <div className="grid gap-6 md:grid-cols-2">
      <div className="grid gap-4">
        {[0, 40, 100].map((v) => (
          <Example key={v} label={`Progress ${v}%`}>
            <Progress value={v} aria-label={`Batch progress, ${v} percent`} />
          </Example>
        ))}
      </div>
      <Example label="Skeleton (loading)">
        <div className="grid gap-2">
          <Skeleton className="h-5 w-1/3" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
        </div>
      </Example>
    </div>
  );
}

function ValuesAndPhotos() {
  return (
    <div className="grid gap-6 md:grid-cols-2">
      <Example label="Money (integer cents, right aligned, tabular digits)">
        <div className="grid w-40 justify-items-end gap-1">
          <Money cents={123456} />
          <Money cents={899} />
          <Money cents={-500} />
        </div>
      </Example>
      <Example label="Weight (decimal ounces)">
        <ul className="grid gap-1">
          {[20, 12, 16, 4.25].map((oz) => (
            <li key={oz}>
              <span className="text-muted-foreground">{oz} oz → </span>
              <Weight ounces={oz} />
            </li>
          ))}
        </ul>
      </Example>
      <Example label="Product photo: 40 and 64 px, with a photo, without, and failed">
        <div className="flex items-center gap-3">
          <ProductPhoto src="/design-system/sample-product.webp" alt="Sample box" />
          <ProductPhoto
            src="/design-system/sample-product.webp"
            alt="Sample box, large"
            size={64}
          />
          <ProductPhoto src={null} alt="No photo" />
          <ProductPhoto src={null} alt="No photo, large" size={64} />
          <ProductPhoto
            src="/design-system/missing-photo.webp"
            alt="Photo failed to load"
            size={64}
          />
        </div>
      </Example>
    </div>
  );
}

function ScanDemo() {
  const [on, setOn] = useState(false);
  const [result, setResult] = useState<string>("");
  return (
    <div className="grid gap-4" data-density="touch">
      <p className="text-muted-foreground">
        A scan screen sets touch density, so every control is 44 px and the scan field 48 px. The
        field takes focus when it appears, so it is shown on demand here.
      </p>
      {on ? (
        <div className="grid max-w-105 gap-3">
          <ScanInput
            label="Scan an item or order barcode"
            result={result}
            onScan={(v) => setResult(`Scanned ${v}`)}
          />
          <div className="flex gap-3">
            <Button variant="primary">Confirm pack</Button>
            <Button onClick={() => setOn(false)}>Hide scan field</Button>
          </div>
        </div>
      ) : (
        <div>
          <Button onClick={() => setOn(true)}>
            <PackageIcon aria-hidden />
            Show scan field
          </Button>
        </div>
      )}
    </div>
  );
}

function StatesDemo() {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <div className="rounded-control border border-sheet-line">
        <EmptyState
          title="No orders are ready to ship"
          description="Orders arrive here once stock is reserved and the address checks pass."
          action={<Button>Import orders</Button>}
        />
      </div>
      <div className="rounded-control border border-sheet-line">
        <ErrorState
          error={
            new ApiFailure(503, "UNAVAILABLE", "The server did not answer. Try again in a moment.")
          }
          onRetry={() => undefined}
        />
      </div>
    </div>
  );
}

function DialogsDemo() {
  const [voided, setVoided] = useState(0);
  const [keys, setKeys] = useState<string[]>([]);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <ConfirmDialog
        trigger={<Button>Release hold</Button>}
        title="Release the $50.00 hold?"
        description="The $50.00 held for a label that was never bought goes back to the available balance."
        actionLabel="Release $50.00"
        onConfirm={() => new Promise((r) => setTimeout(r, 600))}
      />
      <ConfirmDialog
        trigger={<Button variant="danger">Void label</Button>}
        variant="danger"
        title="Void this label?"
        description="The label for order 1001 is cancelled, the stock goes back on the shelf and $8.99 returns to the wallet."
        actionLabel="Void label"
        onConfirm={() =>
          new Promise((r) =>
            setTimeout(() => {
              setVoided((n) => n + 1);
              r();
            }, 600),
          )
        }
      />
      <ConfirmDialog
        trigger={<Button>Void, with an error</Button>}
        variant="danger"
        title="Void this label?"
        description="Shows how an error stays inside the dialog."
        actionLabel="Void label"
        onConfirm={(idempotencyKey) => {
          // The real thing: api("/api/v1/...", { idempotencyKey, ... }).
          setKeys((sent) => [...sent, idempotencyKey]);
          return new Promise((_, reject) =>
            setTimeout(
              () =>
                reject(
                  new ApiFailure(
                    409,
                    "ON_SCAN_FORM",
                    "This label is on a SCAN form and cannot be voided.",
                  ),
                ),
              600,
            ),
          );
        }}
      />
      {voided > 0 ? (
        <p className="text-sm text-muted-foreground">Voided {voided} times (made up).</p>
      ) : null}
      {keys.length > 0 ? (
        <p className="text-sm text-muted-foreground">
          Sent {keys.length} times with {new Set(keys).size} idempotency keys (made up).
        </p>
      ) : null}
    </div>
  );
}

function TabsDemo() {
  return (
    <div className="grid gap-6">
      <Example label="Page tabs (links with their own URL)">
        <TabLinks
          label="User management sections"
          items={[
            { href: "/design-system", label: "Users", active: true },
            { href: "/design-system?tab=invites", label: "Invites", active: false },
          ]}
        />
      </Example>
      <Example label="In-page tabs">
        <Tabs defaultValue="items">
          <TabsList aria-label="Order sections">
            <TabsTrigger value="items">Items</TabsTrigger>
            <TabsTrigger value="packages">Packages</TabsTrigger>
            <TabsTrigger value="notes">Notes</TabsTrigger>
            <TabsTrigger value="history" disabled>
              History
            </TabsTrigger>
          </TabsList>
          <TabsContent value="items">Two items, both picked.</TabsContent>
          <TabsContent value="packages">One package, not yet labelled.</TabsContent>
          <TabsContent value="notes">No notes.</TabsContent>
        </Tabs>
      </Example>
      <Example label="Page header (one main action slot)">
        <div className="rounded-control border border-sheet-line">
          <PageHeader
            title="Receiving"
            description="Inbound shipments for the selected client."
            action={<Button variant="primary">New receipt</Button>}
          />
        </div>
      </Example>
    </div>
  );
}

/** The component sections of the showcase (spec 0008, AC-20), made up data only. */
export function ComponentSections() {
  return (
    <>
      <ShowcaseSection title="Choices">
        <ChoiceControls />
      </ShowcaseSection>
      <ShowcaseSection title="Tabs and page header">
        <TabsDemo />
      </ShowcaseSection>
      <ShowcaseSection title="Tags and status pills">
        <TagsAndPills />
      </ShowcaseSection>
      <ShowcaseSection title="Menus, tooltips and popovers">
        <Overlays />
      </ShowcaseSection>
      <ShowcaseSection title="Progress and skeleton">
        <ProgressAndSkeleton />
      </ShowcaseSection>
      <ShowcaseSection title="Money, weight and photos">
        <ValuesAndPhotos />
      </ShowcaseSection>
      <ShowcaseSection title="Empty and error">
        <StatesDemo />
      </ShowcaseSection>
      <ShowcaseSection title="Confirm dialogs">
        <DialogsDemo />
      </ShowcaseSection>
      <ShowcaseSection title="Scan input">
        <ScanDemo />
      </ShowcaseSection>
    </>
  );
}
