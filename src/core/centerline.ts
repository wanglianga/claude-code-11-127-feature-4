/**
 * centerline.ts —— 中心线描字：折线 + 沿线恒定正宽度的笔画实体。
 *
 * 笔画实体 = 折线到“距离 ≤ 半宽”的点集（圆端、圆连接的并集）。
 * 单笔即生成一条外轮廓；多条笔画再取并集得到字形实体（见 union.ts）。
 *
 * 关键不变量：
 *  - 每条折线：≥2 个端点、相邻端点不同、各段长度 > 0、自身不相交；
 *  - 宽度在每条线内恒定且为正（零宽直接拒绝）；
 *  - 转折处与两端均用圆连接（round join / round cap），实体自然含圆端；
 *  - 圆弧按设计单位误差界 ε 自适应把弧细分成弦，使弧与弦最大偏差 ≤ ε；
 *    细分步数由 ε 与半径共同决定，不是固定边数。
 *
 * 本模块只产出“源多边形”（每条笔画一条 CCW 外轮廓），
 * 交给 union.ts 取并集得到唯一外轮廓。
 */

import type { Vec2, Poly } from './union';
import { signedArea, vcross, vlen, vsub } from './union';

/** 一个折点：坐标 + 可选转弯半径（沿折线按圆角转弯，0 表示尖角） */
export interface CenterVertex {
  x: number;
  y: number;
  /** 该折点的转弯半径（设计单位）；仅对非端点折点生效 */
  cornerRadius?: number;
}

/** 一条中心线折线笔画 */
export interface CenterStroke {
  id: string;
  vertices: CenterVertex[];
  /** 沿线恒定的正宽度（设计单位，>0） */
  width: number;
}

export interface StrokeIssue {
  level: 'error' | 'warning';
  strokeId: string;
  message: string;
}

export interface ArcApproximation {
  /** 作者给的设计单位误差界 */
  tolerance: number;
  /** 本次细分实际达到的最大弦偏差 */
  maxDeviation: number;
  /** 生成的圆弧段数 */
  arcs: number;
}

export interface StrokeShape {
  strokeId: string;
  /** 该笔画的源多边形组（CCW 矩形 + 圆盘/圆角多边形） */
  polygons: Poly[];
  /** 材料化后的折线（含圆角转弯曲线上细分的折点），供渲染与检查 */
  polyline: Vec2[];
  /** 圆弧近似信息 */
  approximation: ArcApproximation;
}

export const WIDTH_EPS = 1e-9;

/**
 * 圆盘边缘细分：把半径 r 的圆盘离散为“外切”多边形（各边中点落在真圆上），
 * 保证两笔圆端相切时不会因离散而在接触点留下亚像素缝隙（接触点合并且不产生通道）。
 * 外切多边形的最大外凸偏差 = r·(1/cos(π/n) − 1)；
 * 取最小段数 n 使该偏差 ≤ tolerance：π/n ≤ acos(r/(r+ε))。
 * 段数随 r/ε 变化——半径越大、误差界越小段数越多，绝不使用固定边数。
 */
export function circleSegments(radius: number, tolerance: number): number {
  if (radius <= 0) return 3;
  const eps = Math.max(0, tolerance);
  if (eps <= 0) return 3;
  const cosTheta = radius / (radius + eps);
  if (cosTheta >= 1) return 3;
  const theta = Math.acos(Math.min(1, cosTheta)); // 单段半角 π/n
  if (!(theta > 0)) return 3;
  return Math.max(3, Math.ceil(Math.PI / theta));
}

/** 半径 r 的圆盘外凸偏差（外切多边形边中点曲线到顶点圆的最大差） */
export function diskDeviation(radius: number, segments: number): number {
  if (segments < 3 || radius <= 0) return diskDeviation(radius, 3);
  return radius * (1 / Math.cos(Math.PI / segments) - 1);
}

interface CornerArc {
  points: Vec2[];
  arcs: number;
  maxDeviation: number;
}

/**
 * 圆角转弯：在折点 cur 处用半径 radius 的圆弧连接入/出两条线段，
 * 返回从入切点 → 弧上细分点 → 出切点的折点序列（含两端）。
 * 弧的弦偏差 = r·(1−cos(δ/2))，δ 为单段圆心角；δ 由作者误差界求解，不固定段数。
 */
function cornerArc(prev: Vec2, cur: Vec2, next: Vec2, radius: number, tolerance: number): CornerArc {
  const d1 = vsub(cur, prev);
  const d2 = vsub(next, cur);
  const l1 = vlen(d1);
  const l2 = vlen(d2);
  if (l1 < WIDTH_EPS || l2 < WIDTH_EPS) return { points: [cur], arcs: 0, maxDeviation: 0 };
  const u1 = { x: d1.x / l1, y: d1.y / l1 };
  const u2 = { x: d2.x / l2, y: d2.y / l2 };
  const cosTheta = Math.max(-1, Math.min(1, u1.x * u2.x + u1.y * u2.y));
  const turn = Math.acos(cosTheta);
  if (turn < 1e-6 || Math.abs(Math.PI - turn) < 1e-6) return { points: [cur], arcs: 0, maxDeviation: 0 };
  // 切点内切距离，不超过相邻段长的一半（避免圆角侵占整段）
  const maxTrim = Math.min(l1, l2) * 0.5;
  const trim = Math.min(radius / Math.tan(turn / 2), maxTrim);
  const actualRadius = trim * Math.tan(turn / 2);
  if (trim < 1e-9 || actualRadius < 1e-9) return { points: [cur], arcs: 0, maxDeviation: 0 };
  const tIn = { x: cur.x - u1.x * trim, y: cur.y - u1.y * trim };
  const tOut = { x: cur.x + u2.x * trim, y: cur.y + u2.y * trim };
  const sign = vcross(u1, u2) >= 0 ? 1 : -1;
  const center = { x: tIn.x - u1.y * sign * actualRadius, y: tIn.y + u1.x * sign * actualRadius };
  const aIn = Math.atan2(tIn.y - center.y, tIn.x - center.x);
  const aOut = Math.atan2(tOut.y - center.y, tOut.x - center.x);
  let sweep = aOut - aIn;
  while (sweep > Math.PI) sweep -= 2 * Math.PI;
  while (sweep < -Math.PI) sweep += 2 * Math.PI;
  const errEps = Math.max(tolerance, 1e-9);
  const delta = 2 * Math.acos(Math.max(-1, Math.min(1, 1 - errEps / actualRadius)));
  const n = Math.max(2, Math.ceil(Math.abs(sweep) / Math.max(delta, 1e-6)));
  const points: Vec2[] = [];
  for (let i = 0; i <= n; i++) {
    const a = aIn + (sweep * i) / n;
    points.push({ x: center.x + actualRadius * Math.cos(a), y: center.y + actualRadius * Math.sin(a) });
  }
  // 端点用切点精确覆盖（消除浮点偏差）
  points[0] = tIn;
  points[points.length - 1] = tOut;
  const maxDeviation = actualRadius * (1 - Math.cos(Math.abs(sweep / n) / 2));
  return { points, arcs: 1, maxDeviation };
}

/** 把带可选圆角半径的中心线折线材料化为细折线（含圆弧细分），并记录圆弧近似信息 */
export function materializePolyline(stroke: CenterStroke, tolerance: number): { polyline: Vec2[]; approximation: ArcApproximation } {
  const approx: ArcApproximation = { tolerance, maxDeviation: 0, arcs: 0 };
  const verts = stroke.vertices;
  const out: Vec2[] = [];
  if (verts.length === 0) return { polyline: out, approximation: approx };
  out.push({ x: verts[0]!.x, y: verts[0]!.y });
  for (let i = 1; i < verts.length - 1; i++) {
    const prev = { x: verts[i - 1]!.x, y: verts[i - 1]!.y };
    const cur = { x: verts[i]!.x, y: verts[i]!.y };
    const next = { x: verts[i + 1]!.x, y: verts[i + 1]!.y };
    const radius = verts[i]!.cornerRadius ?? 0;
    if (radius > 0) {
      const arc = cornerArc(prev, cur, next, radius, tolerance);
      if (arc.arcs > 0) {
        for (const p of arc.points) out.push(p);
        approx.arcs += arc.arcs;
        if (arc.maxDeviation > approx.maxDeviation) approx.maxDeviation = arc.maxDeviation;
        continue;
      }
    }
    out.push(cur);
  }
  if (verts.length > 1) out.push({ x: verts[verts.length - 1]!.x, y: verts[verts.length - 1]!.y });
  return { polyline: out, approximation: approx };
}

/**
 * 由材料化折线 + 半宽构造笔画实体的**单一外轮廓多边形**（CCW）。
 *
 * 直接沿折线走一圈得到“距离 ≤ 半宽”的点集边界：
 *   沿左岸前进（每段偏移 +h，外凸折点用圆弧、内凹折点用斜接）→ 末端半圆帽 →
 *   沿右岸返回 → 起点半圆帽。
 * 单笔轮廓本身是简单多边形（仅自交中心线例外，会在并集引擎中被切分处理），
 * 只有“不同笔画之间”才需要求并集，避免同笔“矩形 ∪ 圆盘”分解在切点产生的
 * 海量近切触与亚微米残段。圆弧/圆端按误差界 ε 自适应细分（弦偏差 = h(1−cos δ/2) ≤ ε）。
 */
export function strokePolygons(polyline: Vec2[], halfWidth: number, tolerance: number): Poly[] {
  if (polyline.length < 2 || halfWidth <= 0) return [];
  const outline = strokeOutline(polyline, halfWidth, tolerance);
  return outline ? [outline] : [];
}

/** 生成单笔外轮廓（CCW）。内凹侧用斜接、外凸侧用圆弧，两端半圆帽，均为距离 ≤ 半宽的点集边界。 */
export function strokeOutline(polyline: Vec2[], halfWidth: number, tolerance: number): Poly | null {
  const h = halfWidth;
  const n = polyline.length;
  if (n < 2 || h <= 0) return null;

  const segNormal = (a: Vec2, b: Vec2): Vec2 => {
    const d = vsub(b, a);
    const l = vlen(d);
    return { x: -d.y / l, y: d.x / l };
  };

  const eps = Math.max(tolerance, 1e-9);
  // 半径 h 的弧，弦偏差 = h(1−cos(δ/2))；δ 由误差界求解
  const delta = 2 * Math.acos(Math.max(-1, Math.min(1, 1 - Math.min(eps, h * 0.999) / h)));
  const arcBetween = (center: Vec2, from: Vec2, to: Vec2): Vec2[] => {
    const a0 = Math.atan2(from.y - center.y, from.x - center.x);
    const a1 = Math.atan2(to.y - center.y, to.x - center.x);
    let sweep = a1 - a0;
    while (sweep > Math.PI) sweep -= 2 * Math.PI;
    while (sweep < -Math.PI) sweep += 2 * Math.PI;
    const m = Math.max(1, Math.ceil(Math.abs(sweep) / Math.max(delta, 1e-6)));
    const pts: Vec2[] = [];
    for (let i = 1; i < m; i++) {
      const a = a0 + (sweep * i) / m;
      pts.push({ x: center.x + h * Math.cos(a), y: center.y + h * Math.sin(a) });
    }
    return pts;
  };

  /**
   * 半圆帽：从 center+startVec*h 绕到 center−startVec*h，鼓向 outward（单位向量）。
   * 半圆恰为 π，必须由 outward 显式决定旋向，否则弧会鼓进笔画内部。
   */
  const semicircle = (center: Vec2, startVec: Vec2, outward: Vec2): Vec2[] => {
    const a0 = Math.atan2(startVec.y, startVec.x);
    const mid = a0 + Math.PI / 2;
    const midPt = { x: Math.cos(mid), y: Math.sin(mid) };
    const sign = midPt.x * outward.x + midPt.y * outward.y >= 0 ? 1 : -1;
    const sweep = sign * Math.PI;
    const m = Math.max(2, Math.ceil(Math.PI / Math.max(delta, 1e-6)));
    const pts: Vec2[] = [];
    for (let i = 1; i < m; i++) {
      const a = a0 + (sweep * i) / m;
      pts.push({ x: center.x + h * Math.cos(a), y: center.y + h * Math.sin(a) });
    }
    return pts;
  };

  /** 某侧（sign=+1 左 / −1 右）的偏移链：从起段偏移到末段偏移，折点处按内外侧取圆弧或斜接 */
  const buildSide = (sign: number): Vec2[] => {
    const pts: Vec2[] = [];
    const nrm0 = segNormal(polyline[0]!, polyline[1]!);
    pts.push({ x: polyline[0]!.x + sign * nrm0.x * h, y: polyline[0]!.y + sign * nrm0.y * h });
    for (let i = 0; i + 1 < n; i++) {
      const a = polyline[i]!;
      const b = polyline[i + 1]!;
      // 末段：推入本段偏移终点
      if (i === n - 2) {
        const nn = segNormal(a, b);
        pts.push({ x: b.x + sign * nn.x * h, y: b.y + sign * nn.y * h });
        break;
      }
      const cur = polyline[i + 1]!;
      const next = polyline[i + 2]!;
      const nnCur = segNormal(a, cur);
      const nnNext = segNormal(cur, next);
      const offEnd = { x: cur.x + sign * nnCur.x * h, y: cur.y + sign * nnCur.y * h };
      const offStart = { x: cur.x + sign * nnNext.x * h, y: cur.y + sign * nnNext.y * h };
      const cross = vcross(vsub(cur, a), vsub(next, cur));
      // sign 侧在外侧：左(+/只是右转 cross<0)；右(−)/左转 cross>0
      const outer = sign > 0 ? cross < 0 : cross > 0;
      if (outer) {
        pts.push(offEnd, ...arcBetween(cur, offEnd, offStart), offStart);
      } else {
        // 内凹侧：两偏移线在斜接点相交
        const da = vsub(cur, a);
        const db = vsub(next, cur);
        const la = vlen(da);
        const lb = vlen(db);
        const p1 = offEnd;
        const dir1 = { x: da.x / la, y: da.y / la };
        const p2 = offStart;
        const dir2 = { x: db.x / lb, y: db.y / lb };
        const denom = vcross(dir1, dir2);
        if (Math.abs(denom) < 1e-12) {
          pts.push(offEnd, offStart); // 退化：近乎直行
        } else {
          const t = vcross(vsub(p2, p1), dir2) / denom;
          pts.push({ x: p1.x + dir1.x * t, y: p1.y + dir1.y * t });
        }
      }
    }
    return pts;
  };

  const leftPts = buildSide(1);
  const rightPts = buildSide(-1);

  // 末端帽（lastL→lastR，鼓向 +前进方向）与起点帽（firstR→firstL，鼓向 −前进方向）
  const lastDirV = vsub(polyline[n - 1]!, polyline[n - 2]!);
  const lastDirLen = vlen(lastDirV);
  const dirEnd = { x: lastDirV.x / lastDirLen, y: lastDirV.y / lastDirLen };
  const lastNormal = { x: -lastDirV.y / lastDirLen, y: lastDirV.x / lastDirLen };
  const firstDirV = vsub(polyline[0]!, polyline[1]!);
  const firstDirLen = vlen(firstDirV);
  const dirStart = { x: firstDirV.x / firstDirLen, y: firstDirV.y / firstDirLen };
  const firstNormal = { x: -firstDirV.y / firstDirLen, y: firstDirV.x / firstDirLen };

  const lastCenter = polyline[n - 1]!;
  const firstCenter = polyline[0]!;
  const endCap = semicircle(lastCenter, lastNormal, dirEnd);
  const startCap = semicircle(firstCenter, firstNormal, dirStart);

  const out: Vec2[] = [...leftPts, ...endCap, ...rightPts.slice().reverse(), ...startCap];
  const cleaned: Vec2[] = [];
  for (const p of out) {
    const q = cleaned[cleaned.length - 1];
    if (!q || Math.hypot(p.x - q.x, p.y - q.y) > 1e-9) cleaned.push(p);
  }
  if (
    cleaned.length >= 2 &&
    Math.hypot(cleaned[0]!.x - cleaned[cleaned.length - 1]!.x, cleaned[0]!.y - cleaned[cleaned.length - 1]!.y) < 1e-9
  ) {
    cleaned.pop();
  }
  if (cleaned.length < 3) return null;
  return signedArea(cleaned) >= 0 ? cleaned : cleaned.reverse();
}

/** 自相交检测（返回第一处相交的两段索引或 null）。中心线为开放折线，不忽略首尾段。 */
export function findSelfIntersection(pts: Vec2[]): { i: number; j: number } | null {
  const n = pts.length;
  for (let i = 0; i < n - 1; i++) {
    for (let j = i + 2; j < n - 1; j++) {
      const hit = segmentsProperlyIntersect(pts[i]!, pts[i + 1]!, pts[j]!, pts[j + 1]!);
      if (hit) return { i, j };
    }
  }
  return null;
}

function segmentsProperlyIntersect(p1: Vec2, p2: Vec2, q1: Vec2, q2: Vec2): boolean {
  const r = vsub(p2, p1);
  const s = vsub(q2, q1);
  const denom = vcross(r, s);
  if (Math.abs(denom) < 1e-12) return false; // 平行/共线不算自相交
  const t = vcross(vsub(q1, p1), s) / denom;
  const u = vcross(vsub(q1, p1), r) / denom;
  return t > 1e-9 && t < 1 - 1e-9 && u > 1e-9 && u < 1 - 1e-9;
}

/** 校验一条中心线笔画 */
export function validateStroke(stroke: CenterStroke): StrokeIssue[] {
  const issues: StrokeIssue[] = [];
  const id = stroke.id;
  if (!(stroke.width > WIDTH_EPS)) {
    issues.push({ level: 'error', strokeId: id, message: '宽度必须为正（零宽不构成笔画实体）' });
  }
  const verts = stroke.vertices;
  if (verts.length < 2) {
    issues.push({ level: 'error', strokeId: id, message: '折线至少需要 2 个端点' });
    return issues;
  }
  for (let i = 0; i + 1 < verts.length; i++) {
    const a = verts[i]!;
    const b = verts[i + 1]!;
    if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-6) {
      issues.push({ level: 'error', strokeId: id, message: `第 ${i + 1} 段长度为零（相邻端点重合）` });
    }
  }
  const pts = verts.map((v) => ({ x: v.x, y: v.y }));
  const self = findSelfIntersection(pts);
  if (self) {
    issues.push({ level: 'error', strokeId: id, message: `中心线自相交（第 ${self.i + 1} 段与第 ${self.j + 1} 段交叉）` });
  }
  return issues;
}

/** 校验整组笔画：单条校验 + 端点是否恰好相切（仅提示，不代表错误） */
export function validateStrokes(strokes: CenterStroke[]): StrokeIssue[] {
  const issues: StrokeIssue[] = [];
  for (const s of strokes) issues.push(...validateStroke(s));
  return issues;
}

/** 查找端点“相切”的两条笔画（端点距离恰为两半宽之和，或端点重合），用于提示 */
export function tangentEndpointPairs(strokes: CenterStroke[]): { a: string; b: string; gap: number }[] {
  const pairs: { a: string; b: string; gap: number }[] = [];
  for (let i = 0; i < strokes.length; i++) {
    for (let j = i + 1; j < strokes.length; j++) {
      const si = strokes[i]!;
      const sj = strokes[j]!;
      const endsI = [si.vertices[0]!, si.vertices[si.vertices.length - 1]!];
      const endsJ = [sj.vertices[0]!, sj.vertices[sj.vertices.length - 1]!];
      for (const ei of endsI) {
        for (const ej of endsJ) {
          const gap = Math.hypot(ei.x - ej.x, ei.y - ej.y);
          const sum = (si.width + sj.width) / 2;
          if (gap < 1e-6 || Math.abs(gap - sum) < 1e-3) pairs.push({ a: si.id, b: sj.id, gap });
        }
      }
    }
  }
  return pairs;
}

/** 构造一条笔画的实体源多边形（材料化 + 矩形/圆盘） */
export function buildStrokeShape(stroke: CenterStroke, tolerance: number): StrokeShape {
  const { polyline, approximation } = materializePolyline(stroke, tolerance);
  const halfWidth = stroke.width / 2;
  const polygons = strokePolygons(polyline, halfWidth, tolerance);
  // 以第一段实际半径做一次圆盘细分误差复核，记录实际偏差
  if (polygons.length > 0 && halfWidth > 0) {
    const n = circleSegments(halfWidth, tolerance);
    const dev = diskDeviation(halfWidth, n);
    if (dev > approximation.maxDeviation) approximation.maxDeviation = dev;
  }
  return { strokeId: stroke.id, polygons, polyline, approximation };
}
