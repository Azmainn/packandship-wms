import { randomBytes } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { type Database, type DataProtection, findWebhookStore, receiveWebhook } from "@pns/db";
import type { ChannelConnector } from "@pns/integrations-shopify";
import { webhookHeadersSchema } from "@pns/shared";
import { ApiError } from "../common/errors";
import { CHANNEL_CONNECTOR, DATA_PROTECTION, DATABASE } from "../infra.module";

/** Stands in for the secret of a shop we do not know, so its answer takes as long (AC-17). */
const NO_SECRET = randomBytes(32).toString("hex");

type Header = (name: string) => string | undefined;

/** Takes a store's signed message in (spec 0026 AC-1, AC-2). The job does the work. */
@Injectable()
export class WebhookService {
  readonly #log = new Logger("Channels");

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(DATA_PROTECTION) private readonly dp: DataProtection,
    @Inject(CHANNEL_CONNECTOR) private readonly connector: ChannelConnector,
  ) {}

  async receive(rawBody: Buffer, header: Header): Promise<void> {
    const store = await findWebhookStore(this.db, this.dp, header("x-shopify-shop-domain") ?? "");
    const signed = this.connector.isSignedMessage(
      rawBody,
      header("x-shopify-hmac-sha256") ?? "",
      store?.appSecret ?? NO_SECRET,
    );
    if (!store || !signed) throw new ApiError(401, "UNAUTHENTICATED", "Not signed by a known shop");

    const kept = webhookHeadersSchema.safeParse({
      webhookId: header("x-shopify-webhook-id"),
      topic: header("x-shopify-topic"),
      eventId: header("x-shopify-event-id") ?? null,
      apiVersion: header("x-shopify-api-version") ?? null,
    });
    if (!kept.success)
      throw new ApiError(400, "BAD_REQUEST", "The message's headers are not valid");
    const { ref } = store;
    const isNew = await this.db.withScope(
      { orgId: ref.orgId, clientIds: "all", userId: null },
      (tx) =>
        receiveWebhook(tx, this.dp, ref, {
          ...kept.data,
          triggeredAt: toTime(header("x-shopify-triggered-at")),
          payload: rawBody.toString("utf8"),
        }),
    );
    this.#log.log({ event: isNew ? "webhook.received" : "webhook.repeated", ...ref });
  }
}

function toTime(text: string | undefined): Date | null {
  const time = new Date(text ?? "");
  return Number.isNaN(time.getTime()) ? null : time;
}
