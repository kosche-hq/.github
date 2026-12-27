#!/usr/bin/env node
// Prints whether a pull request already tested the files this push put on
// main, and writes `proven=true|false` for .github/workflows/proven-tree.yml.
//
//   GH_TOKEN=... GITHUB_REPOSITORY=... GITHUB_SHA=... GITHUB_REF_NAME=main \
//     node tools/proven-tree.mjs check.yml 'check' ['another job']
//
// It never fails a build: what it cannot read is "false", and everything runs.
import { appendFileSync } from "node:fs";
import { provenTree } from "./proven-tree-lib.mjs";

const {
  GH_TOKEN,
  GITHUB_REPOSITORY,
  GITHUB_SHA,
  GITHUB_REF_NAME,
  GITHUB_OUTPUT,
} = process.env;
const [workflow, ...jobs] = process.argv.slice(2);

async function get(path) {
  const answer = await fetch(`https://api.github.com${path}`, {
    headers: {
      authorization: `Bearer ${GH_TOKEN}`,
      accept: "application/vnd.github+json",
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (!answer.ok)
    throw new Error(`GitHub answered ${answer.status} to ${path}`);
  return answer.json();
}

let answer;
try {
  answer = await provenTree({
    get,
    repo: GITHUB_REPOSITORY,
    sha: GITHUB_SHA,
    branch: GITHUB_REF_NAME,
    workflow,
    jobs: jobs.filter((job) => job.trim() !== ""),
  });
} catch (error) {
  answer = { proven: false, why: error.message };
}
console.log(
  answer.proven
    ? `Not tested again. ${answer.why}`
    : `Everything runs: ${answer.why}`,
);
if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, `proven=${answer.proven}\n`);
