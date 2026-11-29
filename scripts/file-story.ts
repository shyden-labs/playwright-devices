/**
 * Files one story the way every project does (issue shyden-labs/repo-template#20; Shyden 2026-10-16:
 * "the whole procedure"; docs/project-board.md, "Filing a ticket"):
 *
 *   node scripts/file-story.ts <board-node-id> "<board title>" <story.json>
 *
 * story.json: { "repo": "owner/name", "title", "body", "estimate", "priority",
 * "status"? (Todo), "blockedBy"? ([]), "parent"? (null) }.
 *
 * Before anything is written it checks the story (an Estimate on the scale, a
 * Priority P0 to P5, the form's five sections, no closing keyword), resolves
 * the board by node id and asserts its title, finds its fields, and refuses a
 * title already open. Then it files the issue, adds it to the board, sets
 * Estimate, Priority and Status, adds each Blocked-by link and the parent,
 * and reads every one back, failing by name on any that did not take.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { assertTitle } from './board-progress.ts';
import { runIfEntry } from './cli.ts';
import { trustedBin } from './trusted-bin.ts';

export interface Story {
  repo: string;
  title: string;
  body: string;
  estimate: number;
  priority: string;
  status: string;
  /** Issue numbers in this story's repository, or `<owner>/<name>#<number>` in another (issue shyden-labs/playwright-devices#98). */
  blockedBy: (number | string)[];
  parent: number | null;
}

interface Field {
  id: string;
  name: string;
  dataType: string;
  options?: { id: string; name: string }[];
}

const ESTIMATES = new Set([1, 2, 3, 5, 8, 13]);
const PRIORITIES = new Set(['P0', 'P1', 'P2', 'P3', 'P4', 'P5']);
const SECTIONS = ['Story', 'Context', 'Acceptance criteria', 'Announce', 'Definition of done'];
/** GitHub closes an issue when one of these stands right before its number, even negated. */
const CLOSING = /\b((?:close|closes|closed|fix|fixes|fixed|resolve|resolves|resolved)\s+#(\d+))/i;

function fail(message: string): never {
  throw new Error(`file-story: ${message}`);
}

const isNumber = (value: unknown): value is number => Number.isInteger(value) && (value as number) > 0;

const OTHER_REPO_ISSUE = /^([^/\s#]+\/[^/\s#]+)#([1-9]\d*)$/;
const isBlocker = (value: unknown): value is number | string =>
  isNumber(value) || (typeof value === 'string' && OTHER_REPO_ISSUE.test(value));

interface Blocker {
  repo: string;
  number: number;
}

/** A blocker entry as the repository and number it names; a bare number is in the story's own repository. */
function blockerOf(repo: string, entry: number | string): Blocker {
  if (typeof entry === 'number') return { repo, number: entry };
  const [, other, number] = OTHER_REPO_ISSUE.exec(entry) as RegExpExecArray & [string, string, string];
  return { repo: other, number: Number(number) };
}

/** The blockers as the read-back prints them, in a stable order: `#N` in this repository, `owner/name#N` elsewhere. */
function blockerList(repo: string, blockers: Blocker[]): string {
  const ownFirst = (b: Blocker) => (b.repo === repo ? '' : b.repo);
  const sorted = [...blockers].sort((a, b) => ownFirst(a).localeCompare(ownFirst(b)) || a.number - b.number);
  if (sorted.length === 0) return 'nothing';
  return sorted.map((b) => (b.repo === repo ? `#${b.number}` : `${b.repo}#${b.number}`)).join(', ');
}

/** The story file, checked before anything is written. */
export function parseStory(text: string): Story {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return fail('the story is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return fail('the story is not a JSON object');
  const s = raw as Record<string, unknown>;
  if (typeof s.repo !== 'string' || !/^[^/\s]+\/[^/\s]+$/.test(s.repo)) fail('repo must be <owner>/<name>');
  if (typeof s.title !== 'string' || s.title.trim() === '') fail('the title is empty');
  if (!ESTIMATES.has(s.estimate as number)) {
    fail(`estimate ${String(s.estimate)} is not 1, 2, 3, 5, 8 or 13 (larger is an epic: split it)`);
  }
  if (!PRIORITIES.has(s.priority as string)) fail(`priority ${String(s.priority)} is not P0 to P5`);
  const status = s.status ?? 'Todo';
  if (typeof status !== 'string') fail('status must be the name of a Status option');
  const rawBlockedBy: unknown = s.blockedBy ?? [];
  if (!Array.isArray(rawBlockedBy)) fail('blockedBy must list issue numbers');
  const blockedBy: unknown[] = rawBlockedBy;
  for (const entry of blockedBy) {
    if (!isBlocker(entry)) fail(`blockedBy entry ${JSON.stringify(entry)} is not an issue number or <owner>/<name>#<number>`);
  }
  const parent = s.parent ?? null;
  if (parent !== null && !isNumber(parent)) fail('parent must be an issue number');
  const body = s.body ?? '';
  if (typeof body !== 'string') fail('body must be text');
  for (const section of SECTIONS) {
    if (!body.includes(`## ${section}`)) fail(`the body has no "## ${section}" section`);
  }
  const closing = CLOSING.exec(body);
  if (closing !== null) {
    // CLOSING's two groups are not optional: a match holds both.
    const [, words, number] = closing as RegExpExecArray & [string, string, string];
    fail(`the body would close #${number} on merge ("${words}"); write "Refs #${number}"`);
  }
  return {
    repo: s.repo,
    title: s.title,
    body,
    estimate: s.estimate as number,
    priority: s.priority as string,
    status,
    blockedBy: blockedBy as (number | string)[],
    parent,
  };
}

const option = (field: Field, name: string) => field.options?.find((o) => o.name === name);

/** The board's Estimate, Priority and Status fields, and the options this story sets. */
export function boardFields(fields: Field[], story: Story) {
  const named = (name: string, dataType: string) => fields.find((f) => f.name === name && f.dataType === dataType);
  const estimate = named('Estimate', 'NUMBER') ?? fail('the board has no Number field "Estimate"; run scripts/board-setup.ts');
  const priority =
    named('Priority', 'SINGLE_SELECT') ?? fail('the board has no single-select field "Priority"; run scripts/board-setup.ts');
  const status = named('Status', 'SINGLE_SELECT') ?? fail('the board has no single-select field "Status"');
  const statusOption =
    option(status, story.status) ??
    fail(`the board's Status has no option "${story.status}" (it has ${(status.options ?? []).map((o) => o.name).join(', ')})`);
  return {
    estimate: estimate.id,
    priority: { field: priority.id, option: (option(priority, story.priority) as { id: string }).id },
    status: { field: status.id, option: statusOption.id },
  };
}

const gh = (args: string[]): unknown => JSON.parse(execFileSync(trustedBin('gh'), args, { encoding: 'utf8' }));

const READ_BOARD = `query($id: ID!) { node(id: $id) { ... on ProjectV2 { title
  fields(first: 50) { nodes { ... on ProjectV2FieldCommon { id name dataType }
    ... on ProjectV2SingleSelectField { options { id name } } } } } } }`;
const ADD = `mutation($project: ID!, $content: ID!) {
  addProjectV2ItemById(input: { projectId: $project, contentId: $content }) { item { id } } }`;
const SET_NUMBER = `mutation($project: ID!, $item: ID!, $field: ID!, $number: Float!) {
  updateProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field, value: { number: $number } }) { clientMutationId } }`;
const SET_OPTION = `mutation($project: ID!, $item: ID!, $field: ID!, $option: String!) {
  updateProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field, value: { singleSelectOptionId: $option } }) { clientMutationId } }`;
// Read through the repository, not the item's node id: the GitHub App router
// runs a graphql call as a project's App only when its fields name that
// project's board or repository, and a PVTI_ item id names neither (issue shyden-labs/repo-template#96).
const READ_CARDS = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { issue(number: $number) { projectItems(first: 50) { nodes { project { id title }
  estimate: fieldValueByName(name: "Estimate") { ... on ProjectV2ItemFieldNumberValue { number } }
  priority: fieldValueByName(name: "Priority") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
  status: fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } } } } } } }`;

interface Card {
  project: { id: string; title: string };
  estimate: { number: number } | null;
  priority: { name: string } | null;
  status: { name: string } | null;
}

export function main(args: string[]): number {
  const [id, title, file, ...rest] = args;
  if (id === undefined || title === undefined || file === undefined || rest.length > 0) {
    throw new Error('usage: node scripts/file-story.ts <board-node-id> "<board title>" <story.json>');
  }
  const story = parseStory(readFileSync(file, 'utf8'));
  const board = (
    gh(['api', 'graphql', '-f', `query=${READ_BOARD}`, '-f', `id=${id}`]) as {
      data: { node: { title: string; fields: { nodes: Field[] } } };
    }
  ).data.node;
  assertTitle(board.title, title);
  const fields = boardFields(board.fields.nodes, story);
  const open = gh([
    'issue',
    'list',
    '-R',
    story.repo,
    '--state',
    'open',
    '--search',
    `${story.title} in:title`,
    '--limit',
    '100',
    '--json',
    'number,title',
  ]) as { number: number; title: string }[];
  const same = open.find((i) => i.title.trim().toLowerCase() === story.title.trim().toLowerCase());
  if (same !== undefined) fail(`#${same.number} "${same.title}" is already open; add to it instead`);

  const issue = gh(['api', '-X', 'POST', `repos/${story.repo}/issues`, '-f', `title=${story.title}`, '-f', `body=${story.body}`]) as {
    number: number;
    id: number;
    node_id: string;
  };
  const ref = `${story.repo}#${issue.number}`;
  process.stdout.write(`file-story: filed ${ref} "${story.title}"\n`);
  const item = (
    gh(['api', 'graphql', '-f', `query=${ADD}`, '-f', `project=${id}`, '-f', `content=${issue.node_id}`]) as {
      data: { addProjectV2ItemById: { item: { id: string } } };
    }
  ).data.addProjectV2ItemById.item.id;
  const on = ['-f', `project=${id}`, '-f', `item=${item}`];
  gh(['api', 'graphql', '-f', `query=${SET_NUMBER}`, ...on, '-f', `field=${fields.estimate}`, '-F', `number=${story.estimate}`]);
  for (const f of [fields.priority, fields.status]) {
    gh(['api', 'graphql', '-f', `query=${SET_OPTION}`, ...on, '-f', `field=${f.field}`, '-f', `option=${f.option}`]);
  }
  const wanted = story.blockedBy.map((entry) => blockerOf(story.repo, entry));
  for (const blocker of wanted) {
    const blockerId = (gh(['api', `repos/${blocker.repo}/issues/${blocker.number}`]) as { id: number }).id;
    gh(['api', '-X', 'POST', `repos/${story.repo}/issues/${issue.number}/dependencies/blocked_by`, '-F', `issue_id=${blockerId}`]);
  }
  if (story.parent !== null) {
    gh(['api', '-X', 'POST', `repos/${story.repo}/issues/${story.parent}/sub_issues`, '-F', `sub_issue_id=${issue.id}`]);
  }

  const [owner, name] = story.repo.split('/') as [string, string];
  const cards = (
    gh(['api', 'graphql', '-f', `query=${READ_CARDS}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${issue.number}`]) as {
      data: { repository: { issue: { projectItems: { nodes: Card[] } } } };
    }
  ).data.repository.issue.projectItems.nodes;
  const back = cards.find((card) => card.project.id === id) ?? fail(`${ref} was filed, but it has no card on ${title} (${id})`);
  const blockers = (
    gh(['api', `repos/${story.repo}/issues/${issue.number}/dependencies/blocked_by`]) as { number: number; repository_url: string }[]
  ).map((b) => ({ repo: b.repository_url.replace(/^https:\/\/api\.github\.com\/repos\//, ''), number: b.number }));
  // The parent is read back only when the story set one.
  const readParent = (wanted: number) => {
    const got = (gh(['api', `repos/${story.repo}/issues/${issue.number}/parent`]) as { number: number }).number;
    return { parent: got, problem: got === wanted ? '' : `parent read back as #${got}, not #${wanted}` };
  };
  const { parent, problem: parentProblem } = story.parent === null ? { parent: null, problem: '' } : readParent(story.parent);
  const problems = [
    back.project.title === title ? '' : `the item read back on ${back.project.title}, not ${title}`,
    back.estimate?.number === story.estimate ? '' : `Estimate read back as ${back.estimate?.number ?? 'none'}, not ${story.estimate}`,
    back.priority?.name === story.priority ? '' : `Priority read back as ${back.priority?.name ?? 'none'}, not ${story.priority}`,
    back.status?.name === story.status ? '' : `Status read back as ${back.status?.name ?? 'none'}, not ${story.status}`,
    blockerList(story.repo, blockers) === blockerList(story.repo, wanted)
      ? ''
      : `blocked by read back as ${blockerList(story.repo, blockers)}, not ${blockerList(story.repo, wanted)}`,
    parentProblem,
  ].filter((p) => p !== '');
  if (problems.length > 0) fail(`${ref} was filed, but ${problems.join('; ')}`);
  const parentLabel = parent === null ? 'none' : `#${parent}`;
  process.stdout.write(
    `file-story: read back: board ${back.project.title}, Estimate ${story.estimate}, Priority ${story.priority}, ` +
      `Status ${story.status}, blocked by ${blockerList(story.repo, blockers)}, parent ${parentLabel}\n`,
  );
  return 0;
}

await runIfEntry(import.meta.url, main);
