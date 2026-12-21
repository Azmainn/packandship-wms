"use client";

import {
  ArrowUUpLeftIcon,
  ChartBarIcon,
  GearSixIcon,
  HouseIcon,
  PackageIcon,
  ReceiptIcon,
  StackIcon,
  StorefrontIcon,
  TruckIcon,
  UsersIcon,
  WalletIcon,
  WarehouseIcon,
} from "@phosphor-icons/react";
import { useTheme } from "next-themes";
import { useEffect, useId, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Sheet, SheetTitle } from "@/components/app/sheet";
import { ThemeChoice } from "@/components/app/theme-choice";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { CONTRAST_PAIRS, contrastRatio, resolvePairColour } from "@/lib/contrast";
import { ComponentSections, ShowcaseSection } from "./showcase-components";
import { ShowcaseOrders } from "./showcase-orders";
import { ShellMenuButton } from "@/components/shell/shell-context";

/** Colour roles with the class that paints each swatch (classes must be literal). */
const COLOURS: { token: string; role: string; swatch: string }[] = [
  { token: "--background", role: "Ground", swatch: "bg-background" },
  { token: "--foreground", role: "Text", swatch: "bg-foreground" },
  { token: "--card", role: "Sheet and overlays", swatch: "bg-card" },
  { token: "--primary", role: "Main action fill (the one accent)", swatch: "bg-primary" },
  { token: "--secondary", role: "Quiet fill, pill tags, hover on a sheet", swatch: "bg-secondary" },
  { token: "--sidebar-accent", role: "Hover fill on the ground", swatch: "bg-sidebar-accent" },
  { token: "--muted-foreground", role: "Label text (small)", swatch: "bg-muted-foreground" },
  { token: "--subtle", role: "Icons, placeholders, large text", swatch: "bg-subtle" },
  { token: "--selected", role: "Selected fill", swatch: "bg-selected" },
  {
    token: "--selected-foreground",
    role: "Blue icon on the selected fill",
    swatch: "bg-selected-foreground",
  },
  { token: "--border", role: "Line (rows and dividers)", swatch: "bg-border" },
  { token: "--input", role: "Control border", swatch: "bg-input" },
  { token: "--ring", role: "Focus ring", swatch: "bg-ring" },
  { token: "--destructive", role: "Danger fill", swatch: "bg-destructive" },
  { token: "--destructive-text", role: "Danger text", swatch: "bg-destructive-text" },
  { token: "--tone-grey", role: "Status dot, grey", swatch: "bg-tone-grey" },
  { token: "--tone-blue", role: "Status dot, blue", swatch: "bg-tone-blue" },
  { token: "--tone-green", role: "Status dot, green", swatch: "bg-tone-green" },
  { token: "--tone-amber", role: "Status dot, amber", swatch: "bg-tone-amber" },
  { token: "--tone-red", role: "Status dot, red", swatch: "bg-tone-red" },
];

const TYPE: { cls: string; name: string; use: string }[] = [
  { cls: "text-2xl", name: "28/36", use: "Large numbers" },
  { cls: "text-xl", name: "20/28", use: "Page title" },
  { cls: "text-base", name: "16/24", use: "Scan screens, section titles" },
  { cls: "text-sm", name: "14/20", use: "Body (default)" },
  { cls: "text-grid", name: "13/20", use: "Grid text" },
  { cls: "text-xs", name: "12/16", use: "Labels, grid meta" },
];

const SPACING: { cls: string; px: number }[] = [
  { cls: "w-0.5", px: 2 },
  { cls: "w-1", px: 4 },
  { cls: "w-2", px: 8 },
  { cls: "w-3", px: 12 },
  { cls: "w-4", px: 16 },
  { cls: "w-6", px: 24 },
  { cls: "w-8", px: 32 },
  { cls: "w-12", px: 48 },
  { cls: "w-16", px: 64 },
];

const ICONS = [
  { Icon: HouseIcon, name: "House" },
  { Icon: ReceiptIcon, name: "Receipt" },
  { Icon: TruckIcon, name: "Truck" },
  { Icon: StackIcon, name: "Stack" },
  { Icon: WarehouseIcon, name: "Warehouse" },
  { Icon: PackageIcon, name: "Package" },
  { Icon: ArrowUUpLeftIcon, name: "ArrowUUpLeft" },
  { Icon: StorefrontIcon, name: "Storefront" },
  { Icon: UsersIcon, name: "Users" },
  { Icon: WalletIcon, name: "Wallet" },
  { Icon: ChartBarIcon, name: "ChartBar" },
  { Icon: GearSixIcon, name: "GearSix" },
];

/** Reads the live token values of the current theme, after each theme change. */
function useTokenValues(): Map<string, string> {
  const { resolvedTheme } = useTheme();
  const [values, setValues] = useState(new Map<string, string>());
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const style = getComputedStyle(document.documentElement);
      const names = new Set([
        ...COLOURS.map((c) => c.token),
        ...CONTRAST_PAIRS.flatMap((p) => [p.fg, p.bg]),
      ]);
      setValues(new Map([...names].map((n) => [n, style.getPropertyValue(n).trim()])));
    });
    return () => cancelAnimationFrame(frame);
  }, [resolvedTheme]);
  return values;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <Sheet aria-labelledby={id}>
      <h2 id={id} className="mb-4 text-base font-semibold">
        {title}
      </h2>
      {children}
    </Sheet>
  );
}

/** The ratio of two tokens, or null before the values are read. */
function measure(fg: string, bg: string, lookup: (t: string) => string): number | null {
  try {
    return contrastRatio(resolvePairColour(fg, lookup), resolvePairColour(bg, lookup));
  } catch {
    return null;
  }
}

function ContrastTable({ values }: { values: Map<string, string> }) {
  const lookup = (t: string) => values.get(t) ?? "";
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-grid">
        <thead>
          <tr className="border-b text-xs text-muted-foreground">
            <th className="py-2 pr-4 font-normal">Text or mark</th>
            <th className="py-2 pr-4 font-normal">On</th>
            <th className="py-2 pr-4 text-right font-normal">Needs</th>
            <th className="py-2 text-right font-normal">Measured</th>
          </tr>
        </thead>
        <tbody>
          {CONTRAST_PAIRS.map((p) => {
            const ratio = measure(p.fg, p.bg, lookup);
            return (
              <tr key={`${p.fg}-${p.bg}`} className="border-b">
                <td className="py-2 pr-4 font-mono text-xs">{p.fg}</td>
                <td className="py-2 pr-4 font-mono text-xs">{p.bg}</td>
                <td className="py-2 pr-4 text-right tabular-nums">{p.min}</td>
                <td className="py-2 text-right font-medium tabular-nums">
                  <span data-testid="contrast-ratio">
                    {ratio === null ? "…" : ratio.toFixed(2)}
                  </span>
                  {ratio !== null && ratio < p.min ? " (fails)" : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function Showcase() {
  const values = useTokenValues();
  const [loading, setLoading] = useState(false);

  return (
    <div className="mx-auto grid w-full max-w-300 gap-6">
      <div className="md:hidden">
        <ShellMenuButton />
      </div>
      <Sheet>
        <SheetTitle eyebrow="Pack&Ship">Design system</SheetTitle>
        <p className="mb-6 max-w-160 text-muted-foreground">
          Every token and component, in every state, in both themes. Made up data only. The values
          live in <code className="font-mono text-grid">apps/web/app/globals.css</code>; the rules
          are in <code className="font-mono text-grid">design.md</code>.
        </p>
        <ThemeChoice />
      </Sheet>

      <Section title="Colour roles">
        <ul className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {COLOURS.map((c) => (
            <li key={c.token} className="flex items-center gap-3">
              <span className={`size-10 shrink-0 rounded-control border ${c.swatch}`} aria-hidden />
              <span className="grid min-w-0">
                <span className="font-medium">{c.role}</span>
                <span className="truncate font-mono text-xs text-muted-foreground">
                  {c.token} {values.get(c.token) ?? ""}
                </span>
              </span>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Measured contrast">
        <p className="mb-4 text-muted-foreground">
          Text needs 4.5 to 1; icons, control edges, the focus ring and status dots need 3 to 1.
          Measured live in the current theme.
        </p>
        <ContrastTable values={values} />
      </Section>

      <Section title="Type">
        <ul className="grid gap-4">
          {TYPE.map((t) => (
            <li key={t.cls} className="grid gap-1 border-b pb-4 last:border-b-0">
              <span className="text-xs text-muted-foreground">
                {t.name} · {t.use}
              </span>
              <span className={`${t.cls} font-medium`}>Ready to ship 1,284 orders</span>
            </li>
          ))}
          <li className="grid gap-1">
            <span className="text-xs text-muted-foreground">
              Weights 400, 500, 600 · tabular digits
            </span>
            <span className="flex flex-wrap gap-6">
              <span className="font-normal">Regular 400</span>
              <span className="font-medium">Medium 500</span>
              <span className="font-semibold">Semibold 600</span>
              <span className="font-medium tabular-nums">$1,234.56</span>
              <span className="font-medium tabular-nums">$9,111.10</span>
            </span>
          </li>
        </ul>
      </Section>

      <Section title="Spacing">
        <p className="mb-4 text-muted-foreground">
          One base of 4 px. Every gap and padding is a whole step; the only fraction is the 2 px
          half step.
        </p>
        <ul className="grid gap-2">
          {SPACING.map((s) => (
            <li key={s.cls} className="flex items-center gap-4">
              <span className="w-16 font-mono text-xs text-muted-foreground tabular-nums">
                {s.px} px
              </span>
              <span className={`h-3 rounded-sheet bg-subtle ${s.cls}`} aria-hidden />
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Shape and shadow">
        <div className="flex flex-wrap items-end gap-8">
          <figure className="grid gap-2">
            <span className="block size-24 rounded-sheet border border-sheet-line bg-card shadow-raised" />
            <figcaption className="text-xs text-muted-foreground">
              Sheet · 4 px, soft shadow
            </figcaption>
          </figure>
          <figure className="grid gap-2">
            <span className="block h-(--control-h) w-40 rounded-control border border-input bg-card" />
            <figcaption className="text-xs text-muted-foreground">Control · 8 px</figcaption>
          </figure>
          <figure className="grid gap-2">
            <span className="block h-(--control-h) w-32 rounded-full bg-secondary" />
            <figcaption className="text-xs text-muted-foreground">
              Button, tab, tag · pill
            </figcaption>
          </figure>
        </div>
      </Section>

      <Section title="Icons">
        <p className="mb-4 text-muted-foreground">
          Phosphor, Light weight. Regular only on the active sidebar item.
        </p>
        <ul className="flex flex-wrap gap-6">
          {ICONS.map(({ Icon, name }) => (
            <li key={name} className="grid justify-items-center gap-1">
              <Icon className="size-5 text-foreground" aria-hidden />
              <span className="text-xs text-muted-foreground">{name}</span>
            </li>
          ))}
          <li className="grid justify-items-center gap-1">
            <span className="grid size-8 place-items-center rounded-control bg-selected">
              <HouseIcon weight="regular" className="size-5 text-selected-foreground" aria-hidden />
            </span>
            <span className="text-xs text-muted-foreground">Active</span>
          </li>
        </ul>
      </Section>

      <Section title="Buttons">
        <div className="grid gap-6">
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="primary">Buy label</Button>
            <Button>Print</Button>
            <Button variant="ghost">Cancel</Button>
            <Button variant="danger">Void label</Button>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="primary" disabled>
              Disabled
            </Button>
            <Button disabled>Disabled</Button>
            <Button
              variant="primary"
              loading={loading}
              onClick={() => {
                setLoading(true);
                setTimeout(() => setLoading(false), 1500);
              }}
            >
              Click to load
            </Button>
            <Button loading>Loading keeps width</Button>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button size="sm">Small</Button>
            <Button size="sm" variant="primary">
              Small primary
            </Button>
            <Button size="icon" aria-label="Settings">
              <GearSixIcon />
            </Button>
            <Button>
              <TruckIcon data-icon="inline-start" />
              With icon
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-3" data-density="touch">
            <span className="text-xs text-muted-foreground">Touch density (44 px)</span>
            <Button variant="primary">Confirm scan</Button>
            <Button>Skip</Button>
          </div>
        </div>
      </Section>

      <Section title="Fields">
        <div className="grid max-w-105 gap-4">
          <Field label="Email">
            {(c) => <Input {...c} type="email" defaultValue="ops@example.com" />}
          </Field>
          <Field label="Order number" hint="The store's own number, for example 1001.">
            {(c) => <Input {...c} placeholder="Search by order number" />}
          </Field>
          <Field label="Package weight in ounces" error="Enter a weight above zero.">
            {(c) => <Input {...c} inputMode="decimal" defaultValue="0" />}
          </Field>
          <Field label="Warehouse">
            {(c) => <Input {...c} disabled defaultValue="Main warehouse" />}
          </Field>
          <Field label="Long value">
            {(c) => (
              <Input
                {...c}
                defaultValue="A very long ship to company name that keeps going well past the width of the field"
              />
            )}
          </Field>
        </div>
      </Section>

      <ComponentSections />

      <Section title="Toasts">
        <p className="mb-4 text-muted-foreground">
          Bottom right, one at a time. Never used to confirm money or a destructive change.
        </p>
        <div className="flex flex-wrap gap-3">
          <Button onClick={() => toast.success("Label printed")}>Success toast</Button>
          <Button onClick={() => toast.info("Batch 12 is still running")}>Info toast</Button>
          <Button onClick={() => toast.error("The carrier did not answer. Try again.")}>
            Error toast
          </Button>
        </div>
      </Section>

      <ShowcaseSection title="A made up Orders screen">
        <p className="mb-4 text-sm text-muted-foreground">
          Every state in one sitting: order 1013 fails to load the first time (Retry loads it),
          order 1009 is not available, and order 1020 opens the wide drawer. The table modes below
          show loading, empty and error.
        </p>
        <ShowcaseOrders />
      </ShowcaseSection>
    </div>
  );
}
