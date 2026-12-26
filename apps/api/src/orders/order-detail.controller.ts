import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from "@nestjs/common";
import { noteCreateInputSchema } from "@pns/shared";
import type { Response } from "express";
import { Can } from "../auth/decorators";
import { CurrentAuth, type RequestAuth } from "../auth/request-auth";
import { pageQuerySchema } from "../common/cursor";
import { parseInput } from "../common/errors";
import { IDEMPOTENCY_KEY_HEADER, idempotencyKey } from "../common/idempotency-key";
import { OrderDetailService } from "./order-detail.service";

/** One order's own reads and its notes (spec 0018). Every role reads; client viewers don't write. */
@Controller("v1/orders/:id")
export class OrderDetailController {
  constructor(@Inject(OrderDetailService) private readonly detail: OrderDetailService) {}

  @Get()
  @Can("orders.read")
  get(@CurrentAuth() auth: RequestAuth, @Param("id", ParseUUIDPipe) id: string) {
    return this.detail.get(auth, id);
  }

  @Get("history")
  @Can("orders.read")
  history(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Query() query: unknown,
  ) {
    return this.detail.history(auth, id, parseInput(pageQuerySchema, query));
  }

  @Get("notes")
  @Can("orders.read")
  notes(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Query() query: unknown,
  ) {
    return this.detail.notes(auth, id, parseInput(pageQuerySchema, query));
  }

  /** `201` for a new note, `200` with the stored one when this key already made it. */
  @Post("notes")
  @Can("orders.notes")
  async addNote(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Headers(IDEMPOTENCY_KEY_HEADER) key: unknown,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { note, created } = await this.detail.addNote(
      auth,
      id,
      idempotencyKey(key),
      parseInput(noteCreateInputSchema, body),
    );
    res.status(created ? 201 : 200);
    return note;
  }
}
