import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { claude, fakeHome } from './helpers/home.mjs';
import * as recall from '../src/recall.mjs';
import { sourceRoots } from '../src/shared/paths.mjs';

delete process.env.CLAUDE_CODE_SESSION_ID;
delete process.env.CODEX_THREAD_ID;

const project = (slug, id) => `.claude/projects/${slug}/${id}.jsonl`;
const handles = result => result.hits.map(hit => hit.id);

function withHome(t) {
  const home = fakeHome().activate();
  t.after(() => home.cleanup());
  return home;
}

test('terms spread across different turns still find the conversation', async t => {
  const home = withHome(t);
  home.jsonl(project('-work-shop', 'aaaa-1'), [
    claude.user('The stripe webhook keeps timing out', 1, { cwd: '/work/shop' }),
    claude.assistant('Raised the handler timeout.', 2),
    claude.user('Also add retries with exponential backoff', 3, { cwd: '/work/shop' }),
    claude.assistant('Done.', 4),
  ]);
  home.jsonl(project('-work-other', 'bbbb-2'), [claude.user('Unrelated stripe invoice question', 1), claude.assistant('Sure.', 2)]);
  const result = await recall.search('stripe webhook backoff retries');
  assert.deepEqual(handles(result), ['aaaa-1', 'bbbb-2']);
  assert.deepEqual(result.hits[0].missing, []);
});

test('the calling session is excluded and recall requests rank below their target', async t => {
  const home = withHome(t);
  home.jsonl(project('-work-cloud', 'target-1'), [
    claude.user('Can we get AWS Bedrock credits for the startup program?', 1),
    claude.assistant('Apply through Activate; Bedrock credits come with it.', 2),
  ]);
  home.jsonl(project('-work-cloud', 'asker-2'), [
    claude.user('Find the conversation about AWS Bedrock credits', 1),
    claude.assistant([claude.toolUse('r1', 'Bash', { command: 'node scripts/recall.mjs search -- AWS Bedrock credits' })], 2),
    claude.toolResult('r1', 'target-1 Can we get AWS Bedrock credits', 3),
  ]);
  home.jsonl(project('-work-cloud', 'current-3'), [claude.user('Where were the AWS Bedrock credits discussed?', 1)]);
  process.env.CLAUDE_CODE_SESSION_ID = 'current-3';
  t.after(() => delete process.env.CLAUDE_CODE_SESSION_ID);
  const result = await recall.search('AWS Bedrock credits');
  assert.deepEqual(handles(result), ['target-1', 'asker-2']);
});

test('subagent work folds into its root conversation', async t => {
  const home = withHome(t);
  home.jsonl(project('-work-app', 'root-1'), [claude.user('Audit the auth flow', 1), claude.assistant('Spawning a reviewer.', 2)]);
  home.jsonl('.claude/projects/-work-app/root-1/subagents/agent-a1.jsonl', [
    claude.user('Check token refresh in oauthClient.ts', 3),
    claude.assistant('The refresh token is never rotated.', 4),
  ]);
  home.file('.claude/projects/-work-app/root-1/subagents/agent-a1.meta.json', JSON.stringify({ agentType: 'reviewer', description: 'Review token refresh' }));
  const result = await recall.search('refresh token rotated');
  assert.equal(result.hits.length, 1);
  assert.equal(result.hits[0].id, 'root-1');
  assert.equal(result.hits[0].matches[0].subagent, 'Review token refresh');
  const shown = await recall.show('root-1');
  assert.deepEqual(shown.subagents.map(s => s.id), ['root-1:agent-a1']);
});

test('tool calls, file names and error output are searchable', async t => {
  const home = withHome(t);
  home.jsonl(project('-work-api', 'tools-1'), [
    claude.user('Run the tests', 1),
    claude.assistant([claude.toolUse('t1', 'Bash', { command: 'pnpm vitest run src/billing/invoice.test.ts' })], 2),
    claude.toolResult('t1', 'FAIL TypeError: Cannot read properties of undefined (reading totalCents)', 3),
    claude.assistant('Fixed it.', 4),
  ]);
  assert.deepEqual(handles(await recall.search('invoice.test.ts')), ['tools-1']);
  assert.deepEqual(handles(await recall.search('totalCents')), ['tools-1']);
});

test('titles from the desktop app and /rename win over the first prompt', async t => {
  const home = withHome(t);
  home.jsonl(project('-work-x', 'named-1'), [claude.user('hello there', 1), claude.assistant('Hi.', 2)]);
  home.jsonl(project('-work-x', 'renamed-2'), [claude.user('hi again', 1), claude.title('Quarterly roadmap', 'renamed-2')]);
  const labels = path.relative(home.home, sourceRoots().claudeDesktopSessions);
  home.file(path.join(labels, 'acct/org/local_1.json'), JSON.stringify({ cliSessionId: 'named-1', title: 'Harbor bundle tracker', titleSource: 'generated', isArchived: true }));
  const result = await recall.search('harbor bundle tracker');
  assert.equal(result.hits[0].title, 'Harbor bundle tracker');
  assert.equal(result.hits[0].archived, true);
  assert.equal((await recall.show('renamed-2')).session.title, 'Quarterly roadmap');
});

test('a desktop title follows its file, and survives a moment when the file cannot be read', async t => {
  const home = withHome(t);
  home.jsonl(project('-work-x', 'named-1'), [claude.user('hello there', 1), claude.assistant('Hi.', 2)]);
  const folder = path.join(path.relative(home.home, sourceRoots().claudeDesktopSessions), 'acct/org');
  const entry = title => JSON.stringify({ cliSessionId: 'named-1', title, isArchived: true });
  // Size and time stay equal between the broken and repaired file, so only a retry finds the repair.
  const write = (name, content) => fs.utimesSync(home.file(path.join(folder, name), content), 1_700_000_000, 1_700_000_000);
  const label = async () => {
    await recall.sync();
    const { session } = await recall.show('named-1', { sync: 'never' });
    return [session.title, session.archived];
  };
  write('local_1.json', entry('Harbor'));
  assert.deepEqual(await label(), ['Harbor', true]);
  write('local_1.json', entry('Harbor bundles'));
  assert.deepEqual(await label(), ['Harbor bundles', true]);
  // Same size and time: the file counts as unchanged and is not read again.
  write('local_1.json', entry('Unread bundles'));
  assert.deepEqual(await label(), ['Harbor bundles', true]);

  const repaired = entry('Lighthouse');
  write('local_1.json', '{'.padEnd(repaired.length));
  assert.deepEqual(await label(), ['Harbor bundles', true]);
  write('local_1.json', repaired);
  assert.deepEqual(await label(), ['Lighthouse', true]);

  // A file never read before gives no hint whose title it holds, so none is dropped.
  fs.rmSync(path.join(home.home, folder, 'local_1.json'));
  write('local_2.json', '{');
  assert.deepEqual(await label(), ['Lighthouse', true]);
  fs.rmSync(path.join(home.home, folder, 'local_2.json'));
  assert.deepEqual(await label(), ['hello there', false]);
});

test('the current project is a boost, not a filter', async t => {
  const home = withHome(t);
  const here = path.join(home.root, 'work', 'atlas-app');
  home.jsonl(project('-elsewhere', 'far-1'), [claude.user('tile cache eviction policy north', 1, { cwd: '/elsewhere/tiles' })]);
  home.jsonl(project('-map', 'near-2'), [claude.user('tile cache eviction policy south', 1, { cwd: here })]);
  const result = await recall.search('tile cache eviction', { cwd: here });
  assert.deepEqual(handles(result), ['near-2', 'far-1']);
  const scoped = await recall.search('tile cache eviction', { project: 'tiles' });
  assert.deepEqual(handles(scoped), ['far-1']);
});

test('read pages through every message exactly once, and --out writes them all', async t => {
  const home = withHome(t);
  const records = [];
  for (let i = 0; i < 60; i += 1) {
    records.push(claude.user(`question ${i} ${'x'.repeat(900)}`, i), claude.assistant(`answer ${i} ${'y'.repeat(900)}`, i));
  }
  home.jsonl(project('-work-long', 'long-1'), records);
  const seen = [];
  let from = 0;
  for (let pages = 0; from !== null && pages < 50; pages += 1) {
    const page = await recall.read('long-1', { from, maxChars: 8000 });
    seen.push(...page.messages.map(m => m.seq));
    from = page.nextFrom;
  }
  assert.deepEqual(seen, Array.from({ length: 120 }, (_, i) => i));
  const out = path.join(home.root, 'export.md');
  const exported = await recall.read('long-1', { out });
  assert.equal(exported.export.messages, 120);
  assert.match(fs.readFileSync(out, 'utf8'), /answer 59/);
  const tail = await recall.read('long-1', { last: 2 });
  assert.deepEqual(tail.messages.map(m => m.seq), [118, 119]);
  const grep = await recall.read('long-1', { grep: 'question 42', context: 0 });
  assert.deepEqual(grep.grepHits, [84]);
});

test('sessions resolve by handle, native id, prefix and provider:id', async t => {
  const home = withHome(t);
  home.jsonl(project('-w', '7f3c9e21-aaaa'), [claude.user('ids test', 1)]);
  const { hits: [hit] } = await recall.search('ids test');
  for (const ref of [hit.handle, '7f3c9e21-aaaa', '7f3c9e', 'claude:7f3c9e21-aaaa']) {
    assert.equal((await recall.show(ref)).session.id, '7f3c9e21-aaaa', ref);
  }
  await assert.rejects(recall.show('nope-nope'), /No session matches/);
});

test('appended messages are indexed incrementally', async t => {
  const home = withHome(t);
  const file = project('-w', 'grow-1');
  home.jsonl(file, [claude.user('first topic zeppelin', 1)]);
  assert.deepEqual(handles(await recall.search('zeppelin')), ['grow-1']);
  home.append(file, [claude.user('second topic walrus', 2)]);
  const synced = await recall.sync();
  assert.equal(synced.appended, 1);
  assert.deepEqual(handles(await recall.search('walrus', { sync: 'never' })), ['grow-1']);
  assert.equal((await recall.show('grow-1')).session.messages, 2);
});

test('a session copied to a second folder follows the newest copy and survives deleting either', async t => {
  const home = withHome(t);
  const first = home.jsonl(project('-old-place', 'moved-1'), [claude.user('ocelot migration plan', 1)]);
  await recall.sync();
  const later = new Date(Date.now() + 60_000);
  const copy = home.jsonl(project('-new-place', 'moved-1'), [claude.user('ocelot migration plan', 1), claude.user('giraffe follow up', 2)]);
  fs.utimesSync(copy, later, later);
  await recall.sync();
  assert.deepEqual(handles(await recall.search('giraffe', { sync: 'never' })), ['moved-1']);
  fs.rmSync(copy);
  await recall.sync();
  assert.deepEqual(handles(await recall.search('ocelot', { sync: 'never' })), ['moved-1']);
  fs.rmSync(first);
  await recall.sync();
  assert.deepEqual(handles(await recall.search('ocelot', { sync: 'never' })), []);
});

test('read handles out-of-range pages and shows output matches', async t => {
  const home = withHome(t);
  home.jsonl(project('-w', 'edge-1'), [
    claude.user('start the server', 1),
    claude.assistant([claude.toolUse('s1', 'Bash', { command: 'npm start' })], 2),
    claude.toolResult('s1', 'Error: listen EADDRINUSE :::3000', 3),
  ]);
  const { hits: [hit] } = await recall.search('EADDRINUSE');
  const page = await recall.read('edge-1', { at: hit.matches[0].seq });
  assert.ok(page.messages.some(m => m.text.includes('EADDRINUSE')));
  assert.equal((await recall.read('edge-1', { grep: 'EADDRINUSE' })).grepHits.length, 1);
  assert.equal((await recall.read('edge-1', { from: 999 })).messages.length, 0);
  assert.equal((await recall.read('edge-1', { last: 0 })).messages.length, 0);
});

test('a Claude transcript names where it ran', async t => {
  const home = withHome(t);
  home.jsonl(project('-work-ide', 'ide-1'), [claude.user('Rename the pelican module', 1, { entrypoint: 'claude-vscode' }), claude.assistant('Renamed.', 2)]);
  home.jsonl(project('-work-cli', 'cli-2'), [claude.user('Rename the heron module', 1), claude.assistant('Renamed.', 2)]);
  assert.equal((await recall.show('ide-1')).session.origin, 'ide');
  assert.equal((await recall.show('cli-2')).session.origin, 'cli');
});

test('copies with the same modified time keep one owner across syncs', async t => {
  const home = withHome(t);
  const records = [claude.user('Rotate the stripe webhook secret', 1), claude.assistant('Rotated.', 2)];
  for (const slug of ['-work-a', '-work-b']) fs.utimesSync(home.jsonl(project(slug, 'twin-1'), records), 1_700_000_000, 1_700_000_000);
  await recall.sync();
  const again = await recall.sync();
  assert.deepEqual([again.indexed, again.appended], [0, 0]);
  assert.deepEqual(handles(await recall.search('stripe webhook secret', { sync: 'never' })), ['twin-1']);
});
