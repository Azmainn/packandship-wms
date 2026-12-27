import { Inject, Injectable } from "@nestjs/common";
import {
  type Database,
  type DataProtection,
  matchOrderLine,
  OrderEditRefusedError,
  OrderNotFoundError,
  OrderRequestKeyConflictError,
  OrderVersionConflictError,
  replaceOrderAddress,
  type Tx,
} from "@pns/db";
import type { OrderDetail, OrderLineSkuInput, OrderShipToInput } from "@pns/shared";
import type { RequestAuth } from "../auth/request-auth";
import { ApiError } from "../common/errors";
import { DATA_PROTECTION, DATABASE } from "../infra.module";
import { OrderDetailService } from "./order-detail.service";

const badSku = (code: string) =>
  new ApiError(422, "VALIDATION_FAILED", "Some fields are missing or invalid", {
    issues: [{ path: "skuId", code }],
  });

function refusal({ code, problems }: OrderEditRefusedError): ApiError {
  switch (code) {
    case "ORDER_NOT_EDITABLE":
      return new ApiError(409, code, "This order can't be changed any more");
    case "ADDRESS_ALREADY_COMPLETE":
      return new ApiError(409, code, "This order's address is already complete");
    case "ADDRESS_INCOMPLETE":
      return new ApiError(422, code, "This address is not complete", {
        addressProblems: [...problems],
      });
    case "LINE_NOT_FOUND":
      return new ApiError(404, "NOT_FOUND", "Order line not found");
    case "LINE_MATCH_NOT_ALLOWED":
      return new ApiError(409, code, "This order's products are matched by its store");
    case "LINE_ALREADY_MATCHED":
      return new ApiError(409, code, "This line already has a product");
    case "SKU_NOT_FOUND":
      return badSku("sku_not_found");
    case "SKU_NOT_ACTIVE":
      return badSku("sku_not_active");
    case "SKU_ON_ORDER":
      return badSku("sku_on_order");
  }
}

/** The answer for a refused save, or the error as it is: a `500`. */
function toApiError(error: unknown): unknown {
  if (error instanceof OrderEditRefusedError) return refusal(error);
  if (error instanceof OrderNotFoundError) return new ApiError(404, "NOT_FOUND", error.message);
  if (error instanceof OrderVersionConflictError) {
    return new ApiError(409, error.code, "This order changed since you opened it", {
      currentVersion: error.currentVersion,
    });
  }
  if (error instanceof OrderRequestKeyConflictError) {
    return new ApiError(409, error.code, "This request was already used for another change");
  }
  return error;
}

/**
 * Completes an incomplete order (spec 0019): a whole address, or a product for a typed line.
 * The rules and the writes live in `@pns/db`. The answer is read after the commit, by the
 * drawer's own reader, so it is the order as it is now, also for a repeated request.
 */
@Injectable()
export class OrderEditService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(DATA_PROTECTION) private readonly dp: DataProtection,
    @Inject(OrderDetailService) private readonly detail: OrderDetailService,
  ) {}

  /** `PUT /orders/:id/ship-to` (AC-3, AC-4). */
  replaceAddress(auth: RequestAuth, orderId: string, requestKey: string, input: OrderShipToInput) {
    return this.#save(auth, orderId, (tx) =>
      replaceOrderAddress(tx, this.dp, { orderId, requestKey, ...input }),
    );
  }

  /** `PUT /orders/:id/lines/:lineId/sku` (AC-5, AC-6). */
  matchLine(
    auth: RequestAuth,
    line: { orderId: string; lineId: string },
    requestKey: string,
    input: OrderLineSkuInput,
  ) {
    return this.#save(auth, line.orderId, (tx) =>
      matchOrderLine(tx, { ...line, requestKey, ...input }),
    );
  }

  async #save(
    auth: RequestAuth,
    orderId: string,
    write: (tx: Tx) => Promise<unknown>,
  ): Promise<OrderDetail> {
    await this.db.withScope(auth.scope, write).catch((error: unknown) => {
      throw toApiError(error);
    });
    return this.detail.get(auth, orderId);
  }
}
