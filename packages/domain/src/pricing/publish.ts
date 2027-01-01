import { z } from "zod";
import {
  markupPlanDraftSchema,
  markupPlanSchema,
  type PercentBase,
  type PricingLayer,
  weightRulesSchema,
} from "./document";
import { type GridProblemCode, gridProblems } from "./grid";

export interface PublishProblem {
  code:
    | GridProblemCode
    | "DOCUMENT_INVALID"
    | "VALUE_OUT_OF_RANGE"
    | "CELL_MISSING"
    | "SERVICE_REPEATED"
    | "SERVICE_UNKNOWN"
    | "PERCENT_BASE_REQUIRED"
    | "PERCENT_BASE_NOT_ALLOWED";
  /** Where, from the top of the document. */
  path: (string | number)[];
}

const at = (path: readonly PropertyKey[]): PublishProblem["path"] =>
  path.map((key) => (typeof key === "number" ? key : String(key)));

/** What the strict schema refused, by place. */
function schemaProblem(issue: z.core.$ZodIssue): PublishProblem {
  const path = at(issue.path);
  // ["grids", grid, "cells", band, column] is the cell itself, so the cell is empty.
  if (issue.code === "invalid_type" && path.length === 5 && path[2] === "cells") {
    return { code: "CELL_MISSING", path };
  }
  // Zod reports 1.5 cents as the wrong type; to the person it is a wrong value.
  const wrongShape =
    (issue.code === "invalid_type" && issue.expected !== "int") ||
    issue.code === "unrecognized_keys" ||
    issue.code === "invalid_union";
  return { code: wrongShape ? "DOCUMENT_INVALID" : "VALUE_OUT_OF_RANGE", path };
}

/**
 * Everything that keeps a plan document from being published, each with its place (spec
 * 0029 AC-15). Empty means it may be, and then `markupPlanSchema` accepts it.
 */
export function checkPlanForPublish(
  document: unknown,
  plan: {
    layer: PricingLayer;
    /** True for the 3PL's platform plan, false for a warehouse override. */
    platformOrgPlan: boolean;
    percentBase: PercentBase | null;
    knownServices: readonly string[];
  },
): PublishProblem[] {
  const problems = markupPlanSchema.safeParse(document).error?.issues.map(schemaProblem) ?? [];

  const draft = markupPlanDraftSchema.safeParse(document);
  const seen = new Set<string>();
  draft.data?.grids.forEach((grid, g) => {
    const path = ["grids", g, "service"];
    if (seen.has(grid.service)) problems.push({ code: "SERVICE_REPEATED", path });
    seen.add(grid.service);
    if (!plan.knownServices.includes(grid.service))
      problems.push({ code: "SERVICE_UNKNOWN", path });
    for (const { code, path: place } of gridProblems(grid)) {
      problems.push({ code, path: ["grids", g, ...place] });
    }
  });

  const needsBase = plan.layer === "platform" && plan.platformOrgPlan;
  if (needsBase && plan.percentBase === null) {
    problems.push({ code: "PERCENT_BASE_REQUIRED", path: ["threePlPercentBase"] });
  }
  if (!needsBase && plan.percentBase !== null) {
    problems.push({ code: "PERCENT_BASE_NOT_ALLOWED", path: ["threePlPercentBase"] });
  }
  return problems;
}

const anyServices = z.object({ services: z.record(z.string(), z.unknown()) });

/** The same for the platform's weight rules. */
export function checkWeightRulesForPublish(
  document: unknown,
  knownServices: readonly string[],
): PublishProblem[] {
  const problems = weightRulesSchema.safeParse(document).error?.issues.map(schemaProblem) ?? [];
  for (const service of Object.keys(anyServices.safeParse(document).data?.services ?? {})) {
    if (!knownServices.includes(service)) {
      problems.push({ code: "SERVICE_UNKNOWN", path: ["services", service] });
    }
  }
  return problems;
}
