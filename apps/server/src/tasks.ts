import crypto from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';
import { spawn, type ChildProcess } from 'node:child_process';
import type { TaskDef, TaskRun } from '@baobab/protocol';
import { UserError } from './errors.ts';
import { killTree, userEnv } from './process.ts';
import type { Files } from './workspace/files.ts';

const KEEP = 200_000;

function kindOf(name: string): TaskDef['kind'] {
  if (/test|e2e|spec/i.test(name)) return 'test';
  if (/lint|typecheck|check|format/i.test(name)) return 'lint';
  if (/build|compile|bundle/i.test(name)) return 'build';
  return 'run';
}

/** Finds what the project itself says can be run. Nothing is guessed that its files do not support. */
export async function detectTasks(files: Files): Promise<TaskDef[]> {
  const text = async (p: string) => (await files.readRaw(p).catch(() => null))?.toString('utf8') ?? null;
  const names = new Set((await files.list('')).map((e) => e.name));
  const tasks: TaskDef[] = [];
  const add = (label: string, command: string, kind: TaskDef['kind']) => tasks.push({ id: crypto.createHash('sha256').update(command).digest('hex').slice(0, 12), label, command, kind });

  const pkgText = names.has('package.json') ? await text('package.json') : null;
  if (pkgText) {
    let scripts: Record<string, string> = {};
    try { scripts = JSON.parse(pkgText).scripts ?? {}; } catch { /* the editor shows the JSON error */ }
    const pm = names.has('pnpm-lock.yaml') ? 'pnpm' : names.has('yarn.lock') ? 'yarn' : names.has('bun.lock') || names.has('bun.lockb') ? 'bun' : 'npm';
    add(`${pm} install`, `${pm} install`, 'build');
    for (const name of Object.keys(scripts)) if (/^[\w:.-]+$/.test(name)) add(`${pm} run ${name}`, `${pm} run ${name}`, kindOf(name));
  }
  const python = process.platform === 'win32' ? 'python' : 'python3';
  if (names.has('requirements.txt')) add('pip install', `${python} -m pip install -r requirements.txt`, 'build');
  const all = [...names];
  if (names.has('pytest.ini') || names.has('conftest.py') || /pytest/.test((await text('pyproject.toml')) ?? '') || /pytest/.test((await text('requirements.txt')) ?? '')) add('pytest', `${python} -m pytest`, 'test');
  else if (all.some((n) => /^test.*\.py$/.test(n)) || names.has('tests') && (await files.list('tests')).some((e) => /^test.*\.py$/.test(e.name))) add('python unittest', `${python} -m unittest discover -s ${names.has('tests') ? 'tests -t .' : '.'}`, 'test');
  for (const main of ['manage.py', 'app.py', 'main.py']) if (names.has(main)) { add(`python ${main}`, `${python} ${main}${main === 'manage.py' ? ' runserver' : ''}`, 'run'); break; }
  if (names.has('go.mod')) { add('go test', 'go test ./...', 'test'); add('go build', 'go build ./...', 'build'); }
  if (names.has('Cargo.toml')) { add('cargo test', 'cargo test', 'test'); add('cargo run', 'cargo run', 'run'); }
  if (names.has('pom.xml')) add('mvn test', 'mvn test', 'test');
  if (names.has('build.gradle') || names.has('build.gradle.kts')) add('gradle test', names.has('gradlew') ? './gradlew test' : 'gradle test', 'test');
  if (names.has('composer.json')) add('composer install', 'composer install', 'build');
  if (names.has('artisan')) { add('artisan serve', 'php artisan serve', 'run'); add('artisan test', 'php artisan test', 'test'); }
  if (names.has('pubspec.yaml')) add('flutter test', 'flutter test', 'test');
  if (all.some((n) => /\.(sln|csproj)$/.test(n))) { add('dotnet test', 'dotnet test', 'test'); add('dotnet run', 'dotnet run', 'run'); }
  return tasks;
}

interface Live extends TaskRun { workspaceId: string; child: ChildProcess }

export class Tasks {
  private readonly runs = new Map<string, Live>();
  private readonly emit: (workspaceId: string, run: Omit<TaskRun, 'output'>, chunk?: string) => void;
  constructor(emit: (workspaceId: string, run: Omit<TaskRun, 'output'>, chunk?: string) => void) { this.emit = emit; }

  async start(workspaceId: string, files: Files, taskId: string): Promise<TaskRun> {
    const task = (await detectTasks(files)).find((t) => t.id === taskId);
    if (!task) throw new UserError('That task is no longer in the project.', 404, 'not_found');
    for (const [id, run] of this.runs) if (run.workspaceId === workspaceId && run.taskId === taskId) {
      if (run.status === 'running') throw new UserError('That task is already running.', 409, 'running');
      this.runs.delete(id);
    }
    const child = spawn(task.command, { shell: true, cwd: files.root, env: { ...userEnv(), FORCE_COLOR: '0' }, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    const run: Live = { runId: crypto.randomUUID(), taskId, label: task.label, command: task.command, status: 'running', exitCode: null, output: '', workspaceId, child };
    this.runs.set(run.runId, run);
    const out = (raw: string) => { const chunk = stripVTControlCharacters(raw); run.output = (run.output + chunk).slice(-KEEP); this.emit(workspaceId, this.view(run), chunk); };
    child.stdout.setEncoding('utf8').on('data', out);
    child.stderr.setEncoding('utf8').on('data', out);
    child.on('error', (error) => out(`${error.message}\n`));
    child.on('close', (code) => {
      run.exitCode = code;
      if (run.status === 'running') run.status = code === 0 ? 'passed' : 'failed';
      this.emit(workspaceId, this.view(run));
    });
    return { ...this.view(run), output: run.output };
  }
  private view({ runId, taskId, label, command, status, exitCode }: Live) { return { runId, taskId, label, command, status, exitCode }; }
  list(workspaceId: string): TaskRun[] { return [...this.runs.values()].filter((r) => r.workspaceId === workspaceId).map((r) => ({ ...this.view(r), output: r.output })); }
  stop(runId: string) {
    const run = this.runs.get(runId);
    if (run?.status === 'running') { run.status = 'stopped'; killTree(run.child); }
  }
  stopAll() { for (const id of this.runs.keys()) this.stop(id); }
}
