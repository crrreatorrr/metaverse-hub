import type { InstanceTransform } from '../../v2/instance-transform';
import { PLAZA_SLOT, PLAZA_YAW } from './config';

export const PLAZA_BENCHES: InstanceTransform[] = [];
for (let slot = 0; slot < 5; slot++) {
  const aisle = slot * PLAZA_SLOT + PLAZA_YAW + Math.PI / 5;
  for (const radius of [52, 80]) {
    for (const side of [-0.08, 0.08]) {
      const a = aisle + side;
      PLAZA_BENCHES.push({ p: [Math.sin(a) * radius, 0, -Math.cos(a) * radius], r: Math.PI - a });
    }
  }
}

export const PLAZA_PALMS: InstanceTransform[] = Array.from({ length: 18 }, (_, i) => {
  const a = PLAZA_YAW + (i < 9 ? 2 * PLAZA_SLOT + 0.3 : 3 * PLAZA_SLOT + 0.42) + (i % 9) * 0.04;
  const r = 122 + (i % 3) * 9;
  return { p: [Math.sin(a) * r, 0, -Math.cos(a) * r], r: i, s: 0.8 + (i % 4) * 0.12 };
});

export const CLUB_TABLES: InstanceTransform[] = [
  { p: [14, 0, 20] },
  { p: [24, 0, 22], r: 0.2 },
  { p: [18, 0, 30], r: -0.1 },
  { p: [30, 0, 32], r: 0.3 },
  { p: [6, 0, 30], r: 0.1 },
];

export const CLUB_PALMS: InstanceTransform[] = [
  { p: [-40, 0, -2] },
  { p: [-36, 0, -16], r: 1, s: 0.9 },
  { p: [48, 0, 14], r: 2 },
  { p: [46, 0, -8], r: 0.4, s: 1.1 },
  { p: [-20, 0, -22], r: 1.2 },
];

export function hillPalms(tw: number, td: number): InstanceTransform[] {
  return [
    { p: [-tw / 2 + 3, 34, 4] },
    { p: [-tw / 2 + 10, 30, 12], r: 1 },
    { p: [tw / 2 - 6, 34, -4], r: 2 },
    { p: [tw / 2 + 2, 0, td / 2 + 8], r: 0.5, s: 1.1 },
    { p: [-tw / 2 - 6, 0, td / 2 + 6], r: 2.4, s: 1.2 },
    { p: [tw / 2 + 14, 0, 6], r: 1.5 },
    { p: [-tw / 2 - 16, 0, -4], r: 0.3 },
    { p: [4, 34, -td / 2 + 6], r: 2.2 },
  ];
}

export function kennelBones(hw: number, hd: number): InstanceTransform[] {
  return [
    { p: [hw / 2 + 10, 0, hd / 2 + 6], r: 0.6 },
    { p: [hw / 2 + 4, 0, -hd / 4], r: 2 },
    { p: [-hw / 2 - 10, 0, -6], r: 1.1 },
    { p: [hw / 2 - 2, 0, hd / 2 + 20], r: -0.4 },
  ];
}
