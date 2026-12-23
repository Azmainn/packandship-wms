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
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { AppPage } from "@/components/app/app-page";
import { ThemeChoice } from "@/components/app/theme-choice";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { CONTRAST_PAIRS, contrastRatio, resolvePairColour } from "@/lib/contrast";
import { ComponentSections, ShowcaseSection, ToolbarFields } from "./showcase-components";
import { ShowcaseOrders } from "./showcase-orders";

/** Colour roles with the class that paints each swatch (classes must be literal). */
const COLOURS: { token: string; role: string; swatch: string }[] = [
  { token: "--background", role: "Ground", swatch: "bg-background" },
  { token: "--foreground", role: "Text", swatch: "bg-foreground" },
  { token: "--card", role: "Frame, cards and fields", swatch: "bg-card" },
  { token: "--card-foreground", role: "Text on a card", swatch: "bg-card-foreground" },
  { token: "--popover", role: "Floating layers", swatch: "bg-popover" },
  { token: "--popover-foreground", role: "Text on a layer", swatch: "bg-popover-foreground" },
  { token: "--sheet-line", role: "Frame, card, tab and tag edges", swatch: "bg-sheet-line" },
  { token: "--primary", role: "The one accent, flat", swatch: "bg-primary" },
  { token: "--primary-foreground", role: "Text on it", swatch: "bg-primary-foreground" },
  { token: "--primary-top", role: "Main button, top", swatch: "bg-(--primary-top)" },
  { token: "--primary-bottom", role: "Main button, bottom", swatch: "bg-(--primary-bottom)" },
  { token: "--primary-hover-top", role: "Hover, top", swatch: "bg-(--primary-hover-top)" },
  { token: "--primary-hover-bottom", role: "Hover, bottom", swatch: "bg-(--primary-hover-bottom)" },
  { token: "--primary-pressed-top", role: "Pressed, top", swatch: "bg-(--primary-pressed-top)" },
  {
    token: "--primary-pressed-bottom",
    role: "Pressed, bottom",
    swatch: "bg-(--primary-pressed-bottom)",
  },
  { token: "--secondary", role: "Quiet fill, toolbar fields, tracks", swatch: "bg-secondary" },
  { token: "--secondary-foreground", role: "Text on it", swatch: "bg-secondary-foreground" },
  { token: "--muted", role: "Quiet fill (same value)", swatch: "bg-muted" },
  { token: "--accent", role: "Hover inside the frame", swatch: "bg-accent" },
  { token: "--accent-foreground", role: "Text on it", swatch: "bg-accent-foreground" },
  { token: "--nav-active", role: "Active nav row and tab", swatch: "bg-nav-active" },
  { token: "--nav-foreground", role: "Inactive nav row text", swatch: "bg-nav-foreground" },
  { token: "--sidebar", role: "Sidebar (the ground)", swatch: "bg-sidebar" },
  { token: "--sidebar-foreground", role: "Sidebar text", swatch: "bg-sidebar-foreground" },
  { token: "--sidebar-accent", role: "Hover on the ground", swatch: "bg-sidebar-accent" },
  { token: "--muted-foreground", role: "Label text (small)", swatch: "bg-muted-foreground" },
  { token: "--subtle", role: "Icons, placeholders, large text", swatch: "bg-subtle" },
  { token: "--selected", role: "Selected row or option", swatch: "bg-selected" },
  {
    token: "--selected-foreground",
    role: "Blue mark on a selection",
    swatch: "bg-selected-foreground",
  },
  { token: "--border", role: "Line (rows and dividers)", swatch: "bg-border" },
  { token: "--input", role: "Field edge", swatch: "bg-input" },
  { token: "--ring", role: "Focus ring", swatch: "bg-ring" },
  { token: "--destructive", role: "Danger fill", swatch: "bg-destructive" },
  { token: "--destructive-text", role: "Danger text", swatch: "bg-destructive-text" },
  { token: "--tone-grey", role: "Status dot, grey", swatch: "bg-tone-grey" },
  { token: "--tone-blue", role: "Status dot, blue", swatch: "bg-tone-blue" },
  { token: "--tone-green", role: "Status dot, green", swatch: "bg-tone-green" },
  { token: "--tone-amber", role: "Status dot, amber", swatch: "bg-tone-amber" },
  { token: "--tone-red", role: "Status dot, red", swatch: "bg-tone-red" },
  { token: "--overlay", role: "Dim layer behind a drawer", swatch: "bg-overlay" },
];

/** The shadow tokens, on a shape of the kind that uses each one. */
const SHADOWS: { token: string; use: string; shape: string }[] = [
  { token: "--shadow-sheet", use: "Floating layers only", shape: "rounded-control shadow-raised" },
  { token: "--control-shadow", use: "Secondary button edge", shape: "rounded-full shadow-control" },
  {
    token: "--primary-shadow",
    use: "Main button at rest",
    shape: "rounded-full bg-primary shadow-(--primary-shadow)",
  },
  {
    token: "--primary-shadow-pressed",
    use: "Main button pressed",
    shape: "rounded-full bg-primary shadow-(--primary-shadow-pressed)",
  },
];

const RADII: { cls: string; use: string }[] = [
  { cls: "rounded-frame", use: "12 px · frame, drawer, dialog, cards outside the shell" },
  { cls: "rounded-control", use: "8 px · fields, sections, menus, toasts" },
  { cls: "rounded-row", use: "6 px · nav, switcher and option rows" },
  { cls: "rounded-box", use: "4 px · the checkbox box" },
  { cls: "rounded-full", use: "Pill · buttons, tabs, tags, tracks" },
];

const SIZES: { token: string; use: string }[] = [
  { token: "--control-h", use: "Buttons, fields, nav rows (44 px under touch)" },
  { token: "--control-sm-h", use: "Small buttons, tabs (44 px under touch)" },
  { token: "--option-h", use: "Menu and list options (44 px under touch)" },
  { token: "--row-h", use: "Table rows, at every density" },
  { token: "--scan-h", use: "Scan field" },
  { token: "--sidebar-width", use: "Sidebar" },
  { token: "--sidebar-rail-width", use: "Sidebar as a rail" },
  { token: "--drawer-width", use: "Detail drawer" },
  { token: "--drawer-wide-width", use: "Wide detail drawer" },
  { token: "--bulk-bar-h", use: "Bulk bar" },
];

const TYPE: { cls: string; name: string; use: string }[] = [
  { cls: "text-2xl", name: "28/36", use: "Large numbers" },
  { cls: "text-xl", name: "20/28", use: "Title of a card outside the shell" },
  { cls: "text-base", name: "16/24", use: "Scan screens, drawer and dialog titles" },
  { cls: "text-md", name: "14/20", use: "Page title, section titles" },
  { cls: "text-sm", name: "13/20", use: "Body (default), controls, table cells" },
  { cls: "text-xs", name: "12/16", use: "Labels, table header, tabs, tags" },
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
        ...[...COLOURS, ...SHADOWS, ...SIZES].map((t) => t.token),
        ...CONTRAST_PAIRS.flatMap((p) => [p.fg, p.bg]),
      ]);
      setValues(new Map([...names].map((n) => [n, style.getPropertyValue(n).trim()])));
    });
    return () => cancelAnimationFrame(frame);
  }, [resolvedTheme]);
  return values;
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
      <table className="w-full text-left text-sm">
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
    <AppPage title="Design system">
      <div className="grid grid-cols-1 gap-8">
        <ShowcaseSection title="Tokens and components">
          <p className="mb-6 max-w-160 text-muted-foreground">
            Every token and component, in every state, in both themes. Made up data only. The values
            live in <code className="font-mono">apps/web/app/globals.css</code>; the rules are in{" "}
            <code className="font-mono">design.md</code>.
          </p>
          <ThemeChoice />
        </ShowcaseSection>

        <ShowcaseSection title="Colour roles">
          <ul className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {COLOURS.map((c) => (
              <li key={c.token} className="flex items-center gap-3">
                <span
                  className={`size-10 shrink-0 rounded-control border ${c.swatch}`}
                  aria-hidden
                />
                <span className="grid min-w-0">
                  <span className="font-medium">{c.role}</span>
                  <span className="truncate font-mono text-xs text-muted-foreground">
                    {c.token} {values.get(c.token) ?? ""}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </ShowcaseSection>

        <ShowcaseSection title="Measured contrast">
          <p className="mb-4 text-muted-foreground">
            Text needs 4.5 to 1; icons, control edges, the focus ring and status dots need 3 to 1.
            Measured live in the current theme.
          </p>
          <ContrastTable values={values} />
        </ShowcaseSection>

        <ShowcaseSection title="Type">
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
        </ShowcaseSection>

        <ShowcaseSection title="Spacing">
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
                <span className={`h-3 rounded-box bg-subtle ${s.cls}`} aria-hidden />
              </li>
            ))}
          </ul>
        </ShowcaseSection>

        <ShowcaseSection title="Shape and shadow">
          <ul className="grid gap-4 md:grid-cols-2">
            {RADII.map((r) => (
              <li key={r.cls} className="flex items-center gap-4">
                <span
                  className={`block h-8 w-16 shrink-0 border border-sheet-line bg-card ${r.cls}`}
                  aria-hidden
                />
                <span className="text-xs text-muted-foreground">{r.use}</span>
              </li>
            ))}
            {SHADOWS.map((s) => (
              <li key={s.token} className="flex items-center gap-4">
                <span className={`block h-8 w-16 shrink-0 bg-card ${s.shape}`} aria-hidden />
                <span className="grid min-w-0">
                  <span className="font-medium">{s.use}</span>
                  <span className="font-mono text-xs break-words text-muted-foreground">
                    {s.token} {values.get(s.token) ?? ""}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </ShowcaseSection>

        <ShowcaseSection title="Sizes">
          <ul className="grid gap-2">
            {SIZES.map((s) => (
              <li key={s.token} className="flex flex-wrap gap-x-4">
                <span className="w-16 font-medium tabular-nums">{values.get(s.token) ?? ""}</span>
                <span>{s.use}</span>
                <span className="font-mono text-xs text-muted-foreground">{s.token}</span>
              </li>
            ))}
          </ul>
        </ShowcaseSection>

        <ShowcaseSection title="Icons">
          <p className="mb-4 text-muted-foreground">
            Phosphor, Light weight. Regular only on the active sidebar item.
          </p>
          <ul className="flex flex-wrap gap-6">
            {ICONS.map(({ Icon, name }) => (
              <li key={name} className="grid justify-items-center gap-1">
                <Icon className="size-4 text-subtle" aria-hidden />
                <span className="text-xs text-muted-foreground">{name}</span>
              </li>
            ))}
            <li className="grid justify-items-center gap-1">
              <span className="grid size-8 place-items-center rounded-row bg-nav-active">
                <HouseIcon weight="regular" className="size-4 text-foreground" aria-hidden />
              </span>
              <span className="text-xs text-muted-foreground">Active</span>
            </li>
          </ul>
        </ShowcaseSection>

        <ShowcaseSection title="Buttons">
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
                <TruckIcon />
                With icon
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-3" data-density="touch">
              <span className="text-xs text-muted-foreground">Touch density (44 px)</span>
              <Button variant="primary">Confirm scan</Button>
              <Button>Skip</Button>
            </div>
          </div>
        </ShowcaseSection>

        <ShowcaseSection title="Fields">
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
        </ShowcaseSection>

        <ShowcaseSection title="Fields in a toolbar">
          <p className="mb-4 text-muted-foreground">
            A FilterBar gives its fields the quiet fill; they turn to the card fill in use, and keep
            the field edge.
          </p>
          <ToolbarFields />
        </ShowcaseSection>

        <ComponentSections />

        <ShowcaseSection title="Toasts">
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
        </ShowcaseSection>

        <ShowcaseSection title="A made up Orders screen">
          <p className="mb-4 text-muted-foreground">
            Every state in one sitting: order 1013 fails to load the first time (Retry loads it),
            order 1009 is not available, and order 1020 opens the wide drawer. The table modes below
            show loading, empty and error.
          </p>
          <ShowcaseOrders />
        </ShowcaseSection>
      </div>
    </AppPage>
  );
}
