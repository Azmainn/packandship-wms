import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  applyOrderCommand,
  CancellationRefusedError,
  cancelOrder,
  type Database,
  type DataProtection,
  declineCancellation,
  IllegalTransitionError,
  NoteRequestKeyConflictError,
  OrderNotFoundError,
  OrderRequestKeyConflictError,
  OrderVersionConflictError,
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
    return error.code === "NO_OPEN_REQUEST"
      ? new ApiError(409, error.code, "This order has no open cancellation request")
      : new ApiError(422, error.code, "Say why the order is cancelled");
  }
  return error;
}

/** What `bulk` can say of one order that was refused; null for an error of ours. */
function refusalOf(error: unknown): OrderBulkResultCode | null {
  if (error instanceof OrderNotFoundError) return "NOT_FOUND";
  if (error instanceof OrderVersionConflictError) return error.code;
  if (error instanceof OrderRequestKeyConflictError) return error.code;
  if (error instanceof IllegalTransitionError) return "ILLEGAL_TRANSITION";
  return null;
}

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
      applyOrderCommand(
        tx,
        {
          orderId,
          command: { type: "release" },
          expectedVersion,
          requestKey: `release:${key}`,
          ...(note !== undefined && { note: { body: note, visibleToClient: showToClient } }),
        },
        this.dp,
      ),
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
      applyOrderCommand(tx, {
        orderId,
        command: { type: "release" },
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
   * when the database can't be reached at all the request fails, and may be sent again.
   */
  async #bulk(
    auth: RequestAuth,
    orderIds: readonly string[],
    write: (tx: Tx, orderId: string) => Promise<unknown>,
  ): Promise<OrderBulkResult> {
    const results = new Map<string, OrderBulkResultCode>();
    for (const orderId of [...orderIds].sort()) {
      const result = await this.db
        .withScope(auth.scope, (tx) => write(tx, orderId))
        .then(
          () => "ok" as const,
          (error: unknown) => {
            const refusal = refusalOf(error);
            if (refusal !== null) return refusal;
            if (sqlStateOf(error) === undefined) throw error;
            const cleaned = withoutQueryValues(error);
            this.#log.error(cleaned);
            Sentry.captureException(cleaned);
            return "INTERNAL_ERROR" as const;
          },
        );
      results.set(orderId, result);
    }
    return orderBulkResultSchema.parse({
      results: orderIds.map((orderId) => ({ orderId, result: results.get(orderId) })),
    });
  }
}
