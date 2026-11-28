import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Project } from "ts-morph";
import { describe, expect, it } from "vitest";
import {
  ClassIndex,
  deriveEntities,
  deriveGraph,
  deriveHandlers,
  routesOfClass,
} from "../dist/static/derive";
import { listSourceFiles, scanDirectory, scanProject } from "../dist/static/scan";
import { appModuleNames, fixture, mapOf, moduleNamed, providerNamed } from "./helpers";

/** Scans sources held in memory, so each case shows exactly the code it is about. */
function scan(files: Record<string, string>, mainFile?: string) {
  const project = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: { experimentalDecorators: true },
  });
  for (const [name, text] of Object.entries(files)) project.createSourceFile(`/app/${name}`, text);
  return scanProject(project, {
    root: "/app",
    mainFile: mainFile ? `/app/${mainFile}` : undefined,
    aliases: ["@shared/"],
  });
}

describe("reading modules", () => {
  const facts = scan({
    "src/app.module.ts": `
      import { ConfigModule } from "@nestjs/config";
      import { TypeOrmModule } from "@nestjs/typeorm";
      import { APP_GUARD } from "@nestjs/core";
      import { AuditModule } from "@shared/audit/audit.module";
      const FEATURES = [UsersModule, BillingModule];
      const database = TypeOrmModule.forFeature([User]);
      @Global()
      @Module({
        imports: [ConfigModule.forRoot(), forwardRef(() => CatsModule), database, AuditModule, ...FEATURES],
        providers: [
          AppService,
          { provide: APP_GUARD, useClass: AuthGuard },
          { provide: "MAX_ITEMS", useValue: 10 },
        ],
        controllers: [AppController],
        exports: [AppService, "MAX_ITEMS"],
      })
      export class AppModule {}
    `,
  });
  const mod = facts.modules[0];

  it("resolves forRoot calls, forwardRef, local constants and spreads to module names", () => {
    expect(mod?.imports).toEqual([
      "ConfigModule",
      "CatsModule",
      "TypeOrmModule",
      "AuditModule",
      "UsersModule",
      "BillingModule",
    ]);
    expect(mod?.global).toBe(true);
  });

  it("reads class providers and { provide } objects", () => {
    expect(mod?.providers).toEqual([
      { name: "AppService", token: null, useClass: null },
      { name: "APP_GUARD", token: "APP_GUARD", useClass: "AuthGuard" },
      { name: "MAX_ITEMS", token: "MAX_ITEMS", useClass: null },
    ]);
    expect(mod?.exports).toEqual(["AppService", "MAX_ITEMS"]);
    expect(mod?.controllers).toEqual(["AppController"]);
  });

  it("tells npm packages from the project's own path aliases", () => {
    const packages = facts.packages.get("src/app.module.ts");
    expect(packages?.get("ConfigModule")).toBe("@nestjs/config");
    expect(packages?.get("TypeOrmModule")).toBe("@nestjs/typeorm");
    expect(packages?.has("AuditModule")).toBe(false);
  });
});

describe("reading routes", () => {
  const facts = scan({
    "src/cats.controller.ts": `
      @Controller({ path: "cats", version: "2" })
      @UseGuards(RolesGuard)
      export class CatsController {
        @Get(":id")
        findOne(@Param("id", ParseIntPipe) id: number, @CurrentUser() user: AuthUser, req: Request): Promise<CatDto> {}

        @Version("3")
        @Post("/")
        @Roles("admin")
        create(@Body() dto: CreateCatDto) {}

        helper() {}
      }
      @Controller("a/")
      export class SlashController {
        @Get("/b/")
        nested() {}
      }
      @Controller()
      export class RootController {
        @Get()
        root() {}
      }
    `,
  });
  const routes = facts.classes.flatMap((cls) => routesOfClass(cls));
  const route = (handler: string) => {
    const found = routes.find((candidate) => candidate.handler === handler);
    if (!found) throw new Error(`no route for ${handler}`);
    return found;
  };

  it("joins controller and handler paths the way Nest does", () => {
    expect(routes.map((r) => `${r.method} ${r.path}`)).toEqual(["GET /cats/:id", "POST /cats", "GET /a/b", "GET /"]);
  });

  it("takes the version from the handler before the controller", () => {
    expect(route("findOne").version).toBe("2");
    expect(route("create").version).toBe("3");
  });

  it("describes each parameter by where it comes from", () => {
    expect(route("findOne").source.params).toEqual([
      { source: "param", key: "id", name: "id", type: "number" },
      { source: "CurrentUser", key: null, name: "user", type: "AuthUser" },
      { source: "unknown", key: null, name: "req", type: "Request" },
    ]);
    expect(route("findOne").source.returnType).toBe("Promise<CatDto>");
    expect(route("create").source.returnType).toBeNull();
  });

  it("keeps the decorators of the handler and of its controller, without the HTTP ones", () => {
    expect(route("create").source.decorators).toEqual([
      { name: "Version", args: '"3"', on: "handler" },
      { name: "Roles", args: '"admin"', on: "handler" },
      { name: "UseGuards", args: "RolesGuard", on: "controller" },
    ]);
  });
});

describe("reading entities", () => {
  const facts = scan({
    "src/entities.ts": `
      export abstract class BaseEntity {
        @PrimaryGeneratedColumn("uuid") id: string;
        @CreateDateColumn({ name: "created_at" }) createdAt: Date;
        notAColumn: string;
      }
      @Entity("users")
      export class User extends BaseEntity {
        @Column({ type: "varchar", length: 200 }) name: string;
        @ManyToOne(() => Team, (team) => team.members) team: Team;
      }
      @Entity({ name: "teams" })
      export class Team {
        @PrimaryColumn() id: string;
        @OneToMany(() => User, (user) => user.team) members: User[];
      }
      @Entity()
      export class Unnamed {}
    `,
  });
  const entities = deriveEntities(new ClassIndex(facts));
  const entity = (name: string) => entities.find((candidate) => candidate.name === name);

  it("reads the table name in each form @Entity accepts", () => {
    expect(entity("User")?.table).toBe("users");
    expect(entity("Team")?.table).toBe("teams");
    expect(entity("Unnamed")?.table).toBeNull();
  });

  it("lists decorated properties, inherited ones first, and skips plain properties", () => {
    expect(entity("User")?.columns.map((c) => [c.name, c.kind, c.inheritedFrom])).toEqual([
      ["id", "primary", "BaseEntity"],
      ["createdAt", "date", "BaseEntity"],
      ["name", "column", null],
      ["team", "relation", null],
    ]);
    expect(entity("User")?.columns[2]?.decorator.args).toBe('{ type: "varchar", length: 200 }');
  });
});

describe("reading handlers, config keys and main.ts", () => {
  const facts = scan(
    {
      "src/jobs.ts": `
        export class Listeners {
          @OnEvent("user.created") onUser() {}
          @Cron("0 * * * *") hourly() {}
          @MessagePattern({ cmd: "sum" }) sum() {}
        }
        @Processor("mail")
        export class MailProcessor extends WorkerHost {
          async process(job: Job) {}
        }
        @Processor("audio")
        export class AudioProcessor {
          @Process("transcode") transcode() {}
        }
      `,
      "src/config.ts": `
        export class Settings {
          constructor(private readonly configService: ConfigService, private readonly cache: Map<string, string>) {}
          a = process.env.DB_HOST;
          b = process.env["DB_PORT"];
          c = this.configService.get<string>("JWT_SECRET");
          d = this.configService.getOrThrow("APP_URL");
          e = this.cache.get("not-config");
          f = process.env.DB_HOST;
        }
      `,
      "src/main.ts": `
        async function bootstrap() {
          const app = await NestFactory.create(AppModule);
          app.setGlobalPrefix("api/v1");
          app.enableVersioning({ type: VersioningType.URI });
          app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
          app.useGlobalFilters(new HttpFilter(), new DbFilter());
          app.enableCors();
          await app.listen(3000);
        }
      `,
    },
    "src/main.ts",
  );

  it("finds event, schedule, queue and message handlers", () => {
    const handlers = deriveHandlers(new ClassIndex(facts), () => null);
    expect(handlers.map((h) => `${h.kind} ${h.pattern} -> ${h.className}.${h.method}`)).toEqual([
      "cron 0 * * * * -> Listeners.hourly",
      "event user.created -> Listeners.onUser",
      'message { cmd: "sum" } -> Listeners.sum',
      "queue audio:transcode -> AudioProcessor.transcode",
      "queue mail -> MailProcessor.process",
    ]);
  });

  it("collects env and ConfigService keys with where they are read, ignoring other .get() calls", () => {
    expect(facts.configKeys.map((entry) => entry.key)).toEqual(["APP_URL", "DB_HOST", "DB_PORT", "JWT_SECRET"]);
    const host = facts.configKeys.find((entry) => entry.key === "DB_HOST");
    expect(host?.uses.map((use) => use.via)).toEqual(["process.env", "process.env"]);
    expect(facts.configKeys.find((entry) => entry.key === "JWT_SECRET")?.uses[0]?.via).toBe("ConfigService");
  });

  it("reads what main.ts sets on the app", () => {
    expect(facts.bootstrap).toEqual({
      file: "src/main.ts",
      globalPrefix: "api/v1",
      versioning: "{ type: VersioningType.URI }",
      globalPipes: ["new ValidationPipe({ whitelist: true })"],
      globalGuards: [],
      globalInterceptors: [],
      globalFilters: ["new HttpFilter()", "new DbFilter()"],
      cors: true,
    });
  });
});

describe("choosing which files to read", () => {
  it("leaves out tests, mocks, declarations and dependencies", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nest-atlas-files-"));
    try {
      for (const file of [
        "a.service.ts",
        "a.service.spec.ts",
        "b.e2e-spec.ts",
        "types.d.ts",
        "__tests__/c.ts",
        "node_modules/pkg/index.ts",
        "nested/d.controller.ts",
      ]) {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        fs.writeFileSync(path.join(dir, file), "export {};");
      }
      const found = listSourceFiles(dir).map((file) => path.relative(dir, file).split(path.sep).join("/"));
      expect(found.sort()).toEqual(["a.service.ts", "nested/d.controller.ts"]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the source-only graph agrees with what Nest reports", () => {
  const staticGraph = (name: string) =>
    deriveGraph(new ClassIndex(scanDirectory(path.join(fixture(name), "src"), { root: fixture(name) })));
  const sorted = (values: string[]) => [...values].sort();

  it("basic app: same modules, routes, exports, injection and enhancers", async () => {
    const runtime = await mapOf("basic");
    const source = staticGraph("basic");
    const sourceProvider = (name: string) => {
      const found = source.providers.find((provider) => provider.name === name);
      if (!found) throw new Error(`no ${name} in the source graph`);
      return found;
    };

    expect(sorted(source.modules.filter((m) => m.origin === "app").map((m) => m.name))).toEqual(appModuleNames(runtime));
    expect(sorted(source.routes.map((route) => route.id))).toEqual(sorted(runtime.routes.map((route) => route.id)));

    const exportedApp = (providers: typeof runtime.providers) =>
      sorted(providers.filter((p) => p.origin === "app" && p.exported).map((p) => p.name));
    expect(exportedApp(source.providers)).toEqual(exportedApp(runtime.providers));

    // Nest also links a controller to the guards attached with @UseGuards (position null);
    // the source graph reports those as enhancers, so only constructor parameters are compared.
    for (const name of ["OrdersService", "UsersService", "UsersController", "OrdersController"]) {
      expect(sourceProvider(name).dependencies.map((dep) => [dep.position, dep.name, dep.moduleName])).toEqual(
        providerNamed(runtime, name)
          .dependencies.filter((dep) => typeof dep.position === "number")
          .map((dep) => [dep.position, dep.name, dep.moduleName]),
      );
    }
    expect(sourceProvider("AuthGuard")).toMatchObject({ globalEnhancer: true, enhancer: "guard" });
    expect(sourceProvider("RequestContext").scope).toBe("REQUEST");
    expect(sourceProvider("OrdersController").enhancers).toContainEqual({ name: "RolesGuard", kind: "guard", method: "remove" });
    expect(source.modules.find((m) => m.name === "SharedModule")?.global).toBe(true);
  });

  it("advanced app: circular imports and injection survive; dynamic module contents do not", async () => {
    const runtime = await mapOf("advanced");
    const source = staticGraph("advanced");
    const names = (ids: string[]) => ids.map((id) => source.modules.find((m) => m.id === id)?.name);
    const mod = (name: string) => source.modules.find((m) => m.name === name);

    expect(names(mod("CatsModule")?.imports ?? [])).toContain("OwnersModule");
    expect(names(mod("OwnersModule")?.imports ?? [])).toContain("CatsModule");
    expect(mod("CoreModule")?.reexports).toEqual(["DatabaseModule"]);
    expect(mod("EventEmitterModule")).toMatchObject({ origin: "library", package: "@nestjs/event-emitter" });
    expect(source.providers.find((p) => p.name === "OwnersService")?.dependencies.map((d) => d.name)).toEqual(["CatsService"]);

    // DatabaseModule.forRoot() builds its providers at runtime: only Nest knows about ConnectionService.
    expect(runtime.providers.some((p) => p.name === "ConnectionService")).toBe(true);
    expect(source.providers.some((p) => p.name === "ConnectionService")).toBe(false);
  });
});

describe("what the source adds to the runtime map", () => {
  it("basic app: declared imports, signatures, DTO shapes, main.ts and config keys", async () => {
    const map = await mapOf("basic");
    expect(map.engine.static?.files).toBeGreaterThan(10);
    expect(moduleNamed(map, "AppModule").declaredImports).toEqual(["SharedModule", "UsersModule", "OrdersModule"]);

    const create = map.routes.find((route) => route.id === "POST /users");
    expect(create?.source).toMatchObject({
      file: "src/users/users.controller.ts",
      params: [{ source: "body", key: null, name: "dto", type: "CreateUserDto" }],
      returnType: "UserResponseDto",
    });
    const list = map.routes.find((route) => route.id === "GET /users");
    expect(list?.source?.decorators).toContainEqual({ name: "Public", args: "", on: "handler" });

    const dto = map.shapes.find((shape) => shape.name === "CreateUserDto");
    expect(dto?.properties.map((p) => [p.name, p.optional, p.decorators.map((d) => d.name)])).toEqual([
      ["name", false, ["IsString", "MaxLength"]],
      ["email", false, ["IsEmail"]],
      ["nickname", true, ["IsOptional", "IsString"]],
    ]);
    expect(map.shapes.map((shape) => shape.name)).toContain("UserResponseDto");

    expect(map.bootstrap).toMatchObject({ globalPrefix: "api", cors: true });
    expect(map.bootstrap?.globalPipes).toEqual(["new ValidationPipe({ whitelist: true })"]);
    expect(map.configKeys.map((entry) => entry.key)).toEqual(["ORDERS_MAX_ITEMS", "PORT"]);
  });

  it("advanced app: the event listener, tied to the module that registers it", async () => {
    const map = await mapOf("advanced");
    expect(map.handlers).toEqual([
      {
        kind: "event",
        pattern: "cat.created",
        className: "OwnersListener",
        method: "handleCatCreated",
        moduleName: "OwnersModule",
        file: "src/owners/owners.listener.ts",
        line: 7,
      },
    ]);
  });
});
