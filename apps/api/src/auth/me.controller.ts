import { Controller, Get, Inject } from "@nestjs/common";
import { AllowWithoutMfa, Can } from "./decorators";
import { MeService } from "./me.service";
import { CurrentAuth, type RequestAuth } from "./request-auth";

@Controller("v1/me")
export class MeController {
  constructor(@Inject(MeService) private readonly service: MeService) {}

  /** `GET /api/v1/me`: who is signed in. Allowed before two factor setup (AC-5). */
  @Get()
  @Can("me.read")
  @AllowWithoutMfa()
  me(@CurrentAuth() auth: RequestAuth) {
    return this.service.me(auth);
  }

  /** `GET /api/v1/me/context` (spec 0008 AC-18). */
  @Get("context")
  @Can("clients.read")
  context(@CurrentAuth() auth: RequestAuth) {
    return this.service.context(auth);
  }
}
