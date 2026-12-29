import fs from 'node:fs';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { endNow } from './process.ts';

if (fs.existsSync('.env')) process.loadEnvFile('.env');
const config = loadConfig();
const app = await createApp(config);
try { await app.listen({ host: config.host, port: config.port }); } catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
  console.error(`Port ${config.port} is in use. Baobab Studio may already be running. To use another port: BAOBAB_PORT=4880 npm start`);
  process.exit(1);
}

const local = ['127.0.0.1', 'localhost', '::1'].includes(config.host);
console.log(`
  Baobab Studio is running. Open:

  http://${local ? 'localhost' : config.host}:${config.port}/#token=${config.token}

  The link signs this browser in. Do not share it: it gives full access to your terminal and files.
  Projects are in ${config.projectsDir}. Press Ctrl+C to stop.
`);
if (!local) console.warn('  WARNING: other computers can reach this server, and the connection is not encrypted.\n  Put it behind an HTTPS proxy. See docs/DEPLOYMENT.md.\n');
if (!fs.existsSync(config.webDir)) console.warn('  The interface is not built yet. Run: npm run build\n');

let closing = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  if (closing) process.exit(1);
  closing = true;
  void app.close().then(endNow);
});
