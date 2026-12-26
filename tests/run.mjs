import { build } from "esbuild";

// Bundle the TypeScript tests in memory; node:test provides assertions and reporting.
const result = await build({
  entryPoints: ["tests/core.test.ts", "tests/rendering.test.ts", "tests/impedanceStudy.test.ts", "tests/accuracy.test.ts", "tests/editing.test.ts", "tests/nameplate.test.ts", "tests/shortCircuit.test.ts", "tests/report.test.ts", "tests/symbols.test.ts", "tests/loads.test.ts"],
  outdir: ".test-build",
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
  loader: { ".txt": "text" },
});
for (const file of result.outputFiles) {
  await import("data:text/javascript;base64," + Buffer.from(file.text).toString("base64"));
}
