import { Module } from "@nestjs/common";
import { ImportsController } from "./imports.controller";
import { ImportsService } from "./imports.service";

/** The CSV order import (spec 0025). Its rules and every write live in `@pns/db`'s imports. */
@Module({ controllers: [ImportsController], providers: [ImportsService] })
export class ImportsModule {}
