import assert from "node:assert/strict";
import { test } from "node:test";
import { provenTree } from "./proven-tree-lib.mjs";

const repo = "kosche-hq/example";
const at = `/repos/${repo}`;

/** A merge whose files #7 tested, green. Each test breaks one thing. */
const facts = () => ({
  pushed: { parents: [{ sha: "before" }], commit: { tree: { sha: "files" } } },
  pulls: [
    {
      number: 7,
      merged_at: "2026-12-26T20:00:00Z",
      merge_commit_sha: "merge",
      base: { ref: "main" },
      head: { sha: "head", ref: "work", repo: { full_name: repo } },
    },
  ],
  tested: { commit: { tree: { sha: "files" } } },
  compare: { behind_by: 0 },
  events: [{ event: "merged" }],
  branched: [{ number: 7 }],
  runs: [
    {
      id: 1,
      run_number: 3,
      status: "completed",
      conclusion: "success",
      html_url: "the run",
      head_branch: "work",
      head_repository: { full_name: repo },
    },
  ],
  jobs: [{ name: "check", conclusion: "success" }],
});

function ask(change = () => {}, jobs = ["check"]) {
  const f = facts();
  change(f);
  const answers = {
    [`${at}/commits/merge`]: f.pushed,
    [`${at}/commits/merge/pulls`]: f.pulls,
    [`${at}/commits/head`]: f.tested,
    [`${at}/compare/before...head`]: f.compare,
    [`${at}/issues/7/events?per_page=100`]: f.events,
    [`${at}/pulls?state=all&head=kosche-hq%3Awork&per_page=100`]: f.branched,
    [`${at}/actions/workflows/check.yml/runs?head_sha=head&event=pull_request&per_page=100`]: {
      workflow_runs: f.runs,
      total_count: f.runCount ?? f.runs.length,
    },
    [`${at}/actions/runs/1/jobs?filter=latest&per_page=100`]: {
      jobs: f.jobs,
      total_count: f.jobCount ?? f.jobs.length,
    },
  };
  const get = async (path) => {
    if (answers[path] === undefined) throw new Error(`unexpected question: ${path}`);
    return answers[path];
  };
  return provenTree({
    get,
    repo,
    sha: "merge",
    branch: "main",
    workflow: "check.yml",
    jobs,
  });
}

test("the same files, tested green by the pull request, are proven", async () => {
  assert.deepEqual(await ask(), {
    proven: true,
    why: "#7 tested the same files: the run",
  });
});

const doubts = {
  "a push that is no pull request": (f) => (f.pulls = []),
  "a merge into another branch": (f) => (f.pulls[0].base.ref = "release"),
  "a merge commit with two parents": (f) => f.pushed.parents.push({ sha: "other" }),
  "a fork": (f) => (f.pulls[0].head.repo.full_name = "someone/example"),
  "a fork that is gone": (f) => (f.pulls[0].head.repo = null),
  "other files on main": (f) => (f.tested.commit.tree.sha = "other"),
  "a head that lacked a commit of main": (f) => (f.compare.behind_by = 1),
  "a pull request that changed its base": (f) => f.events.push({ event: "base_ref_changed" }),
  "more events than were read": (f) =>
    (f.events = Array.from({ length: 100 }, () => ({ event: "labeled" }))),
  "a second pull request of the same branch into another one": (f) =>
    f.branched.push({ number: 8 }),
  "a branch whose one pull request is another": (f) => (f.branched = [{ number: 8 }]),
  "no run on the head": (f) => (f.runs = []),
  "a run of another branch on the same head": (f) => (f.runs[0].head_branch = "other"),
  "a run of a fork's branch by the same name": (f) =>
    (f.runs[0].head_repository.full_name = "someone/example"),
  "more runs than were read": (f) => (f.runCount = 101),
  "a red run": (f) => (f.runs[0].conclusion = "failure"),
  "a run still going": (f) => Object.assign(f.runs[0], { status: "in_progress", conclusion: null }),
  "a newer run that was cancelled": (f) =>
    f.runs.push({
      ...f.runs[0],
      id: 2,
      run_number: 4,
      conclusion: "cancelled",
    }),
  "a job the run skipped": (f) => (f.jobs[0].conclusion = "skipped"),
  "a job the run does not have": (f) => (f.jobs = [{ name: "lint", conclusion: "success" }]),
  "more jobs than were read": (f) => (f.jobCount = 101),
  "one red leg of a job by that name": (f) => f.jobs.push({ name: "check", conclusion: "failure" }),
};
for (const [what, change] of Object.entries(doubts)) {
  test(`main is tested again after ${what}`, async () => {
    assert.equal((await ask(change)).proven, false);
  });
}

test("naming no job proves nothing", async () => {
  assert.equal((await ask(undefined, [])).proven, false);
});
