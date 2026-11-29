import { Injectable } from "@nestjs/common";
import { CatalogRepository } from "./catalog.repository";

@Injectable()
export class CatalogService {
  constructor(private readonly repository: CatalogRepository) {}

  list(): string[] {
    return this.repository.findAll();
  }
}
