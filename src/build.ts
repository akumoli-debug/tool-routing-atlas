const steps = [
  "src/fetch.ts",
  "src/extract.ts",
  "src/candidates.ts",
  "src/classify.ts",
  "src/render.ts",
];

for (const step of steps) {
  console.log(`\n> bun ${step}`);
  const proc = Bun.spawn(["bun", step], {
    stdout: "inherit",
    stderr: "inherit",
  });
  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    console.error(`${step} failed with exit code ${exitCode}`);
    process.exit(exitCode);
  }
}
