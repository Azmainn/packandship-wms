import { Module } from "@nestjs/common";
import { StockController } from "./stock.controller";
import { StockService } from "./stock.service";

/** The stock ledger's screens (spec 0017). Other modules post stock through `postStock`. */
@Module({ controllers: [StockController], providers: [StockService] })
export class StockModule {}
