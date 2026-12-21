import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { webEnv } from "@/env";
import { showcaseVisible } from "@/lib/showcase";
import { Showcase } from "./showcase";

export const metadata: Metadata = { title: "Design system · Pack&Ship" };

/**
 * Every token and component in every state, with made up data only (spec 0008
 * AC-20). Signed in users only (the app layout) and absent in production.
 */
export default function DesignSystemPage() {
  if (!showcaseVisible(webEnv.deployEnv)) notFound();
  // The orders sample reads the URL (drawer and tabs), which needs a Suspense edge.
  return (
    <Suspense>
      <Showcase />
    </Suspense>
  );
}
