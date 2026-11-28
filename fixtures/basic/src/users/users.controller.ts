import { Body, Controller, Get, Param, Post } from "@nestjs/common";
import { Public } from "../auth/public.decorator";
import { CreateUserDto } from "./dto/create-user.dto";
import { UserResponseDto } from "./dto/user.response.dto";
import { UsersService } from "./users.service";

@Controller("users")
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Public()
  @Get()
  list(): string[] {
    return this.users.list();
  }

  @Get(":id")
  findOne(@Param("id") id: string): UserResponseDto {
    return { id, name: "", email: "" };
  }

  @Post()
  create(@Body() dto: CreateUserDto): UserResponseDto {
    return { id: "1", name: dto.name, email: dto.email };
  }
}
