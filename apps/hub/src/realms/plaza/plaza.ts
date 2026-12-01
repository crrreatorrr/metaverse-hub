import {
  BoxGeometry, Color, CylinderGeometry, Group, Mesh, MeshStandardMaterial,
  Object3D, PlaneGeometry, RepeatWrapping, SRGBColorSpace, TextureLoader,
} from 'three';
import { PEDESTAL_COLORS, PLAZA_PEDESTAL_SEGMENTS, PLAZA_PEDESTAL_TIERS } from './config';

export const R = 110;

export function buildFloor(parent: Object3D): void {
  const loader = new TextureLoader();
  const map = loader.load(new URL('./paving-art/granite-paving.webp', import.meta.url).href);
  const normalMap = loader.load(new URL('./paving-art/granite-paving-normal.webp', import.meta.url).href);
  map.colorSpace = SRGBColorSpace;
  const size = 2800;
  for (const texture of [map, normalMap]) {
    texture.wrapS = texture.wrapT = RepeatWrapping;
    texture.repeat.setScalar(size / 4);
    texture.anisotropy = 8;
  }
  const floor = new Mesh(new PlaneGeometry(size, size), new MeshStandardMaterial({ map, normalMap, roughness: 0.9 }));
  floor.rotation.x = -Math.PI / 2;
  floor.name = 'plaza-floor';
  parent.add(floor);
}

export function buildPedestal(parent: Object3D): { top: number; markers: Mesh[] } {
  const group = new Group();
  group.name = 'statue-pedestal';
  const stone = new MeshStandardMaterial({ color: '#686366', roughness: 0.88 });
  let y = 0;
  for (const [rt, rb, h] of PLAZA_PEDESTAL_TIERS) {
    const tier = new Mesh(new CylinderGeometry(rt, rb, h, PLAZA_PEDESTAL_SEGMENTS), stone);
    tier.position.y = y + h / 2;
    group.add(tier);
    y += h;
  }
  const geometry = new BoxGeometry(2.7, 0.10, 1.5);
  const markers = PEDESTAL_COLORS.map((color, index) => {
    const angle = (index - 3.5) * 0.31;
    const marker = new Mesh(geometry, new MeshStandardMaterial({ color: new Color(color).multiplyScalar(0.27), roughness: 0.78 }));
    marker.position.set(Math.sin(angle) * 22.6, 1.36, Math.cos(angle) * 22.6);
    marker.rotation.y = angle;
    marker.name = `statue-relic-marker-${index}`;
    group.add(marker);
    return marker;
  });
  parent.add(group);
  return { top: y, markers };
}
