import Link from "next/link";
import { AppPage } from "@/components/app/app-page";
import { ThemeChoice } from "@/components/app/theme-choice";
import { requireNav } from "@/lib/server-api";

/** Settings (spec 0008 AC-17): Appearance, and the way to account security. */
export default async function SettingsPage() {
  await requireNav("settings");
  return (
    <AppPage title="Settings">
      <div className="grid gap-6">
        <ThemeChoice />
        <section className="grid gap-2" aria-labelledby="account-h">
          <h2 id="account-h" className="text-xs text-muted-foreground">
            Account
          </h2>
          <p className="text-sm">
            <Link href="/account/security">Account security</Link>: password and two factor.
          </p>
        </section>
      </div>
    </AppPage>
  );
}
