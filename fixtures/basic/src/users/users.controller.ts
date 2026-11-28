import { Body, Controller, Get, Param, Post } from "@nestjs/common";
import { UsersService } from "./users.service";

@Controller("users")
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  list(): string[] {
    return this.users.list();
  }

  @Get(":id")
  findOne(@Param("id") id: string): string {
    return id;
  }

  @Post()
  create(@Body() body: unknown): unknown {
    return body;
  }
}
