import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  applyOrderCommand,
  CancellationRefusedError,
  cancelOrder,
  type Database,
  type DataProtection,
  declineCancellation,
  IllegalTransitionError,
  NoteInputError,
  NoteRequestKeyConflictError,
  OrderCommandInputError,
  OrderNotFoundError,
  OrderRequestKeyConflictError,
  OrderVersionConflictError,
  releaseOrder,
  sqlStateOf,
  type Tx,
  withoutQueryValues,
} from "@pns/db";
import type {
  CancellationDeclineInput,
  CancellationRequestInput,
  OrderBulkHoldInput,
  OrderBulkReleaseInput,
  OrderBulkResult,
  OrderBulkResultCode,
  OrderCancelInput,
  OrderDetail,
  OrderHoldInput,
  OrderReleaseInput,
} from "@pns/shared";
import { orderBulkResultSchema } from "@pns/shared";
import * as Sentry from "@sentry/nestjs";
import type { RequestAuth } from "../auth/request-auth";
import { ApiError } from "../common/errors";
import { DATA_PROTECTION, DATABASE } from "../infra.module";
import { OrderDetailService } from "./order-detail.service";

/** The answer for a refused action, or the error as it is: a `500`. */
function toApiError(error: unknown): unknown {
  if (error instanceof OrderNotFoundError) return new ApiError(404, "NOT_FOUND", error.message);
  if (error instanceof OrderVersionConflictError) {
    return new ApiError(409, error.code, "This order changed since you opened it", {
      currentVersion: error.currentVersion,
    });
  }
  if (
    error instanceof OrderRequestKeyConflictError ||
    error instanceof NoteRequestKeyConflictError
  ) {
    return new ApiError(
      409,
      "ORDER_REQUEST_KEY_CONFLICT",
      "This request was already used for another change",
    );
  }
  if (error instanceof IllegalTransitionError) {
    return new ApiError(409, error.code, "This order's status does not allow that");
  }
  if (error instanceof CancellationRefusedError) {
    switch (error.code) {
      case "NO_OPEN_REQUEST":
        return new ApiError(409, error.code, "This order has no open cancellation request");
      case "ORDER_CANCELLATION_PENDING":
        return new ApiError(409, error.code, "Confirm or decline the cancellation request first");
      case "REASON_REQUIRED":
        return new ApiError(422, error.code, "Say why the order is cancelled");
    }
  }
  if (error instanceof OrderCommandInputError || error instanceof NoteInputError) {
    return new ApiError(422, "VALIDATION_FAILED", "Some fields are missing or invalid", {
      issues: error.fields.map((path) => ({ path, code: "custom" })),
    });
  }
  return error;
}

/** What `bulk` can say of one order that was refused; null for an error of ours. */
function refusalOf(error: unknown): OrderBulkResultCode | null {
  if (error instanceof OrderNotFoundError) return "NOT_FOUND";
  if (error instanceof OrderVersionConflictError) return error.code;
  if (error instanceof OrderRequestKeyConflictError) return error.code;
  if (error instanceof IllegalTransitionError) return "ILLEGAL_TRANSITION";
  if (error instanceof CancellationRefusedError && error.code === "ORDER_CANCELLATION_PENDING") {
    return error.code;
  }
  return null;
}

/** After this many `INTERNAL_ERROR` results in a row the fault is not about one order. */
const BULK_FAILURES_MAX = 3;

type HoldFields = Pick<OrderHoldInput, "reason" | "note" | "showToClient">;

function refuseHoldWithoutWords({ reason, note }: HoldFields): void {
  if (reason === "other" && note === undefined) {
    throw new ApiError(422, "NOTE_REQUIRED", "Say what the reason is");
  }
}

/**
 * Hold, release and cancel, and the client's cancellation request with its answer (spec 0023).
 * No status is decided here: each action is a command of `@pns/db`, which writes the event, the
 * note and the audit row. A request key starts with its action's name. The answer is read
 * after the commit by the drawer's own reader, so it is the order as it is now.
 */
@Injectable()
export class OrderActionsService {
  readonly #log = new Logger("OrderActions");

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(DATA_PROTECTION) private readonly dp: DataProtection,
    @Inject(OrderDetailService) private readonly detail: OrderDetailService,
  ) {}

  /** `POST /orders/:id/hold` (AC-2). */
  hold(auth: RequestAuth, orderId: string, key: string, input: OrderHoldInput) {
    refuseHoldWithoutWords(input);
    return this.#act(auth, orderId, (tx) =>
      this.#hold(tx, orderId, `hold:${key}`, input, input.expectedVersion),
    );
  }

  /** `POST /orders/:id/release` (AC-3). */
  release(auth: RequestAuth, orderId: string, key: string, input: OrderReleaseInput) {
    const { expectedVersion, note, showToClient } = input;
    return this.#act(auth, orderId, (tx) =>
      releaseOrder(tx, this.dp, {
        orderId,
        expectedVersion,
        requestKey: `release:${key}`,
        ...(note !== undefined && { note: { body: note, visibleToClient: showToClient } }),
      }),
    );
  }

  /** `POST /orders/:id/cancel` (AC-4, AC-6). */
  cancel(auth: RequestAuth, orderId: string, key: string, input: OrderCancelInput) {
    const { expectedVersion, reason, showToClient } = input;
    return this.#act(auth, orderId, (tx) =>
      cancelOrder(tx, this.dp, {
        orderId,
        expectedVersion,
        requestKey: `cancel:${key}`,
        reason,
        visibleToClient: showToClient,
      }),
    );
  }

  /** `POST /orders/:id/cancellation-request` (AC-5). */
  requestCancellation(
    auth: RequestAuth,
    orderId: string,
    key: string,
    { message }: CancellationRequestInput,
  ) {
    return this.#act(auth, orderId, (tx) =>
      applyOrderCommand(
        tx,
        {
          orderId,
          command: { type: "hold", reason: "cancellation_requested" },
          requestKey: `cancellation-request:${key}`,
          note: { body: message },
        },
        this.dp,
      ).catch((error: unknown) => {
        // A request takes the place of any other hold, so only another request refuses it here.
        if (error instanceof IllegalTransitionError && error.from === "ON_HOLD") {
          throw new ApiError(409, "ALREADY_REQUESTED", "A cancellation was already requested");
        }
        throw error;
      }),
    );
  }

  /** `POST /orders/:id/cancellation-request/decline` (AC-7). */
  decline(auth: RequestAuth, orderId: string, key: string, input: CancellationDeclineInput) {
    return this.#act(auth, orderId, (tx) =>
      declineCancellation(tx, this.dp, { orderId, requestKey: `decline:${key}`, ...input }),
    );
  }

  /** `POST /orders/bulk/hold` (AC-10). */
  bulkHold(auth: RequestAuth, key: string, input: OrderBulkHoldInput) {
    refuseHoldWithoutWords(input);
    return this.#bulk(auth, input.orderIds, (tx, orderId) =>
      this.#hold(tx, orderId, `hold:${key}:${orderId}`, input),
    );
  }

  /** `POST /orders/bulk/release` (AC-10). */
  bulkRelease(auth: RequestAuth, key: string, { orders }: OrderBulkReleaseInput) {
    const seen = new Map(orders.map(({ id, expectedVersion }) => [id, expectedVersion]));
    return this.#bulk(auth, [...seen.keys()], (tx, orderId) =>
      releaseOrder(tx, this.dp, {
        orderId,
        expectedVersion: seen.get(orderId)!,
        requestKey: `release:${key}:${orderId}`,
      }),
    );
  }

  #hold(
    tx: Tx,
    orderId: string,
    requestKey: string,
    { reason, note, showToClient }: HoldFields,
    expectedVersion?: number,
  ) {
    return applyOrderCommand(
      tx,
      {
        orderId,
        command: { type: "hold", reason },
        expectedVersion,
        requestKey,
        note: { body: note, visibleToClient: showToClient },
      },
      this.dp,
    );
  }

  async #act(
    auth: RequestAuth,
    orderId: string,
    write: (tx: Tx) => Promise<unknown>,
  ): Promise<OrderDetail> {
    await this.db.withScope(auth.scope, write).catch((error: unknown) => {
      throw toApiError(error);
    });
    return this.detail.get(auth, orderId);
  }

  /**
   * Each order in its own transaction, one after the other in id order, so one that fails takes
   * no other with it. An error of the database about one order is logged and told as its result;
   * after three in a row the rest are not tried. When the database can't be reached at all the
   * request fails. The same request may always be sent again.
   */
  async #bulk(
    auth: RequestAuth,
    orderIds: readonly string[],
    write: (tx: Tx, orderId: string) => Promise<unknown>,
  ): Promise<OrderBulkResult> {
    const { orgId } = auth.scope;
    const results = new Map<string, OrderBulkResultCode>();
    let failures = 0;
    for (const orderId of [...orderIds].sort()) {
      if (failures === BULK_FAILURES_MAX) {
        results.set(orderId, "NOT_TRIED");
        continue;
      }
      const result = await this.db
        .withScope(auth.scope, (tx) => write(tx, orderId))
        .then(
          () => "ok" as const,
          (error: unknown) => {
            const refusal = refusalOf(error);
            if (refusal !== null) return refusal;
            const sqlState = sqlStateOf(error);
            if (sqlState === undefined) throw error;
            const err = withoutQueryValues(error);
            this.#log.error({ event: "order.bulk_failed", orgId, orderId, sqlState, err });
            Sentry.captureException(err, { tags: { orgId, orderId, sqlState } });
            return "INTERNAL_ERROR" as const;
          },
        );
      failures = result === "INTERNAL_ERROR" ? failures + 1 : 0;
      results.set(orderId, result);
    }
    return orderBulkResultSchema.parse({
      results: orderIds.map((orderId) => ({ orderId, result: results.get(orderId) })),
    });
  }
}
