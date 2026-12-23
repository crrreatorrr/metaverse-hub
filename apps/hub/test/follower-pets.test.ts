// A pet the hub can give must be on the menu's Pets page and have a model to deploy.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import PETS from '../src/v2/pets.json';
import FOLLOWERS from '../../../server/data/follower-pets.json';

const menu = readFileSync(new URL('../src/menu.ts', import.meta.url), 'utf8');
const named = new Map([...menu.matchAll(/\{ id: '(pet_\w+)', name: '([^']+)'/g)].map((match) => [match[1]!, match[2]!]));
const models: Record<string, { file: string; lod1: string; rig: string } | undefined> = PETS.pets;

function deployable(id: string): void {
  const model = models[id];
  assert.ok(model, `${id} has a row in v2/pets.json`);
  for (const file of [model.file, model.lod1]) {
    const path = file.replace(/^glb\//, '../public/world/v2/pets/');
    assert.ok(existsSync(new URL(path, import.meta.url)), `${id}: ${file} is there`);
  }
}

for (const pet of FOLLOWERS) deployable(pet.id);
// Until their own art lands, the two pets of the shared inventory stand in the shared bodies.
for (const [id, name, from, body] of [
  ['pet_kennel_pup', 'Kennel Pup', 'NOBU: free every dog', 'pet_nobu_base'],
  ['pet_scrapjaw', 'Scrapjaw', 'Sproto Open World: beat Scrapjaw', 'pet_sproto_base'],
] as const) {
  deployable(id);
  assert.equal(named.get(id), name);
  assert.ok(menu.includes(`{ id: '${id}', name: '${name}', from: '${from}' }`), `${name} says where it comes from`);
  if (!existsSync(new URL(`../public/world/v2/pets/${id}.glb`, import.meta.url))) {
    assert.deepEqual([models[id]!.file, models[id]!.lod1, models[id]!.rig], [`glb/${body}.glb`, `glb/${body}-lod1.glb`, models[body]!.rig]);
  }
}

console.log(`follower pets ok (${FOLLOWERS.length})`);
