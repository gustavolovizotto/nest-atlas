import { DynamicModule, Inject, Injectable, Module, OnModuleInit } from "@nestjs/common";

export const DATABASE_OPTIONS = "DATABASE_OPTIONS";

/** Stands in for a real connection: it must never be constructed while the app is being mapped. */
@Injectable()
export class ConnectionService implements OnModuleInit {
  constructor(@Inject(DATABASE_OPTIONS) options: { url: string }) {
    throw new Error(`ConnectionService was instantiated (${options.url}): the probe must not do this`);
  }

  onModuleInit(): void {
    throw new Error("onModuleInit ran: the probe must not do this");
  }
}

@Module({})
export class DatabaseModule {
  static forRoot(options: { url: string }): DynamicModule {
    return {
      module: DatabaseModule,
      providers: [{ provide: DATABASE_OPTIONS, useValue: options }, ConnectionService],
      exports: [ConnectionService],
    };
  }
}
