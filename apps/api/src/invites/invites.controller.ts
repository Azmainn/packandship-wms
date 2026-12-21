import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import { schema as s, type Database } from "@pns/db";
import { asc } from "drizzle-orm";
import type { Request, Response } from "express";
import { z } from "zod";
import { Public } from "../auth/decorators";
import { takeRateLimit } from "../auth/ip-limit";
import { CurrentAuth, type RequestAuth } from "../auth/request-auth";
import { PUBLIC_LIMIT } from "../auth/tokens";
import { ApiError, parseInput } from "../common/errors";
import { DATABASE } from "../infra.module";
import { InviteService, inviteInputSchema } from "./invite.service";

const tokenSchema = z.object({ token: z.string().min(20).max(200) });
const acceptSchema = tokenSchema.extend({ password: z.string().min(1).max(512) });
const pageSchema = z.object({
  cursor: z.iso.datetime().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/** Invites (spec 0004, AC-1, AC-12). Every route sets `Referrer-Policy: no-referrer`. */
@Controller("v1/invites")
export class InvitesController {
  constructor(
    @Inject(InviteService) private readonly invites: InviteService,
    @Inject(DATABASE) private readonly db: Database,
    @Inject(PUBLIC_LIMIT) private readonly limit: { max: number; windowMs: number },
  ) {}

  @Get()
  list(@CurrentAuth() auth: RequestAuth, @Query() query: unknown) {
    if (auth.role !== "admin" && auth.role !== "client_admin") {
      throw new ApiError(403, "FORBIDDEN", "Not allowed");
    }
    const { cursor, limit } = parseInput(pageSchema, query);
    return this.invites.list(auth, cursor, limit);
  }

  /**
   * `GET /invites/options`: the clients and warehouses the caller may put on an
   * invite, for the invite form. Row level security does the filtering: a client
   * admin sees only their own clients and no warehouses.
   */
  @Get("options")
  options(@CurrentAuth() auth: RequestAuth) {
    if (auth.role !== "admin" && auth.role !== "client_admin") {
      throw new ApiError(403, "FORBIDDEN", "Not allowed");
    }
    return this.db.withScope(auth.scope, async (tx) => {
      const clients = await tx
        .select({ id: s.clients.id, code: s.clients.code, name: s.clients.name })
        .from(s.clients)
        .orderBy(asc(s.clients.code))
        .limit(500);
      const warehouses =
        auth.role === "admin"
          ? await tx
              .select({ id: s.warehouses.id, code: s.warehouses.code, name: s.warehouses.name })
              .from(s.warehouses)
              .orderBy(asc(s.warehouses.code))
              .limit(100)
          : [];
      return { clients, warehouses };
    });
  }

  @Post()
  @HttpCode(201)
  create(@CurrentAuth() auth: RequestAuth, @Body() body: unknown) {
    return this.invites.create(auth, parseInput(inviteInputSchema, body));
  }

  @Post(":id/resend")
  @HttpCode(200)
  resend(@CurrentAuth() auth: RequestAuth, @Param("id", ParseUUIDPipe) id: string) {
    return this.invites.resend(auth, id);
  }

  @Post(":id/revoke")
  @HttpCode(200)
  revoke(@CurrentAuth() auth: RequestAuth, @Param("id", ParseUUIDPipe) id: string) {
    return this.invites.revoke(auth, id);
  }

  async #limit(req: Request): Promise<void> {
    const key = `pns-invites:${req.ip ?? "unknown"}`;
    const ok = await takeRateLimit(this.db.authDb, key, this.limit.max, this.limit.windowMs);
    if (!ok) throw new ApiError(429, "TOO_MANY_REQUESTS", "Too many requests. Try again later.");
  }

  @Public()
  @Post("preview")
  @HttpCode(200)
  async preview(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: unknown,
  ) {
    res.setHeader("referrer-policy", "no-referrer");
    await this.#limit(req);
    return this.invites.preview(parseInput(tokenSchema, body).token);
  }

  @Public()
  @Post("accept")
  @HttpCode(200)
  async accept(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: unknown,
  ) {
    res.setHeader("referrer-policy", "no-referrer");
    await this.#limit(req);
    const { token, password } = parseInput(acceptSchema, body);
    const { cookie, ...result } = await this.invites.accept(token, password);
    if (cookie) res.append("set-cookie", cookie);
    return result;
  }
}
