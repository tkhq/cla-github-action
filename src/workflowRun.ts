import { context } from '@actions/github'
import * as core from '@actions/core'
import { octokit } from './octokit'
import { readLivePullRequest, validateEventRepository } from './livePullRequest'
import { getRequiredBaseRef } from './shared/getInputs'

/** Fork workflow runs can omit pull_requests. Resolve from GitHub's live
 * base-repository PR list, then bind the result to the triggering fork/ref/SHA.
 */
export async function resolveWorkflowRunPullRequest() {
  const repository = `${context.repo.owner}/${context.repo.repo}`
  const repositoryId = validateEventRepository(repository)
  const run = context.payload.workflow_run
  const workflow = context.payload.workflow
  const source = run?.head_repository
  const path = core.getInput('trigger-workflow-path', { required: true })
  if (
    context.eventName !== 'workflow_run' ||
    context.payload.action !== 'requested' ||
    run?.event !== 'pull_request' ||
    run.repository?.id !== repositoryId ||
    workflow?.path !== path ||
    workflow.id !== run.workflow_id ||
    !run.head_branch ||
    !/^[a-f0-9]{40}$/i.test(run.head_sha) ||
    !source?.owner?.login ||
    !source.full_name ||
    !Number.isSafeInteger(source.id) ||
    source.id <= 0 ||
    !Array.isArray(run.pull_requests)
  ) {
    throw new Error(
      'Invalid source workflow or PR head identity for CLA assessment'
    )
  }

  const { data: candidates } = await octokit.rest.pulls.list({
    ...context.repo,
    state: 'open',
    base: getRequiredBaseRef(),
    head: `${source.owner.login}:${run.head_branch}`,
    per_page: 100
  })
  const matches = candidates.filter(
    pr =>
      pr.base.repo.id === repositoryId &&
      pr.head.repo?.id === source.id &&
      pr.head.repo.full_name.toLowerCase() === source.full_name.toLowerCase() &&
      pr.head.ref === run.head_branch &&
      pr.head.sha === run.head_sha &&
      (run.pull_requests.length === 0 ||
        run.pull_requests.some(
          (linked: { number: number }) => linked.number === pr.number
        ))
  )
  if (matches.length === 0) {
    core.info('No open pull request still matches the triggering workflow run.')
    return
  }
  if (matches.length !== 1 || candidates.length === 100) {
    throw new Error(
      'Cannot identify a unique open pull request for the triggering workflow run'
    )
  }
  const number = matches[0]!.number
  const live = await readLivePullRequest(number, repositoryId)
  if (
    live.headSha !== run.head_sha ||
    live.headRepositoryId !== source.id ||
    live.headRef !== run.head_branch
  ) {
    core.info('The pull request changed before assessment.')
    return
  }
  return {
    number,
    live,
    revalidate: () => readLivePullRequest(number, repositoryId, live)
  }
}
