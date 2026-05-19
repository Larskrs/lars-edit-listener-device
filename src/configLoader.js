import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import yaml from 'js-yaml';

const CONFIG_PATH = resolve(process.cwd(), 'config.yml');

function load() {
  return yaml.load(readFileSync(CONFIG_PATH, 'utf8')) ?? {};
}

export function getConfig() {
  return load();
}

export function saveDevice(deviceName) {
  const cfg = load();
  cfg.device = deviceName;
  writeFileSync(CONFIG_PATH, yaml.dump(cfg), 'utf8');
}
