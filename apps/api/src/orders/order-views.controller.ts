import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from "@nestjs/common";
import { savedViewEditSchema, savedViewInputSchema } from "@pns/shared";
import { Can } from "../auth/decorators";
import { CurrentAuth, type RequestAuth } from "../auth/request-auth";
import { parseInput } from "../common/errors";
import { parseNoBody } from "../common/no-body";
import { OrderViewsService } from "./order-views.service";

/**
 * The caller's own saved views of the Orders queue (spec 0020 AC-17). Whoever reads orders may
 * keep views; whose they are comes from the session alone.
 */
@Controller("v1/orders/views")
export class OrderViewsController {
  constructor(@Inject(OrderViewsService) private readonly views: OrderViewsService) {}

  @Get()
  @Can("orders.read")
  list(@CurrentAuth() auth: RequestAuth) {
    return this.views.list(auth);
  }

  @Post()
  @Can("orders.read")
  create(@CurrentAuth() auth: RequestAuth, @Body() body: unknown) {
    return this.views.create(auth, parseInput(savedViewInputSchema, body));
  }

  @Patch(":id")
  @Can("orders.read")
  change(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.views.change(auth, id, parseInput(savedViewEditSchema, body));
  }

  @Post(":id/delete")
  @Can("orders.read")
  @HttpCode(204)
  remove(
    @CurrentAuth() auth: RequestAuth,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    parseNoBody(body);
    return this.views.remove(auth, id);
  }
}
