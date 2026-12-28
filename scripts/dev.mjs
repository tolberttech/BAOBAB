/** Starts the server and the web client's development server together. Ctrl+C stops both. */
import { spawn } from 'node:child_process';

const run = (args, env = {}) => spawn(process.execPath, args, { stdio: 'inherit', env: { ...process.env, ...env } });
const server = run(['--disable-warning=ExperimentalWarning', '--watch', 'apps/server/src/main.ts'], { BAOBAB_DEV_ORIGINS: 'http://localhost:5173' });
const web = spawn(process.execPath, ['../../node_modules/vite/bin/vite.js'], { stdio: 'inherit', cwd: 'apps/web' });
console.log('\n  Development: use the link the server prints, with port 5173 instead of 4870.\n');
const stop = () => { server.kill(); web.kill(); };
server.on('exit', stop); web.on('exit', stop);
process.on('SIGINT', stop); process.on('SIGTERM', stop);
