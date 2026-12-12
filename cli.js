#!/usr/bin/env node
/**
 * cli.js — openhugo-devtools
 *
 * Comandos:
 *   devtools dev     → lanza bridge + hugo server + css watch (si hay tailwind)
 *   devtools bridge  → solo el puente (puerto 3000)
 *
 * Config opcional en devtools.config.json (en la raíz del proyecto):
 *   { "port": 3000, "hugoPort": 1313, "cssWatch": "npm run css:watch" }
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const PROJECT_ROOT = process.cwd();

let config = {};
try {
  config = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'devtools.config.json'), 'utf8'));
} catch { /* sin config, defaults */ }

const BRIDGE_PORT = config.port || Number(process.env.DEVTOOLS_PORT || 3000);
const HUGO_PORT = config.hugoPort || 1313;

const COLORS = { bridge: '\x1b[35m', hugo: '\x1b[34m', css: '\x1b[32m', reset: '\x1b[0m' };

function hasTailwind() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
    const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
    return 'tailwindcss' in deps;
  } catch {
    return false;
  }
}

function hasHugo() {
  return ['hugo.toml', 'hugo.yaml', 'hugo.yml', 'config.toml', 'config.yaml'].some(f =>
    fs.existsSync(path.join(PROJECT_ROOT, f))
  );
}

function run(name, command, args, color) {
  const child = spawn(command, args, { cwd: PROJECT_ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  const prefix = `${COLORS[color]}[${name}]${COLORS.reset}`;
  child.stdout.on('data', d => process.stdout.write(d.toString().split('\n').filter(Boolean).map(l => prefix + ' ' + l).join('\n') + '\n'));
  child.stderr.on('data', d => process.stderr.write(d.toString().split('\n').filter(Boolean).map(l => prefix + ' ' + l).join('\n') + '\n'));
  child.on('exit', code => {
    console.log(`${prefix} terminó (code ${code})`);
    // si un proceso clave muere, cierro todo
    if (name === 'bridge' || name === 'hugo') shutdown(1);
  });
  return child;
}

const children = [];
let shuttingDown = false;

function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const c of children) {
    try { c.kill('SIGTERM'); } catch { /* ya muerto */ }
  }
  process.exit(code || 0);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

const cmd = process.argv[2] || 'dev';

if (cmd === 'bridge') {
  children.push(run('bridge', process.execPath, [path.join(__dirname, 'src', 'bridge.js')], 'bridge'));
} else if (cmd === 'dev') {
  children.push(run('bridge', process.execPath, [path.join(__dirname, 'src', 'bridge.js')], 'bridge'));
  if (hasHugo()) {
    children.push(run('hugo', 'hugo', ['server', '-D', '--noHTTPCache', '--bind', '127.0.0.1', '--port', String(HUGO_PORT)], 'hugo'));
  } else {
    console.log('[devtools] No se detectó config de Hugo; solo bridge.');
  }
  if (hasTailwind()) {
    children.push(run('css', 'npm', ['run', 'css:watch'], 'css'));
  }
  console.log(`[devtools] Listo. Hugo: http://localhost:${HUGO_PORT} · Bridge: http://localhost:${BRIDGE_PORT}`);
  console.log('[devtools] En baseof.html (solo dev): <script src="http://localhost:' + BRIDGE_PORT + '/visual-inspector.js"></script>');
} else {
  console.error(`Comando desconocido: ${cmd}. Usa: dev, bridge`);
  process.exit(1);
}
