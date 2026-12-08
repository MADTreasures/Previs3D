// Prüft das Custom-Node-Paket „Previs Bridge“ ohne ComfyUI:
//   1. die Python-Tests des Pakets (Ablage, Protokoll, Node, Beispielworkflows),
//   2. die Erweiterung der ComfyUI-Oberfläche gegen nachgestellte Module.
//
//   npm run test:bridge
//
// Gebraucht wird ein Python mit NumPy und Pillow (aiohttp für die Wege über den ComfyUI-Port,
// PyTorch für echte Tensoren – beides wahlfrei). PREVIS_BRIDGE_PYTHON=/pfad/zu/python legt es
// fest; sonst werden „python3“ und „python“ versucht.

import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function findPython() {
  const wanted = process.env.PREVIS_BRIDGE_PYTHON;
  for (const command of wanted ? [wanted] : ['python3', 'python']) {
    const probe = spawnSync(command, ['-c', 'import numpy, PIL'], { stdio: 'ignore' });
    if (probe.status === 0) return command;
  }
  return null;
}

function run(title, command, args) {
  console.log(`\n── ${title} ──`);
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  if (result.error) console.error(`${command}: ${result.error.message}`);
  return result.status === 0;
}

const python = findPython();
if (!python) {
  console.error(
    process.env.PREVIS_BRIDGE_PYTHON
      ? `„${process.env.PREVIS_BRIDGE_PYTHON}“ (PREVIS_BRIDGE_PYTHON) ist kein Python mit NumPy und Pillow.`
      : 'Kein Python mit NumPy und Pillow gefunden („python3“, „python“). Mit PREVIS_BRIDGE_PYTHON=/pfad/zu/python angeben.',
  );
  process.exit(2);
}

const paket = run(`Paket (${python})`, python, ['-m', 'unittest', 'discover', '-s', 'comfyui/tests']);
const oberflaeche = run('Erweiterung der ComfyUI-Oberfläche', process.execPath, ['comfyui/tests/test_weboberflaeche.mjs']);
console.log(`\nPaket: ${paket ? 'bestanden' : 'FEHLER'} · Oberfläche: ${oberflaeche ? 'bestanden' : 'FEHLER'}`);
process.exit(paket && oberflaeche ? 0 : 1);
