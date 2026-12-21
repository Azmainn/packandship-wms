import type { DeployEnv } from "@pns/shared";

/** The design system showcase exists everywhere but production (spec 0008 AC-20). */
export function showcaseVisible(deployEnv: DeployEnv): boolean {
  return deployEnv !== "production";
}
