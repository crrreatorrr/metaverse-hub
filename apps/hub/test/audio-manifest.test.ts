// The shipped sound manifest: schema, files on disk, every id the code plays, generation records,
// and the size budget (docs/audio/SOUND_ARCHITECTURE.md §Budget).
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseManifest, variantFiles } from '../src/audio/manifest';
import { EMOTES } from '../src/emotes';
import { PORTALS } from '../src/realms/plaza/config';

const root = join(import.meta.dirname, '..');
const audioDir = join(root, 'public/world/audio');
const raw = JSON.parse(readFileSync(join(audioDir, 'sound_manifest.json'), 'utf8')) as { sounds: Record<string, unknown>[] };
const manifest = parseManifest(raw);

// Schema: nothing dropped by the parser, ids unique.
assert.equal(manifest.sounds.length, raw.sounds.length, 'every manifest entry parses');
const byId = new Map(manifest.sounds.map((s) => [s.id, s]));
assert.equal(byId.size, manifest.sounds.length);

let opus = 0;
let aac = 0;
const opusByScope = new Map<string, number>();
for (const s of manifest.sounds) {
  const record = raw.sounds.find((r) => r.id === s.id)!;
  if (s.status === 'pending') {
    assert.equal(record.source, undefined, `${s.id}: pending entries have no generation yet`);
    continue;
  }
  // Every file is on disk, each variant in both formats.
  for (const f of s.files) {
    const path = join(audioDir, f);
    assert.ok(existsSync(path), `${s.id}: missing ${f}`);
    const size = statSync(path).size;
    assert.ok(size > 1000, `${s.id}: ${f} is ${size} B`);
    if (f.endsWith('.ogg')) {
      opus += size;
      opusByScope.set(s.scope, (opusByScope.get(s.scope) ?? 0) + size);
    } else aac += size;
  }
  assert.equal(variantFiles(s, 'ogg').length, s.variants, `${s.id}: ogg variants`);
  assert.equal(variantFiles(s, 'm4a').length, s.variants, `${s.id}: m4a variants`);
  assert.ok(variantFiles(s, 'ogg').every((f) => f.endsWith('.ogg')) && variantFiles(s, 'm4a').every((f) => f.endsWith('.m4a')));
  // Generation record (AUDIO_SPEC §2.5): prompt, model, ids, credits; never a URL.
  const source = record.source as { model?: string; prompt?: string; flow_id?: string; credits?: number; takes?: { generation_id?: string }[] } | undefined;
  assert.ok(source?.model && source.prompt && source.flow_id, `${s.id}: generation record`);
  assert.ok(source.takes?.length && source.takes.every((t) => t.generation_id), `${s.id}: generation ids`);
  assert.ok(typeof source.credits === 'number');
  // Loops on the bar grid carry their tempo.
  if (s.bus === 'music' && s.loop) {
    const m = s.music;
    assert.ok(m && m.bpm > 0 && m.beatsPerBar > 0 && m.bars > 0, `${s.id}: music loops carry music { bpm, beatsPerBar, bars }`);
    assert.ok(m.loopSeconds !== undefined && Math.abs(m.loopSeconds - (Math.round(m.bars) * m.beatsPerBar * 60) / m.bpm) < 1e-3, `${s.id}: loopSeconds matches the tempo`);
  }
  assert.ok(s.spatial === false || s.spatial === '2d' || s.spatial === '3d', `${s.id}: spatial is false, '2d' or '3d'`);
  if (s.spatial === '3d') assert.ok(s.distance, `${s.id}: 3d entries carry distance settings`);
  for (const key of Object.keys(s)) assert.ok(!key.includes('_'), `${s.id}: camelCase field names (${key})`);
}
assert.ok(!readFileSync(join(audioDir, 'sound_manifest.json'), 'utf8').includes('://'), 'no URLs (signed links expire)');

// Every id the code plays is in the manifest: literals in src plus the templated families.
const used = new Set<string>();
const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? walk(path) : path.endsWith('.ts') ? [path] : [];
});
const literal = /['"`]((?:ui|sfx|amb|mus|stg)_[a-z0-9_]+)['"`]/g;
for (const file of walk(join(root, 'src'))) {
  if (relative(root, file).startsWith('src/audio/manifest')) continue;
  for (const match of readFileSync(file, 'utf8').matchAll(literal)) used.add(match[1]!);
}
for (const portal of PORTALS) {
  const key = portal.id.replace(/-/g, '_');
  used.add(`amb_portal_hum_${key}`);
  used.add(`mus_portal_${key}`);
  assert.equal(byId.get(`amb_portal_hum_${key}`)?.scope, `portal:${portal.id}`, `${portal.id}: hum scope matches the ring id`);
}
for (const emote of EMOTES) used.add(`sfx_emote_${emote.id}`);
const unknown = [...used].filter((id) => !byId.has(id));
assert.deepEqual(unknown, [], 'ids played by the code but missing from the manifest');
// And the reverse: nothing in the manifest is dead.
const unused = manifest.sounds.map((s) => s.id).filter((id) => !used.has(id));
assert.deepEqual(unused, [], 'manifest ids nothing plays');

// Budget: boot scope small (loaded after the first frame), totals capped.
const boot = opusByScope.get('boot') ?? 0;
assert.ok(boot <= 1_000_000, `boot scope ${boot} B > 1 MB`);
assert.ok((opusByScope.get('plaza') ?? 0) <= 6_000_000, `plaza scope ${opusByScope.get('plaza')} B > 6 MB`);
assert.ok(opus <= 12_000_000, `all Opus ${opus} B > 12 MB`);
assert.ok(aac <= 16_000_000, `all AAC ${aac} B > 16 MB`);

const pending = manifest.sounds.filter((s) => s.status === 'pending').length;
console.log(`audio-manifest ok (${manifest.sounds.length} ids, ${pending} pending; Opus ${(opus / 1e6).toFixed(2)} MB, boot ${(boot / 1e6).toFixed(2)} MB, AAC ${(aac / 1e6).toFixed(2)} MB)`);
