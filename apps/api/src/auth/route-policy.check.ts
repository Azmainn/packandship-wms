import { Inject, Injectable, type OnApplicationBootstrap } from "@nestjs/common";
import { DiscoveryService, MetadataScanner, Reflector } from "@nestjs/core";
import { PATH_METADATA } from "@nestjs/common/constants";
import { isAction } from "@pns/domain";
import { CAN, IS_PUBLIC } from "./decorators";

export interface RouteProblem {
  route: string;
  problem:
    | "no @Can or @Public"
    | "both @Can and @Public"
    | "unknown action"
    | "controller can't be inspected";
}

/**
 * Deny by default at boot (spec 0005 AC-2): every Nest route (everything under /api,
 * health included) declares exactly one `@Can(action)` or `@Public()`. Better Auth's
 * handler is mounted outside Nest and isn't scanned.
 */
@Injectable()
export class RoutePolicyCheck implements OnApplicationBootstrap {
  constructor(
    @Inject(DiscoveryService) private readonly discovery: DiscoveryService,
    @Inject(MetadataScanner) private readonly scanner: MetadataScanner,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  /** How many route handlers the scan looked at (a test compares it with Express). */
  scannedCount(): number {
    let n = 0;
    this.#walk(() => n++);
    return n;
  }

  problems(): RouteProblem[] {
    const out: RouteProblem[] = [];
    this.#walk((route, isPublic, action) => {
      if (isPublic && action !== undefined) out.push({ route, problem: "both @Can and @Public" });
      else if (!isPublic && action === undefined)
        out.push({ route, problem: "no @Can or @Public" });
      else if (!isPublic && !isAction(action)) out.push({ route, problem: "unknown action" });
    }, out);
    return out;
  }

  #walk(
    visit: (route: string, isPublic: boolean, action: unknown) => void,
    out: RouteProblem[] = [],
  ): void {
    for (const wrapper of this.discovery.getControllers()) {
      // The class, not the instance: request scoped controllers have no instance at boot.
      const type = wrapper.metatype as (new (...args: never[]) => unknown) | undefined;
      if (typeof type !== "function") {
        out.push({ route: String(wrapper.name), problem: "controller can't be inspected" });
        continue;
      }
      const proto = type.prototype as Record<string, unknown>;
      for (const name of this.scanner.getAllMethodNames(proto)) {
        const handler = proto[name] as (...args: unknown[]) => unknown;
        if (Reflect.getMetadata(PATH_METADATA, handler) === undefined) continue; // not a route
        const targets = [handler, type];
        const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets) === true;
        const action = this.reflector.getAllAndOverride<unknown>(CAN, targets);
        visit(`${type.name}.${name}`, isPublic, action);
      }
    }
  }

  onApplicationBootstrap(): void {
    const problems = this.problems();
    if (problems.length > 0) {
      throw new Error(
        "Routes without a policy (spec 0005): " +
          problems.map((p) => `${p.route}: ${p.problem}`).join("; "),
      );
    }
  }
}
