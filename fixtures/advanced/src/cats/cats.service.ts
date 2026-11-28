import { forwardRef, Inject, Injectable } from "@nestjs/common";
import { ConnectionService } from "../database/database.module";
import { OwnersService } from "../owners/owners.service";

@Injectable()
export class CatsService {
  constructor(
    @Inject(forwardRef(() => OwnersService)) private readonly owners: OwnersService,
    private readonly connection: ConnectionService,
  ) {}
}
