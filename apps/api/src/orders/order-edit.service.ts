import { Inject, Injectable } from "@nestjs/common";
import {
  changeOrderLines,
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
import type {
  OrderDetail,
  OrderLinesInput,
  OrderLineSkuInput,
  OrderShipToInput,
} from "@pns/shared";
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
    case "ORDER_IN_PROCESS":
      return new ApiError(409, code, "This order is being processed, so it can't be changed");
    case "ORDER_HAS_ACTIVE_LABEL":
      return new ApiError(409, code, "This order has a label. Void the label first, then edit.");
    case "ITEMS_CHANGE_IN_STORE":
      return new ApiError(409, code, "The items of this order change in its store");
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

/** The items form names many products, so a refused one has an answer of its own (spec 0028). */
function linesRefusal(error: OrderEditRefusedError): ApiError {
  const { code } = error;
  switch (code) {
    case "LINE_NOT_FOUND":
      return new ApiError(404, code, "A line of this list is not on the order any more");
    case "SKU_NOT_FOUND":
      return new ApiError(404, code, "A product of this list was not found");
    case "SKU_NOT_ACTIVE":
      return new ApiError(409, code, "A product of this list is no longer active");
    case "SKU_ON_ORDER":
      return new ApiError(409, code, "A product may be on one line of an order only");
    default:
      return refusal(error);
  }
}

/** The answer for a refused save, or the error as it is: a `500`. */
function toApiError(error: unknown, refusal: (error: OrderEditRefusedError) => ApiError): unknown {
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
 * Edits an order (specs 0019 and 0028): its whole address, its items, or a product for a typed
 * line.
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

  /** `PUT /orders/:id/ship-to` (spec 0028 AC-2). */
  replaceAddress(auth: RequestAuth, orderId: string, requestKey: string, input: OrderShipToInput) {
    return this.#save(auth, orderId, (tx) =>
      replaceOrderAddress(tx, this.dp, { orderId, requestKey, ...input }),
    );
  }

  /** `PUT /orders/:id/lines` (spec 0028 AC-3). */
  changeLines(auth: RequestAuth, orderId: string, requestKey: string, input: OrderLinesInput) {
    return this.#save(
      auth,
      orderId,
      (tx) => changeOrderLines(tx, { orderId, requestKey, ...input }),
      linesRefusal,
    );
  }

  /** `PUT /orders/:id/lines/:lineId/sku` (spec 0019 AC-5, AC-6). */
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
    refused = refusal,
  ): Promise<OrderDetail> {
    await this.db.withScope(auth.scope, write).catch((error: unknown) => {
      throw toApiError(error, refused);
    });
    return this.detail.get(auth, orderId);
  }
}
