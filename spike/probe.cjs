// M0: prova de viabilidade. Rodar a partir da raiz de um projeto NestJS:
//   TS_NODE_TRANSPILE_ONLY=1 node -r ts-node/register -r tsconfig-paths/register <caminho>/probe.cjs
// Só leitura: carrega o AppModule em modo preview (sem instanciar providers) e resume o grafo.
const { createRequire } = require("module");
const path = require("path");

const cwd = process.cwd();
const req = createRequire(path.join(cwd, "package.json"));

(async () => {
  const { NestFactory } = req("@nestjs/core");
  const { SerializedGraph } = req("@nestjs/core/inspector/serialized-graph");
  const { AppModule } = req(path.join(cwd, "src/app.module.ts"));

  const started = Date.now();
  const app = await NestFactory.create(AppModule, {
    snapshot: true,
    preview: true,
    logger: false,
    abortOnError: false,
  });

  let initError = null;
  try {
    await app.init();
  } catch (e) {
    initError = e && e.message;
  }

  const graph = app.get(SerializedGraph).toJSON();
  const nodes = Object.values(graph.nodes || {});
  const edges = Object.values(graph.edges || {});
  const entrypoints = Object.values(graph.entrypoints || {}).flat();

  const byType = {};
  for (const n of nodes) {
    const t = n.metadata.type + (n.metadata.internal ? " (interno)" : "");
    byType[t] = (byType[t] || 0) + 1;
  }
  const edgeKinds = {};
  for (const e of edges) {
    const k = e.metadata.type;
    edgeKinds[k] = (edgeKinds[k] || 0) + 1;
  }

  const userModules = nodes.filter((n) => n.metadata.type === "module" && !n.metadata.internal);
  const out = {
    ms: Date.now() - started,
    initError,
    status: graph.status,
    nodesByType: byType,
    edgesByType: edgeKinds,
    modules: userModules.map((n) => n.label),
    entrypointCount: entrypoints.length,
    entrypointSample: entrypoints.slice(0, 6).map((e) => ({
      type: e.type,
      handler: `${e.className}.${e.methodName}`,
      meta: e.metadata,
    })),
    providerSample: nodes
      .filter((n) => n.metadata.type === "provider" && !n.metadata.internal)
      .slice(0, 5)
      .map((n) => ({
        label: n.label,
        module: n.metadata.sourceModuleName,
        exported: n.metadata.exported,
        enhancers: n.metadata.enhancers,
      })),
    edgeSample: edges.slice(0, 4),
    extrasKeys: Object.keys(graph.extras || {}),
    orphanedEnhancers: (graph.extras && graph.extras.orphanedEnhancers) || [],
  };
  console.log(JSON.stringify(out, null, 2));
  await app.close().catch(() => {});
  process.exit(0);
})().catch((e) => {
  console.error("SONDA FALHOU:", e && e.stack ? e.stack.split("\n").slice(0, 8).join("\n") : e);
  process.exit(1);
});
