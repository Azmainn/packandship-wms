import { Module } from "@nestjs/common";
import { BlockedInvitesService } from "./blocked-invites.service";
import { InviteAcceptService } from "./invite-accept.service";
import { InviteSender } from "./invite-sender";
import { InviteService } from "./invite.service";
import { InvitesController } from "./invites.controller";

@Module({
  controllers: [InvitesController],
  providers: [InviteService, InviteSender, InviteAcceptService, BlockedInvitesService],
  exports: [InviteService],
})
export class InvitesModule {}
