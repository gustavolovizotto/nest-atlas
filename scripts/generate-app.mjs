// Generates a synthetic NestJS app of a given size, to measure how nest-atlas scales and to
// plant architecture defects in. Everything is invented: domains are numbered, nothing is
// modelled on a real system.
//
// Usage: node scripts/generate-app.mjs <modules> [target dir]
// Default target: fixtures/.generated/app-<modules>, which resolves fixtures/node_modules.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const count = Number(process.argv[2] ?? 50);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const target = process.argv[3] ?? join(root, "fixtures", ".generated", `app-${count}`);

// A fixed pseudo-random sequence: the same size always yields the same app.
let seed = 42;
const random = () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};
const pick = (list, howMany) => {
  const pool = [...list];
  const chosen = [];
  while (chosen.length < howMany && pool.length > 0) chosen.push(pool.splice(Math.floor(random() * pool.length), 1)[0]);
  return chosen;
};

const pascal = (name) => name.replace(/(^|-)([a-z0-9])/g, (_, __, letter) => letter.toUpperCase());
const files = new Map();
const write = (file, content) => files.set(file, content);

const SHARED = ["clock", "config", "audit"];
const integrationCount = Math.max(2, Math.round(count / 10));
const domainCount = count - SHARED.length - integrationCount - 2; // minus AppModule and WorkerModule
const domains = Array.from({ length: domainCount }, (_, index) => `domain-${String(index + 1).padStart(3, "0")}`);
const integrations = Array.from({ length: integrationCount }, (_, index) => `gateway-${String(index + 1).padStart(2, "0")}`);

for (const name of SHARED) {
  const Name = pascal(name);
  write(
    `src/shared/${name}/${name}.module.ts`,
    `import { Global, Module } from "@nestjs/common";
import { ${Name}Service } from "./${name}.service";

@Global()
@Module({ providers: [${Name}Service], exports: [${Name}Service] })
export class ${Name}Module {}
`,
  );
  write(
    `src/shared/${name}/${name}.service.ts`,
    `import { Injectable } from "@nestjs/common";

@Injectable()
export class ${Name}Service {
  value(): string {
    return "${name}";
  }
}
`,
  );
}

// Each domain depends on up to three earlier domains: the graph is acyclic by construction.
const dependencies = new Map();
domains.forEach((name, index) => {
  dependencies.set(name, pick(domains.slice(Math.max(0, index - 12), index), Math.min(index, Math.floor(random() * 4))));
});

for (const name of domains) {
  const Name = pascal(name);
  const deps = dependencies.get(name);
  write(
    `src/modules/${name}/${name}.module.ts`,
    `import { Module } from "@nestjs/common";
${deps.map((dep) => `import { ${pascal(dep)}Module } from "../${dep}/${dep}.module";`).join("\n")}
import { ${Name}Controller } from "./${name}.controller";
import { ${Name}Repository } from "./${name}.repository";
import { ${Name}Service } from "./${name}.service";

@Module({
  imports: [${deps.map((dep) => `${pascal(dep)}Module`).join(", ")}],
  controllers: [${Name}Controller],
  providers: [${Name}Service, ${Name}Repository],
  exports: [${Name}Service],
})
export class ${Name}Module {}
`,
  );
  write(
    `src/modules/${name}/${name}.repository.ts`,
    `import { Injectable } from "@nestjs/common";

@Injectable()
export class ${Name}Repository {
  findAll(): string[] {
    return [];
  }
}
`,
  );
  write(
    `src/modules/${name}/${name}.service.ts`,
    `import { Injectable } from "@nestjs/common";
import { ClockService } from "../../shared/clock/clock.service";
${deps.map((dep) => `import { ${pascal(dep)}Service } from "../${dep}/${dep}.service";`).join("\n")}
import { ${Name}Repository } from "./${name}.repository";

@Injectable()
export class ${Name}Service {
  constructor(
    private readonly repository: ${Name}Repository,
    private readonly clock: ClockService,
${deps.map((dep) => `    private readonly ${dep.replace(/-/g, "")}: ${pascal(dep)}Service,`).join("\n")}
  ) {}

  list(): string[] {
    return this.repository.findAll();
  }
}
`,
  );
  write(
    `src/modules/${name}/dto/create-${name}.dto.ts`,
    `export class Create${Name}Dto {
  name!: string;
  quantity?: number;
}
`,
  );
  write(
    `src/modules/${name}/${name}.controller.ts`,
    `import { Body, Controller, Get, Param, Post } from "@nestjs/common";
import { Create${Name}Dto } from "./dto/create-${name}.dto";
import { ${Name}Service } from "./${name}.service";

@Controller("${name}")
export class ${Name}Controller {
  constructor(private readonly service: ${Name}Service) {}

  @Get()
  list(): string[] {
    return this.service.list();
  }

  @Get(":id")
  findOne(@Param("id") id: string): string {
    return id;
  }

  @Post()
  create(@Body() dto: Create${Name}Dto): Create${Name}Dto {
    return dto;
  }
}
`,
  );
}

integrations.forEach((name) => {
  const Name = pascal(name);
  const uses = pick(domains, 2);
  write(
    `src/integrations/${name}/${name}.module.ts`,
    `import { Module } from "@nestjs/common";
${uses.map((dep) => `import { ${pascal(dep)}Module } from "../../modules/${dep}/${dep}.module";`).join("\n")}
import { ${Name}Client } from "./${name}.client";

@Module({
  imports: [${uses.map((dep) => `${pascal(dep)}Module`).join(", ")}],
  providers: [${Name}Client],
  exports: [${Name}Client],
})
export class ${Name}Module {}
`,
  );
  write(
    `src/integrations/${name}/${name}.client.ts`,
    `import { Injectable } from "@nestjs/common";
${uses.map((dep) => `import { ${pascal(dep)}Service } from "../../modules/${dep}/${dep}.service";`).join("\n")}

@Injectable()
export class ${Name}Client {
  constructor(
${uses.map((dep) => `    private readonly ${dep.replace(/-/g, "")}: ${pascal(dep)}Service,`).join("\n")}
  ) {}
}
`,
  );
});

const everyModule = [
  ...SHARED.map((name) => [`${pascal(name)}Module`, `./shared/${name}/${name}.module`]),
  ...domains.map((name) => [`${pascal(name)}Module`, `./modules/${name}/${name}.module`]),
  ...integrations.map((name) => [`${pascal(name)}Module`, `./integrations/${name}/${name}.module`]),
];
write(
  "src/app.module.ts",
  `import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { AuthGuard } from "./auth.guard";
${everyModule.map(([name, from]) => `import { ${name} } from "${from}";`).join("\n")}

@Module({
  imports: [
${everyModule.map(([name]) => `    ${name},`).join("\n")}
  ],
  providers: [{ provide: APP_GUARD, useClass: AuthGuard }],
})
export class AppModule {}
`,
);
write(
  "src/auth.guard.ts",
  `import { CanActivate, Injectable } from "@nestjs/common";

@Injectable()
export class AuthGuard implements CanActivate {
  canActivate(): boolean {
    return true;
  }
}
`,
);

// A worker that loads a third of the domains, or a sixth under the "light" profile.
const workerDomains = domains.filter((_, index) => index % 3 === 0);
write(
  "src/worker/worker.module.ts",
  `import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { AuthGuard } from "../auth.guard";
${SHARED.map((name) => `import { ${pascal(name)}Module } from "../shared/${name}/${name}.module";`).join("\n")}
${workerDomains.map((name) => `import { ${pascal(name)}Module } from "../modules/${name}/${name}.module";`).join("\n")}

const light = process.env.WORKER_KIND === "light";
const heavy = [${workerDomains.filter((_, index) => index % 2 === 1).map((name) => `${pascal(name)}Module`).join(", ")}];

@Module({
  imports: [
    ${SHARED.map((name) => `${pascal(name)}Module`).join(", ")},
    ${workerDomains.filter((_, index) => index % 2 === 0).map((name) => `${pascal(name)}Module`).join(", ")},
    ...(light ? [] : heavy),
  ],
  providers: [{ provide: APP_GUARD, useClass: AuthGuard }],
})
export class WorkerModule {}
`,
);

write("package.json", `{ "name": "generated-app-${count}", "private": true }\n`);
write(
  "tsconfig.json",
  `{
  "compilerOptions": {
    "module": "commonjs",
    "target": "ES2022",
    "experimentalDecorators": true,
    "emitDecoratorMetadata": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "strict": true,
    "rootDir": "src",
    "outDir": "dist"
  },
  "include": ["src"]
}
`,
);
write(
  "atlas.config.json",
  `${JSON.stringify(
    {
      apps: [
        { name: "api", entry: "src/app.module.ts#AppModule" },
        {
          name: "worker",
          entry: "src/worker/worker.module.ts#WorkerModule",
          profiles: [{ name: "default" }, { name: "light", env: { WORKER_KIND: "light" } }],
        },
      ],
      layers: { domain: "src/modules/*", integration: "src/integrations/*", shared: "src/shared/*" },
      rules: {
        "layer-imports": ["error", { allow: { domain: ["shared"], integration: ["domain", "shared"] } }],
        "class-injects": ["error", { from: "*Controller", forbid: ["*Repository"] }],
        "routes-guarded": "error",
      },
    },
    null,
    2,
  )}\n`,
);

// What was generated, for scripts that plant defects or set tasks in it.
const workerLight = workerDomains.filter((_, index) => index % 2 === 0);
const workerHeavy = workerDomains.filter((_, index) => index % 2 === 1);
write(
  "generated.json",
  `${JSON.stringify({ modules: count, domains, integrations, shared: SHARED, dependencies: Object.fromEntries(dependencies), workerLight, workerHeavy }, null, 2)}\n`,
);

rmSync(target, { recursive: true, force: true });
for (const [file, content] of files) {
  const full = join(target, file);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}
console.log(`${files.size} files, ${count} modules (${domains.length} domain, ${integrations.length} integration, ${SHARED.length} shared, 2 roots) in ${target}`);
