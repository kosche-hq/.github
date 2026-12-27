// Whether a pull request already tested exactly the files a push put on main.
//
// A squash merge writes a new commit, so main's checks run again. When the
// pull request's head already held all of main, the merged tree is the head's
// tree, byte for byte, and its green run is the answer for main too.
//
// Every condition is needed, and anything unread or unexpected is a "no":
// the caller then runs its checks as if this did not exist.

const no = (why) => ({ proven: false, why });

/**
 * @param {object} ask
 * @param {(path: string) => Promise<any>} ask.get reads one GitHub API path, throws when it cannot
 * @param {string} ask.repo owner/name
 * @param {string} ask.sha the commit main now points at
 * @param {string} ask.branch the branch pushed to
 * @param {string} ask.workflow the workflow's file name, e.g. check.yml
 * @param {string[]} ask.jobs the names of the jobs that must have run and passed
 */
export async function provenTree({ get, repo, sha, branch, workflow, jobs }) {
  if (jobs.length === 0) return no("no job was named");
  const at = `/repos/${repo}`;

  const pushed = await get(`${at}/commits/${sha}`);
  if (pushed.parents.length !== 1)
    return no("not a squash merge: the commit has not exactly one parent");

  const merged = (await get(`${at}/commits/${sha}/pulls`)).filter(
    (pull) => pull.merged_at && pull.merge_commit_sha === sha && pull.base.ref === branch,
  );
  if (merged.length !== 1) return no("the commit is not the merge of one pull request");
  const [pull] = merged;
  if (pull.head.repo?.full_name !== repo) return no(`#${pull.number} came from a fork`);
  const head = pull.head.sha;

  const tested = await get(`${at}/commits/${head}`);
  if (tested.commit.tree.sha !== pushed.commit.tree.sha)
    return no(`main's files are not those of #${pull.number}'s head`);

  // The run tested the head merged with main as main was then. Only a head
  // that holds all of main makes that merge the head itself.
  const { behind_by: behind } = await get(`${at}/compare/${pushed.parents[0].sha}...${head}`);
  if (behind !== 0) return no(`#${pull.number}'s head did not hold all of main`);

  // A pull request moved from another base may have been tested merged with that one.
  const events = await get(`${at}/issues/${pull.number}/events?per_page=100`);
  if (events.length >= 100) return no(`#${pull.number} has more events than one page`);
  if (events.some((event) => event.event === "base_ref_changed"))
    return no(`#${pull.number} changed its base`);

  // GitHub forgets which pull request a run was for once that one is merged.
  // So the branch must have had this one only: a second pull request of the
  // same head into another branch tests another merge.
  const branched = await get(
    `${at}/pulls?state=all&head=${encodeURIComponent(`${repo.split("/")[0]}:${pull.head.ref}`)}&per_page=100`,
  );
  if (branched.length !== 1 || branched[0].number !== pull.number)
    return no(`#${pull.number}'s branch had other pull requests too`);

  const { workflow_runs: runs, total_count: runCount } = await get(
    `${at}/actions/workflows/${workflow}/runs?head_sha=${head}&event=pull_request&per_page=100`,
  );
  if (runCount !== runs.length) return no(`#${pull.number}'s head has more runs than one page`);
  const [run] = runs
    .filter((one) => one.head_branch === pull.head.ref && one.head_repository?.full_name === repo)
    .toSorted((a, b) => b.run_number - a.run_number);
  if (!run) return no(`${workflow} never ran on #${pull.number}'s head`);
  if (run.status !== "completed" || run.conclusion !== "success") {
    return no(
      `${workflow}'s last run on #${pull.number}'s head is ${run.conclusion ?? run.status}`,
    );
  }

  // The night's full run on main ended red after this run started: something
  // broke that no change touched, and that green cannot speak against it, for
  // it could not know. A cancelled night said nothing, so the one before it
  // still speaks; a full page of them may hide a red one.
  const { workflow_runs: nights } = await get(
    `${at}/actions/workflows/${workflow}/runs?branch=${encodeURIComponent(branch)}&event=schedule&status=completed&per_page=100`,
  );
  const night = nights.find((one) => !["cancelled", "skipped"].includes(one.conclusion));
  if (!night && nights.length >= 100) return no("no night on the page says anything");
  if (
    night &&
    night.conclusion !== "success" &&
    !(Date.parse(run.run_started_at) > Date.parse(night.updated_at))
  )
    return no(`the last night on ${branch} was red and #${pull.number} was tested before it`);

  // A run is green over a job it skipped, so the jobs answer for themselves.
  const { jobs: ran, total_count: jobCount } = await get(
    `${at}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
  );
  if (jobCount !== ran.length) return no("the run has more jobs than one page");
  for (const name of jobs) {
    const same = ran.filter((job) => job.name === name);
    if (same.length === 0) return no(`the run has no job "${name}"`);
    if (same.some((job) => job.conclusion !== "success"))
      return no(`the job "${name}" did not pass there`);
  }
  return {
    proven: true,
    why: `#${pull.number} tested the same files: ${run.html_url}`,
  };
}
