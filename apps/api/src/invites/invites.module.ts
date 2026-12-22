import { Module } from "@nestjs/common";
import { InviteAcceptService } from "./invite-accept.service";
import { InviteSender } from "./invite-sender";
import { InviteService } from "./invite.service";
import { InvitesController } from "./invites.controller";

@Module({
  controllers: [InvitesController],
  providers: [InviteService, InviteSender, InviteAcceptService],
  exports: [InviteService],
})
export class InvitesModule {}
