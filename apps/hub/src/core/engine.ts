import { ACESFilmicToneMapping, BackSide, CanvasTexture, CircleGeometry, Color, DirectionalLight, Fog, Group, HalfFloatType, HemisphereLight, LOD, Mesh, MeshBasicMaterial, NoToneMapping, PerspectiveCamera, PMREMGenerator, Scene, ShaderMaterial, SphereGeometry, SRGBColorSpace, UnsignedByteType, WebGLRenderer, type Texture } from 'three';
import { EffectComposer, EffectPass, RenderPass, SelectiveBloomEffect, ToneMappingEffect, ToneMappingMode } from 'postprocessing';
import { isRelicId } from '@metaverse/hub-sdk';
import { createAvatarRig, type AvatarAir } from '../avatar';
import type { AvatarLook } from '../look';
import { CAMERA_FOV } from '../config';
import { STAND_Y } from '../physics';
import { animated, initLoaders, modelsLoading, mountGlow } from '../v2/core';
import { createRatioStepper, graphicsState, graphicsTier, watchContext } from './graphics';
import { createStoppedNotice } from './graphics-menu';
import type { PetCollision } from './pet-motion';
import { createPetFollower } from '../v2/pets';
import type { PetEmote } from '../emotes';
import { addOrbitGems } from '../m3/orbitGems';
import { loadGemModels } from '../m3/gemModels';
import type { OrbitAvatar } from '../m3/types';

export interface EngineOptions {
  fog: { color: string; near: number; far: number };
  sky: { top: string; mid: string; horizon: string };
  environmentIntensity: number;
  hemi: { sky: string; ground: string; intensity: number };
  sun: { color: string; intensity: number; position: [number, number, number] };
  bloom: number;
}
export type Engine = Awaited<ReturnType<typeof createEngine>>;

export async function createEngine(opts: EngineOptions, initialLook?: AvatarLook) {
  const tier = graphicsTier();
  const scene = new Scene();
  scene.fog = new Fog(opts.fog.color, opts.fog.near, opts.fog.far);
  const camera = new PerspectiveCamera(CAMERA_FOV, 1, 0.08, 4000);
  const renderer = new WebGLRenderer({
    antialias: tier.antialias,
    powerPreference: 'high-performance',
    // Off: keeping the buffer costs a copy every frame on many GPUs. Feedback screenshots render
    // one frame in beforeCapture and read it in the same task (shell.ts installFeedback).
    preserveDrawingBuffer: false,
    stencil: false,
    // Without the composer, the renderer draws the same linear picture and tone maps it once at the
    // end. Tone mapping in each material instead would change the sky, the fog and every `toneMapped: false`.
    outputBufferType: tier.postprocessing ? UnsignedByteType : HalfFloatType,
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, tier.maxPixelRatio));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = tier.postprocessing ? NoToneMapping : ACESFilmicToneMapping;
  camera.aspect = window.innerWidth / Math.max(window.innerHeight, 1);
  camera.updateProjectionMatrix();

  const skyMat = new ShaderMaterial({
    side: BackSide,
    depthWrite: false,
    uniforms: {
      top: { value: new Color(opts.sky.top) },
      mid: { value: new Color(opts.sky.mid) },
      horizon: { value: new Color(opts.sky.horizon) },
    },
    vertexShader: `varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `uniform vec3 top, mid, horizon; varying vec3 vP; void main(){ float h = vP.y; vec3 c = h > 0.1 ? mix(mid, top, smoothstep(0.1, 0.6, h)) : mix(horizon, mid, smoothstep(-0.03, 0.1, h)); gl_FragColor = vec4(c,1.); }`,
  });
  const sky = new Mesh(new SphereGeometry(1500, 32, 16), skyMat);
  sky.name = 'sky';
  scene.add(sky);
  function skyReflections(): Texture | null {
    try {
      const pmrem = new PMREMGenerator(renderer);
      const envScene = new Scene();
      envScene.add(sky.clone());
      const { texture } = pmrem.fromScene(envScene, 0.02);
      pmrem.dispose();
      return texture;
    } catch (error) {
      console.warn('[hub] environment map skipped', error);
      return null;
    }
  }
  let environment = skyReflections();
  if (environment) {
    scene.environment = environment;
    scene.environmentIntensity = opts.environmentIntensity;
  }
  const stopped = createStoppedNotice();
  watchContext(renderer.domElement, window, {
    lost: () => stopped.show(),
    // Three.js uploads models and textures again. The sky's reflections were drawn on the lost
    // context, so they are the one thing to draw again.
    restored() {
      const lost = environment;
      environment = skyReflections();
      if (scene.environment === lost) scene.environment = environment;
      stopped.hide();
    },
  });
  const hemi = new HemisphereLight(opts.hemi.sky, opts.hemi.ground, opts.hemi.intensity);
  scene.add(hemi);
  const sun = new DirectionalLight(opts.sun.color, opts.sun.intensity);
  sun.position.set(...opts.sun.position);
  scene.add(sun);

  await initLoaders(renderer);
  // Attach actors after initial realm geometry has loaded, preserving the plaza's load order.
  let petCollision: PetCollision | undefined;
  let actor: ReturnType<typeof mountActors> | null = null;
  function mountActors() {
    const rig = new Group();
    rig.name = 'player-rig';
    const bob = new Group();
    const avatarRig = createAvatarRig();
    const avatar = avatarRig.group;
    if (initialLook) avatarRig.setLook(initialLook);
    bob.add(avatar);
    rig.add(bob);
    scene.add(rig);
    const collision: PetCollision = position => petCollision?.(position);
    collision.blocked = (bounds, transform) => petCollision?.blocked?.(bounds, transform) ?? false;
    collision.beamRange = (origin, direction, range) => petCollision?.beamRange?.(origin, direction, range) ?? range;
    // The local pet stays beside the camera, so it never needs its LOD1 model.
    const pets = createPetFollower(scene, collision, { nearOnly: true });

    const shadowMat = new MeshBasicMaterial({
      map: radialShadow(),
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    });
    const shadow = new Mesh(new CircleGeometry(0.7, 16), shadowMat);
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.03;
    shadow.renderOrder = 1;
    scene.add(shadow);

    return { rig, bob, avatar, shadow, shadowMat, avatarRig, pets };
  }
  function actors() { return actor ??= mountActors(); }

  function mountComposer(): EffectComposer {
    const chain = new EffectComposer(renderer, { frameBufferType: HalfFloatType });
    chain.addPass(new RenderPass(scene, camera));
    const bloom = new SelectiveBloomEffect(scene, camera, {
      intensity: opts.bloom,
      luminanceThreshold: 0.15,
      luminanceSmoothing: 0.4,
      mipmapBlur: true,
      radius: 0.7,
      // The glow is a blur, so half resolution looks the same at a quarter of the fill cost.
      resolutionScale: 0.5,
    });
    bloom.ignoreBackground = true;
    mountGlow((obj) => {
      obj.traverse((child) => {
        const mesh = child as Mesh;
        if (mesh.isMesh) bloom.selection.add(mesh);
      });
    });
    chain.addPass(new EffectPass(camera, bloom, new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC })));
    return chain;
  }
  const composer = tier.postprocessing ? mountComposer() : null;
  const stepper = createRatioStepper(renderer.getPixelRatio());

  const gems = addOrbitGems(scene, { maxAvatars: 32 });
  loadGemModels(gems).catch((error: unknown) => console.warn('[m3] relic gem models did not load; octahedrons stay', error));
  let owned: string[] = [];
  let hidden = new Set<string>();
  let remoteOrbit: readonly OrbitAvatar[] = [];
  let previewOrbit: readonly OrbitAvatar[] = [];
  let elapsed = 0;
  let sceneDraws = 0;
  function syncGems(): void {
    gems.setAvatars([{ id: 'local', anchor: actors().rig, relics: owned.filter(isRelicId).filter(id => !hidden.has(id)) }, ...remoteOrbit, ...previewOrbit]);
  }
  return {
    scene, camera, renderer, hemi, sun,
    get rig() { return actors().rig; },
    get bob() { return actors().bob; },
    get avatar() { return actors().avatar; },
    get shadow() { return actors().shadow; },
    get shadowMat() { return actors().shadowMat; },
    get sceneDraws() { return sceneDraws; },
    /** The sky's reflections. Made again after a lost context, so read it here instead of keeping it. */
    get environment() { return environment; },
    setLook: (look: AvatarLook) => actors().avatarRig.setLook(look),
    setPetCollision(collide: PetCollision) { petCollision = collide; },
    setPet: (id: string | null) => actors().pets.setPet(id),
    /** Your pet plays along with your emote (no-op without a pet or that clip). */
    petEmote: (name: PetEmote) => actors().pets.emote(name),
    loadAvatar: () => actors().avatarRig.load(),
    setRelics(ids: readonly string[]) { owned = [...ids]; syncGems(); },
    setHiddenRelics(ids: readonly string[]) { hidden = new Set(ids); syncGems(); },
    setRemoteOrbit(avatars: readonly OrbitAvatar[]) { remoteOrbit = avatars; syncGems(); },
    setPreviewAvatars(avatars: readonly OrbitAvatar[]) { previewOrbit = avatars; syncGems(); },
    update(dt: number, moving: boolean, sprint: boolean, air?: AvatarAir, speed?: number) {
      elapsed += dt;
      for (const fn of animated) fn(elapsed, dt);
      const rigMoving = actors().avatarRig.update(dt, moving, sprint, air, speed);
      const { pets, rig, avatar } = actors();
      pets.update(dt, rig.position, STAND_Y, sprint, Math.PI + avatar.rotation.y);
      gems.update(elapsed);
      return rigMoving;
    },
    /**
     * Once per frame with the real frame time. In Auto's Low it lowers the pixel ratio while the
     * plaza stays slow. `playing` is false while something covers the plaza.
     */
    pace(delta: number, playing: boolean) {
      const ratio = stepper.step(delta, playing && tier.id === 'low' && graphicsState().auto && !document.hidden && !modelsLoading());
      if (ratio === null) return;
      renderer.setPixelRatio(ratio);
      composer?.setSize(window.innerWidth, window.innerHeight);
      console.info(`[graphics] slow frames: pixel ratio ${ratio}`);
    },
    /**
     * `measure` counts the scene's draw calls (`sceneDraws`). With post-processing it draws the
     * scene once more to do that, which doubles the frame's cost, so it is opt-in.
     */
    render(measure = false) {
      if (!composer) {
        // One render call moves every matrix, picks LOD levels, draws and tone maps.
        renderer.info.autoReset = false;
        renderer.info.reset();
        renderer.render(scene, camera);
        if (measure) sceneDraws = renderer.info.render.calls - 1; // less the tone mapping pass
        renderer.info.autoReset = true;
        return;
      }
      scene.updateMatrixWorld(true);
      scene.traverse((obj) => { const lod = obj as LOD; if (lod.isLOD) lod.update(camera); });
      if (measure) {
        renderer.info.autoReset = false;
        renderer.info.reset();
        renderer.render(scene, camera);
        sceneDraws = renderer.info.render.calls;
        renderer.info.autoReset = true;
      }
      composer.render();
    },
    resize(width: number, height: number) {
      camera.aspect = width / Math.max(height, 1);
      camera.updateProjectionMatrix();
      renderer.setSize(width, height);
      composer?.setSize(width, height);
    },
  };
}

function radialShadow(): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  const gradient = ctx.createRadialGradient(64, 64, 8, 64, 64, 62);
  gradient.addColorStop(0, 'rgba(0, 0, 0, 0.55)');
  gradient.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

