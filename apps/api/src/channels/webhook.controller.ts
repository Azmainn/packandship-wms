import { Controller, Headers, HttpCode, Inject, Post, Req } from "@nestjs/common";
import type { Request } from "express";
import { Public, SignedByCaller } from "../auth/decorators";
import { WebhookService } from "./webhook.service";

/**
 * Where the stores send their messages (spec 0026 AC-1, AC-2). Outside `/api/v1`, because Shopify's
 * servers call it: no session and no origin, only the signature.
 */
@Controller("hooks/shopify")
export class WebhookController {
  constructor(@Inject(WebhookService) private readonly webhooks: WebhookService) {}

  @Post()
  @Public()
  @SignedByCaller()
  @HttpCode(200)
  receive(
    @Req() req: Request,
    @Headers() headers: Record<string, string | string[] | undefined>,
  ): Promise<void> {
    // `bootstrap.ts` reads the bytes; no body at all is none to sign.
    const body: unknown = req.body;
    return this.webhooks.receive(Buffer.isBuffer(body) ? body : Buffer.alloc(0), (name) => {
      const value = headers[name];
      return typeof value === "string" && value !== "" ? value : undefined;
    });
  }
}
