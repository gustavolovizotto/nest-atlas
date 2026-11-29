import { Injectable } from "@nestjs/common";

@Injectable()
export class CatalogRepository {
  findAll(): string[] {
    return [];
  }
}
