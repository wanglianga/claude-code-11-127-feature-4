/**
 * solid.ts —— 笔画组 → 字形实体，以及两路合并（全局/增量）与等价性核对。
 *
 * 全局法：一次构造全部源多边形边的平面安排（所有交点统一处理）。
 * 增量法：逐笔把新笔段形状并入当前实体边界（每次仍复用同一平面安排引擎）。
 * 两者使用完全相同的源多边形与误差界，因此对同一折线近似得到同一实体边界；
 * 差异只应存在于数值噪声层面。
 */

import type { Glyph, GlyphSource } from './geometry';
import { uid } from './ids';
import type { CenterStroke, StrokeShape } from './centerline';
import { buildStrokeShape, validateStrokes } from './centerline';
import type { Poly, UnionResult, UnionStats } from './union';
import { incrementalUnion, pointInPolys, signedArea, unionPolygons, vsub, vlen } from './union';

export type MergeMethod = 'global' | 'incremental';

export interface SolidResult {
  /** 实体边界环：外环 CCW、孔环 CW（内部恒在行进方向左侧） */
  loops: Poly[];
  /** 合并统计（全局 = 一次；增量 = 累计） */
  stats: UnionStats;
  /** 增量法每步的求交统计 */
  steps: UnionStats[];
  method: MergeMethod;
  /** 各笔画的材料化结果与圆弧近似 */
  shapes: StrokeShape[];
  /** 参与合并的（有效）中心线笔画，用于随工程保存来源 */
  strokes: CenterStroke[];
  /** 设计单位误差界 */
  tolerance: number;
  /** 所有笔画中实际达到的最大弦偏差 */
  maxDeviation: number;
}

/** 只构造全部源多边形形状（不做并集） */
export function buildShapes(strokes: CenterStroke[], tolerance: number): StrokeShape[] {
  return strokes.map((s) => buildStrokeShape(s, tolerance));
}

/**
 * 求笔画组并集实体。
 * 校验不通过的笔画（零宽、零段、自交）不参与并集，避免产出无意义几何。
 */
export function buildSolid(strokes: CenterStroke[], tolerance: number, method: MergeMethod): SolidResult {
  const issues = validateStrokes(strokes);
  const badIds = new Set(issues.filter((i) => i.level === 'error').map((i) => i.strokeId));
  const valid = strokes.filter((s) => !badIds.has(s.id));
  const shapes = buildShapes(valid, tolerance);
  const groups: Poly[][] = shapes.map((s) => s.polygons);

  let loops: Poly[];
  let stats: UnionStats;
  let steps: UnionStats[];
  if (method === 'incremental') {
    const res = incrementalUnion(groups);
    loops = res.loops;
    stats = res.stats;
    steps = res.steps;
  } else {
    const flatPolys: Poly[] = [];
    for (const g of groups) for (const p of g) flatPolys.push(p);
    const res: UnionResult = unionPolygons(flatPolys);
    loops = res.loops;
    stats = res.stats;
    steps = [];
  }

  let maxDeviation = 0;
  for (const s of shapes) if (s.approximation.maxDeviation > maxDeviation) maxDeviation = s.approximation.maxDeviation;

  return { loops, stats, steps, method, shapes, strokes: valid, tolerance, maxDeviation };
}

/** 实体环的总有向面积（外环正 + 孔环负） */
export function solidArea(loops: Poly[]): number {
  let a = 0;
  for (const l of loops) a += signedArea(l);
  return a;
}

/** 设计空间包围盒 */
export function solidBounds(loops: Poly[]): { minX: number; maxX: number; minY: number; maxY: number } | null {
  if (loops.length === 0) return null;
  let b = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (const l of loops)
    for (const p of l) {
      b.minX = Math.min(b.minX, p.x);
      b.maxX = Math.max(b.maxX, p.x);
      b.minY = Math.min(b.minY, p.y);
      b.maxY = Math.max(b.maxY, p.y);
    }
  return b;
}

/**
 * 在给定采样网格上把两组实体环栅格化后逐点比较。
 * 采样点取格心，按绕数和判定；返回差异点数与占比。
 * 这是“两路对相同折线近似结果生成相同实体边界”的可执行判据。
 */
export function loopSetsEquivalent(
  a: Poly[],
  b: Poly[],
  grid = 160,
): { same: boolean; diff: number; total: number; diffRatio: number } {
  const bounds = solidBounds([...a, ...b]) ?? { minX: 0, maxX: 1, minY: 0, maxY: 1 };
  const w = Math.max(1e-9, bounds.maxX - bounds.minX);
  const h = Math.max(1e-9, bounds.maxY - bounds.minY);
  // 略微外扩，确保边界像素被覆盖
  const minX = bounds.minX - w * 0.02;
  const minY = bounds.minY - h * 0.02;
  const sx = (w * 1.04) / grid;
  const sy = (h * 1.04) / grid;
  let diff = 0;
  for (let iy = 0; iy < grid; iy++) {
    const y = minY + (iy + 0.5) * sy;
    for (let ix = 0; ix < grid; ix++) {
      const x = minX + (ix + 0.5) * sx;
      const inA = pointInPolys({ x, y }, a);
      const inB = pointInPolys({ x, y }, b);
      if (inA !== inB) diff++;
    }
  }
  const total = grid * grid;
  return { same: diff === 0, diff, total, diffRatio: diff / total };
}

/** 环集合的几何签名（外环/孔环数量 + 量化顶点数），用于辅助比较 */
export function loopSignature(loops: Poly[]): string {
  const parts = loops
    .map((l) => {
      const area = signedArea(l);
      return `${area >= 0 ? 'O' : 'H'}${Math.round(area * 1e3)}:${l.length}`;
    })
    .sort();
  return parts.join('|');
}

/** 两环集合的顶点是否逐点一致（量化到 1e-4）；用于精确等价断言 */
export function loopVerticesEqual(a: Poly[], b: Poly[], tol = 1e-4): boolean {
  if (a.length !== b.length) return false;
  const used = new Array<boolean>(b.length).fill(false);
  const close = (p: { x: number; y: number }, q: { x: number; y: number }) => vlen(vsub(p, q)) <= tol;
  for (const la of a) {
    let found = false;
    for (let j = 0; j < b.length; j++) {
      if (used[j]) continue;
      const lb = b[j]!;
      if (lb.length !== la.length) continue;
      // 环形偏移匹配
      for (let off = 0; off < lb.length && !found; off++) {
        let ok = true;
        for (let k = 0; k < la.length; k++) {
          if (!close(la[k]!, lb[(k + off) % lb.length]!)) {
            ok = false;
            break;
          }
        }
        if (ok) found = true;
      }
      if (found) {
        used[j] = true;
        break;
      }
    }
    if (!found) return false;
  }
  return true;
}

export interface ConvertOptions {
  /** 新字形的字符名 */
  name: string;
  /** 字宽推进；缺省按实体包围盒 + 左右边距计算 */
  advance?: number;
  id?: string;
  version?: number;
}

/**
 * 把并集实体边界环转换为父任务字形（可编辑字形）：
 *  - 每个环 = 一个闭合轮廓，首尾相接的二次贝塞尔段；
 *  - **直边 → 二次“直线段”**：控制点取两端点中点（与父任务直线表示一致）；
 *  - 环的绕向已由并集引擎整理为：外环 CCW（正面积）、孔环 CW（负面积），
 *    non-zero 填充下孔洞自然为孔；
 *  - 圆弧近似误差随工程保存在 glyph.source 中，导出说明如实标注为折线近似。
 */
export function loopsToGlyph(loops: Poly[], solid: SolidResult, opts: ConvertOptions): Glyph {
  const points: Record<string, { x: number; y: number }> = {};
  const contours = loops.map((loop) => {
    const ids = loop.map(() => uid('pt'));
    ids.forEach((id, i) => (points[id] = { x: loop[i]!.x, y: loop[i]!.y }));
    const startId = ids[0]!;
    const segments = ids.map((aId, i) => {
      const bId = ids[(i + 1) % ids.length]!;
      const a = points[aId]!;
      const b = points[bId]!;
      // 直线段：控制点为两端点中点
      return { id: uid('seg'), aId, bId, c: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, kind: 'line' as const };
    });
    return { id: uid('ct'), startId, segments };
  });

  const b = solidBounds(loops);
  let advance = opts.advance;
  if (advance === undefined) {
    // 字宽推进：包围盒右侧留出与左侧对称的间距，不低于最大 x
    if (b) {
      const margin = Math.max((b.maxX - b.minX) * 0.08, 1);
      advance = Math.max(b.maxX + margin, 1);
    } else {
      advance = 800;
    }
    advance = Math.round(advance * 100) / 100;
  }

  const approximations = solid.shapes.map((s) => ({
    strokeId: s.strokeId,
    tolerance: s.approximation.tolerance,
    maxDeviation: s.approximation.maxDeviation,
    arcs: s.approximation.arcs,
  }));
  const note =
    `由中心线描字并集生成：${solid.shapes.length} 笔，直边为二次直线段（控制点=中点）。` +
    (solid.maxDeviation > 0
      ? `圆端/圆弧按设计单位误差界 ${solid.tolerance} 细分，实际最大弦偏差 ${solid.maxDeviation.toFixed(4)}，为折线近似，非原生精确圆弧。`
      : `圆端/圆弧按误差界 ${solid.tolerance} 细分（折线近似，非原生精确圆弧）。`);

  const source: GlyphSource = {
    kind: 'centerline',
    strokes: solid.strokes.map((s) => ({
      id: s.id,
      width: s.width,
      vertices: s.vertices.map((v) => ({ x: v.x, y: v.y, ...(v.cornerRadius !== undefined ? { cornerRadius: v.cornerRadius } : {}) })),
    })),
    tolerance: solid.tolerance,
    maxDeviation: solid.maxDeviation,
    mergeMethod: solid.method,
    approximations,
    note,
    createdAt: Date.now(),
  };

  return {
    id: opts.id ?? uid('g'),
    name: opts.name || '?',
    points,
    contours,
    advance,
    version: opts.version ?? 0,
    source,
  };
}
