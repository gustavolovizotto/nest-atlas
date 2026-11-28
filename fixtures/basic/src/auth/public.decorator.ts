import { SetMetadata } from "@nestjs/common";

/** Marks a route as reachable without authentication. */
export const Public = () => SetMetadata("isPublic", true);
