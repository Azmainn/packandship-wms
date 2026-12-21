import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { webEnv } from "@/env";
import { showcaseVisible } from "@/lib/showcase";
import { Showcase } from "./showcase";

export const metadata: Metadata = { title: "Design system · Pack&Ship" };

/**
 * Every token and component in every state, with made up data only (spec 0008
 * AC-20). Signed in users only (the app layout) and absent in production. Slice 1
 * shows the foundations and the first components; slice 2 completes it.
 */
export default function DesignSystemPage() {
  if (!showcaseVisible(webEnv.deployEnv)) notFound();
  return <Showcase />;
}
