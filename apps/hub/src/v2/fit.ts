import { Box3, Group, type Object3D, Vector3 } from 'three';

/**
 * Wrap `model` in a group sized to a box: `sx` x `sy` x `sz` metres (a missing side follows the
 * others uniformly), centred on x and z, standing on y = 0. The model is not cloned.
 */
export function fitToBox(model: Object3D, size: { sx?: number; sy?: number; sz?: number }): Group {
  const wrap = new Group();
  wrap.add(model);
  model.updateMatrixWorld(true);
  const box = new Box3().setFromObject(model);
  const have = box.getSize(new Vector3());
  const ratios = [size.sx && size.sx / have.x, size.sy && size.sy / have.y, size.sz && size.sz / have.z].filter((r): r is number => typeof r === 'number' && Number.isFinite(r));
  const uniform = ratios.length ? Math.min(...ratios) : 1;
  const k = new Vector3(size.sx ? size.sx / have.x : uniform, size.sy ? size.sy / have.y : uniform, size.sz ? size.sz / have.z : uniform);
  model.scale.multiply(k);
  model.updateMatrixWorld(true);
  box.setFromObject(model);
  const centre = box.getCenter(new Vector3());
  model.position.x -= centre.x;
  model.position.z -= centre.z;
  model.position.y -= box.min.y;
  return wrap;
}
