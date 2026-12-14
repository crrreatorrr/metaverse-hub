// Copy animation clips from one GLB into another by node name, keeping everything else as it is.
//
//   node tools/merge_clips.mjs CLIPS.glb TARGET.glb OUT.glb [--orm 256]
//
// CLIPS.glb comes from tools/blender/pet_clips.py: the pet's rig, the new clips, and `idle__check`
// (the target's own idle, re-exported by Blender). Before copying, idle__check is compared with the
// target's `idle` at t = 0 for every bone it moves; if the local transforms differ, the node spaces do
// not match and nothing is written. Clips the target already has are left alone. --orm resizes the
// metallicRoughness texture (the contract's LOD1 ORM is 256). Needs @gltf-transform/* and meshoptimizer
// Every clip is then resampled (keys a straight line already gives are dropped)
// (the gltf-transform CLI's own install, or `npm i -D @gltf-transform/core @gltf-transform/extensions
// meshoptimizer sharp`). Set GLTF_MODULES to a node_modules folder that has them.
import { createRequire } from 'node:module';
import path from 'node:path';

const req = createRequire(path.join(process.env.GLTF_MODULES ?? process.cwd() + '/node_modules', 'x.js'));
const { NodeIO } = req('@gltf-transform/core');
const { ALL_EXTENSIONS, EXTMeshoptCompression } = req('@gltf-transform/extensions');
const { MeshoptDecoder, MeshoptEncoder } = req('meshoptimizer');
const { resample } = req('@gltf-transform/functions');

const [clipsPath, targetPath, outPath, ...rest] = process.argv.slice(2);
const ormIdx = rest.indexOf('--orm');
const ormSize = ormIdx >= 0 ? Number(rest[ormIdx + 1]) : 0;

await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
  'meshopt.decoder': MeshoptDecoder,
  'meshopt.encoder': MeshoptEncoder,
});
const src = await io.read(clipsPath);
const dst = await io.read(targetPath);
const dstRoot = dst.getRoot();
const byName = new Map(dstRoot.listNodes().map((n) => [n.getName(), n]));
const have = new Set(dstRoot.listAnimations().map((x) => x.getName()));

function sampleAt0(channel) {
  const out = channel.getSampler().getOutput();
  const el = [];
  out.getElement(0, el);
  return el;
}

// 1. idle__check against the target's idle at t = 0
const check = src.getRoot().listAnimations().find((x) => x.getName() === 'idle__check');
const idle = dstRoot.listAnimations().find((x) => x.getName() === 'idle');
if (!check || !idle) throw new Error('need idle__check in CLIPS and idle in TARGET');
const idleAt0 = new Map(idle.listChannels().map((c) => [`${c.getTargetNode().getName()}|${c.getTargetPath()}`, sampleAt0(c)]));
let worst = 0;
let worstKey = '';
let compared = 0;
for (const c of check.listChannels()) {
  const k = `${c.getTargetNode().getName()}|${c.getTargetPath()}`;
  let ref = idleAt0.get(k);
  if (!ref) {
    const n = byName.get(c.getTargetNode().getName());
    if (!n) continue;
    ref = c.getTargetPath() === 'rotation' ? n.getRotation() : c.getTargetPath() === 'translation' ? n.getTranslation() : n.getScale();
  }
  const v = sampleAt0(c);
  let d = 0;
  if (c.getTargetPath() === 'rotation') {
    const dot = Math.abs(v.reduce((s, x, i) => s + x * ref[i], 0));
    d = 2 * Math.acos(Math.min(1, dot)) * (180 / Math.PI); // degrees
  } else {
    const len = Math.hypot(...ref) || 1;
    d = Math.hypot(...v.map((x, i) => x - ref[i])) / len; // relative
  }
  if (c.getTargetPath() !== 'rotation') d *= 10; // weigh a 10 % move like a 1 degree turn
  if (d > worst) { worst = d; worstKey = k; }
  compared += 1;
}
console.log(`idle__check: ${compared} channels, worst ${worst.toFixed(3)} (${worstKey})`);
if (worst > 1.0) throw new Error(`node spaces differ (worst ${worst.toFixed(3)}): not merging`);

// 2. copy the new clips
const buffer = dstRoot.listBuffers()[0];
for (const anim of src.getRoot().listAnimations()) {
  const name = anim.getName();
  if (name === 'idle__check' || have.has(name)) continue;
  const copy = dst.createAnimation(name);
  let n = 0;
  for (const c of anim.listChannels()) {
    const node = byName.get(c.getTargetNode().getName());
    if (!node) continue;
    const s = c.getSampler();
    const input = dst.createAccessor().setType('SCALAR').setArray(s.getInput().getArray().slice()).setBuffer(buffer);
    const output = dst.createAccessor().setType(s.getOutput().getType()).setArray(s.getOutput().getArray().slice()).setBuffer(buffer);
    const sampler = dst.createAnimationSampler().setInput(input).setOutput(output).setInterpolation(s.getInterpolation());
    copy.addSampler(sampler).addChannel(dst.createAnimationChannel().setTargetNode(node).setTargetPath(c.getTargetPath()).setSampler(sampler));
    n += 1;
  }
  const dur = Math.max(...copy.listSamplers().map((s) => s.getInput().getMax([])[0]));
  console.log(`+ ${name}: ${n} channels, ${dur.toFixed(2)} s`);
}

// 3. LOD1 ORM size
if (ormSize) {
  const sharp = req('sharp');
  for (const mat of dstRoot.listMaterials()) {
    const tex = mat.getMetallicRoughnessTexture();
    if (!tex) continue;
    const [w] = tex.getSize() ?? [0];
    if (w <= ormSize) continue;
    const jpeg = tex.getMimeType() === 'image/jpeg';
    const img = sharp(Buffer.from(tex.getImage())).resize(ormSize, ormSize);
    tex.setImage(new Uint8Array(await (jpeg ? img.jpeg({ quality: 88 }) : img.png()).toBuffer()));
    console.log(`ORM ${tex.getName()} ${w} -> ${ormSize}`);
  }
}

// Drop keys a straight line already gives (lossless at the default tolerance), for every clip.
await dst.transform(resample());

const meshopt = dstRoot.listExtensionsUsed().find((e) => e.extensionName === 'EXT_meshopt_compression');
if (meshopt) meshopt.setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod[process.env.MESHOPT_METHOD ?? "QUANTIZE"] });
await io.write(outPath, dst);
console.log('WROTE', outPath);
