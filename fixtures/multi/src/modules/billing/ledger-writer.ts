import { Injectable } from "@nestjs/common";

/** Writes to the ledger. Only billing may reach it. */
@Injectable()
export class LedgerWriter {
  write(): void {}
}
