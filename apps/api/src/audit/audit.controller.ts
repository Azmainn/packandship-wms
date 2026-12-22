import { Controller, Get, Inject, Query } from "@nestjs/common";
import { Can } from "../auth/decorators";
import { CurrentAuth, type RequestAuth } from "../auth/request-auth";
import { parseInput } from "../common/errors";
import { AuditService, auditQuerySchema } from "./audit.service";

/** `GET /api/v1/audit` (spec 0006 AC-6), admins only. */
@Controller("v1/audit")
export class AuditController {
  constructor(@Inject(AuditService) private readonly audit: AuditService) {}

  @Get()
  @Can("audit.read")
  list(@CurrentAuth() auth: RequestAuth, @Query() query: unknown) {
    return this.audit.list(auth, parseInput(auditQuerySchema, query));
  }
}
