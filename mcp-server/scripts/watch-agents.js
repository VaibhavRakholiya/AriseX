#!/usr/bin/env node
/**
 * Polls FlowBoard and gives every agent with an ongoing task its own
 * Terminal.app window: opens it in the task's repo running
 * `claude "/start-agent <slug>"`, and closes it once the task is finished.
 *
 * Unlike src/daemon.js (headless `claude --background`), sessions here are
 * visible and you can type into them. Run one or the other, not both.
 *
 * "Finished" needs two signals: the board no longer has the task active for
 * the agent, AND Claude's turn has ended (a Stop hook touches an `idle` file).
 * The board alone is too early, because finish_task runs before end_session and the
 * final summary. The hook alone is wrong when Claude stops to ask a question.
 *
 * Usage: npm run watch   (FLOWBOARD_WATCH_POLL_MS overrides the 15s poll)
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { read } from '../src/store.js';
import { hydrateAgent, hydrateTask, agentStatus, pickNextForAgent } from '../src/domain.js';

const POLL_MS = Number(process.env.FLOWBOARD_WATCH_POLL_MS) || 15000;
const STATE_ROOT = path.join(os.tmpdir(), 'flowboard-watch');
const REPO_PATHS_FILE = new URL('./repo-paths.json', import.meta.url);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const quote = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
const log = (...args) => console.log(`[${new Date().toISOString()}]`, ...args);

const warned = new Set();
function warnOnce(message) {
    if (warned.has(message)) return;
    warned.add(message);
    log(message);
}

/** What to do for one agent. `task` is its ongoing task, or null. */
export function nextAction({ session, alive, idle, task }) {
    if (!session) return task ? 'open' : 'none';
    // Same task: working, waiting on the user, or closed by the user. Never reopen it.
    if (task?.id === session.taskId) return 'none';
    if (!alive || idle) return 'close';
    // /start-agent carries on down the queue by itself within one project.
    return task && task.projectId == session.projectId ? 'follow' : 'none';
}

function osascript(script, ...args) {
    return execFileSync('osascript', ['-e', script, ...args.map(String)], { encoding: 'utf8' }).trim();
}

/** Open a Terminal window running claude in `cwd`. Returns { pid, tty, windowId }. */
export async function openTerminal(dir, cwd, claudeArgs) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true, mode: 0o700 });

    const idleFile = path.join(dir, 'idle');
    const pidFile = path.join(dir, 'pid');
    const hook = command => [{ hooks: [{ type: 'command', command }] }];
    const busy = hook(`rm -f ${quote(idleFile)}`);
    const settings = JSON.stringify({
        hooks: { Stop: hook(`touch ${quote(idleFile)}`), UserPromptSubmit: busy, PreToolUse: busy },
    });

    const launcher = path.join(dir, 'launch.sh');
    writeFileSync(launcher, [
        `cd ${quote(cwd)} || exit 1`,
        `echo $$ > ${quote(pidFile)}`,
        `exec claude --settings ${quote(settings)} ${claudeArgs.map(quote).join(' ')}`,
        '',
    ].join('\n'));

    const [tty, windowId] = osascript(`on run argv
        tell application "Terminal"
            set newTab to do script (item 1 of argv)
            set newTty to tty of newTab
            repeat with w in windows
                try
                    if tty of selected tab of w is newTty then return newTty & " " & (id of w)
                end try
            end repeat
            return newTty & " 0"
        end tell
    end run`, `exec bash ${quote(launcher)}`).split(' ');

    for (let i = 0; i < 40 && !existsSync(pidFile); i++) await sleep(250);
    const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8')) : null;
    return { pid, tty, windowId: Number(windowId) };
}

/** Matching the tty too means a recycled pid is never mistaken for our session. */
export function isAlive({ pid, tty }) {
    if (!pid) return false;
    try {
        const out = execFileSync('ps', ['-o', 'tty=', '-p', String(pid)], { encoding: 'utf8' }).trim();
        return out !== '' && tty.endsWith(out);
    } catch {
        return false; // ps exits 1 when the pid is gone
    }
}

export async function closeTerminal(session) {
    if (isAlive(session)) {
        process.kill(session.pid, 'SIGTERM');
        for (let i = 0; i < 40 && isAlive(session); i++) await sleep(250);
        // Closing a window with a live process pops a confirmation dialog.
        if (isAlive(session)) throw new Error(`claude (pid ${session.pid}) did not exit; will retry`);
    }
    // Only a window that is still ours, and that the user has not added tabs to.
    osascript(`on run argv
        tell application "Terminal"
            repeat with w in windows
                try
                    if (id of w as text) is (item 1 of argv) and (count of tabs of w) is 1 and (tty of tab 1 of w) is (item 2 of argv) then
                        close w
                        return
                    end if
                end try
            end repeat
        end tell
    end run`, session.windowId, session.tty);
}

const sessionFile = dir => path.join(dir, 'session.json');

function loadSession(dir) {
    return existsSync(sessionFile(dir)) ? JSON.parse(readFileSync(sessionFile(dir), 'utf8')) : null;
}

function saveSession(dir, session) {
    writeFileSync(sessionFile(dir), JSON.stringify(session));
}

async function checkAgent(agent, tasks, projects, repoPaths) {
    // The slug comes from an unauthenticated database and is used as a path.
    if (!/^[a-z0-9-]+$/.test(agent.slug)) return warnOnce(`skipping agent with unsafe slug "${agent.slug}"`);

    const status = agentStatus(agent, tasks, projects);
    const task = !agent.enabled ? null
        : status.working ? status.currentTask
        : pickNextForAgent(tasks, agent.id, agent.currentTaskId, projects);

    const dir = path.join(STATE_ROOT, agent.slug);
    const session = loadSession(dir);
    const action = nextAction({
        session, task,
        alive: session != null && isAlive(session),
        idle: existsSync(path.join(dir, 'idle')),
    });

    if (action === 'open') {
        const project = projects.find(p => p.id == task.projectId);
        const cwd = repoPaths[project?.name];
        if (!cwd || !existsSync(cwd)) {
            return warnOnce(`${agent.slug}: no local repo for project "${project?.name}", so ${task.taskKey} is skipped. Fix repo-paths.json.`);
        }
        log(`${agent.slug}: opening terminal for ${task.taskKey} in ${cwd}`);
        const terminal = await openTerminal(dir, cwd, [
            '--permission-mode', 'auto', '-n', `flowboard:${agent.slug}`, `/start-agent ${agent.slug}`,
        ]);
        saveSession(dir, { ...terminal, taskId: task.id, projectId: task.projectId });
    } else if (action === 'follow') {
        log(`${agent.slug}: moved on to ${task.taskKey}`);
        saveSession(dir, { ...session, taskId: task.id });
    } else if (action === 'close') {
        log(`${agent.slug}: task finished, closing terminal`);
        await closeTerminal(session);
        rmSync(dir, { recursive: true, force: true });
    }
}

async function poll() {
    const [rawAgents, rawTasks, projects] = await Promise.all([read('agents'), read('tasks'), read('projects')]);
    const tasks = rawTasks.map(hydrateTask);
    const repoPaths = JSON.parse(readFileSync(REPO_PATHS_FILE, 'utf8'));

    for (const agent of rawAgents.map(hydrateAgent)) {
        try {
            await checkAgent(agent, tasks, projects, repoPaths);
        } catch (err) {
            log(`${agent.slug}: ${err.message}`);
        }
    }
}

async function main() {
    if (process.platform !== 'darwin') {
        console.error('watch-agents.js drives Terminal.app and only works on macOS.');
        process.exit(1);
    }
    mkdirSync(STATE_ROOT, { recursive: true, mode: 0o700 });
    // Sessions still open from a previous run are adopted; dead ones are forgotten,
    // so restarting the watcher is how you retry a task whose terminal was closed.
    for (const name of readdirSync(STATE_ROOT)) {
        const dir = path.join(STATE_ROOT, name);
        const session = loadSession(dir);
        if (!session || !isAlive(session)) rmSync(dir, { recursive: true, force: true });
    }

    log(`watching FlowBoard agents every ${POLL_MS}ms`);
    for (;;) {
        try {
            await poll();
        } catch (err) {
            log('poll failed:', err.message);
        }
        await sleep(POLL_MS);
    }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
