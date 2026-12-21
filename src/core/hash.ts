import { canonicalJson, normalizeEol, sha256Hex } from './canonical.js';
import { SCRIPT_NAMES, type ScriptFingerprint, type ScriptName } from './model.js';

/**
 * Install-time scripts as npm runs them. An empty-string script is absent (npm tests scripts for
 * truthiness), so `{"install": ""}` does not suppress the implicit `node-gyp rebuild`.
 */
export function extractInstallScripts(
  manifest: { scripts?: Record<string, string>; gypfile?: boolean },
  hasBindingGyp = false,
): Partial<Record<ScriptName, string>> {
  const out: Partial<Record<ScriptName, string>> = {};
  const scripts = manifest.scripts ?? {};
  for (const name of SCRIPT_NAMES) {
    const text = scripts[name];
    if (typeof text === 'string' && text !== '') out[name] = text;
  }
  if ((manifest.gypfile === true || hasBindingGyp) && out.install === undefined && out.preinstall === undefined) {
    out.install = 'node-gyp rebuild';
  }
  return out;
}

export function computeFingerprint(
  scripts: Partial<Record<ScriptName, string>>,
  files: Record<string, Uint8Array | undefined>,
  opaque: boolean,
): ScriptFingerprint {
  const normScripts: Partial<Record<ScriptName, string>> = Object.create(null);
  for (const name of SCRIPT_NAMES) {
    const text = scripts[name];
    if (text !== undefined) normScripts[name] = normalizeEol(text);
  }
  const launched: Record<string, string> = Object.create(null);
  for (const [path, bytes] of Object.entries(files)) {
    const key = path.replace(/\\/g, '/');
    if (key in launched) throw new Error(`duplicate launched path after normalization: ${key}`);
    launched[key] = bytes === undefined ? 'missing' : sha256Hex(bytes);
  }
  const digest = sha256Hex(canonicalJson({ v: 1, scripts: normScripts, launched, opaque }));
  return { hashVersion: 1, scripts: normScripts, launched, opaque, digest };
}
