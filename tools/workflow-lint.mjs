#!/usr/bin/env node
// Fail when a workflow lets renovate's or dependabot's code onto a
// self-hosted runner other than kosche-ci-ephemeral (the rule and how it is
// proved: tools/workflow-lint-lib.mjs).
//
//   node tools/workflow-lint.mjs [<repository root>]    # default: .
//
// Reads every .yml and .yaml in <root>/.github/workflows with tools/yaml.mjs,
// so it needs nothing but Node (the kosche-ci-ephemeral pod has no Ruby, and
// this repository has no dependencies).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { lintWorkflow } from "./workflow-lint-lib.mjs";
import { parseYaml } from "./yaml.mjs";

const root = process.argv[2] ?? ".";

function read(path) {
  try {
    return parseYaml(readFileSync(path, "utf8"));
  } catch (error) {
    console.error(`${path}: cannot read it as YAML (${error.message})`);
    process.exit(1);
  }
}

// A local reusable workflow, by its path from the root; only one under
// .github/workflows, where GitHub looks for it.
function load(rel) {
  if (!/^\.github\/workflows\/[\w.-]+\.ya?ml$/.test(rel)) return null;
  const path = join(root, rel);
  return existsSync(path) ? read(path) : null;
}
const dir = join(root, ".github", "workflows");
const files = existsSync(dir)
  ? readdirSync(dir)
      .filter((f) => /\.ya?ml$/.test(f))
      .sort()
  : [];

let failed = 0;
for (const file of files) {
  const path = join(dir, file);
  const workflow = read(path);
  const on = workflow?.on;
  for (const problem of lintWorkflow(workflow, on, load)) {
    console.error(`${path}: ${problem}`);
    failed++;
  }
}
if (failed > 0) {
  console.error(
    `${failed} way(s) for a bot's code onto a self-hosted runner. A bot's job runs on GitHub's hosted runners or on kosche-ci-ephemeral (tools/workflow-lint-lib.mjs).`,
  );
  process.exit(1);
}
console.log(`workflow lint: ${files.length} workflow(s), no bot on a self-hosted runner`);
