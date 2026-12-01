/**
 * samples.ts —— 自带几何字样。
 *
 * 设计空间：1000 单位字身，y 向上，基线 y=0。
 * 圆/弧用 4 段二次贝塞尔近似，控制系数 q = √2 − 0.5 ≈ 0.9142，
 * 使每段中点精确落在圆弧上。
 * 环形字样：外框逆时针（CCW，正面积），内框顺时针（CW，负面积），
 * 非零绕数填充后内框自然形成孔洞；反转内框则孔洞填实。
 */

import type { Contour, Glyph, Pt, QuadSeg } from './geometry';
import { mid } from './geometry';
import { seededId } from './ids';

export const UPM = 1000;
const Q = Math.SQRT2 - 0.5; // 二次贝塞尔圆弧控制系数

interface LoopSpec {
  /** 轮廓起点（on-curve） */
  start: Pt;
  /** 按顺序的段：控制点 + 终点 */
  segs: { c: Pt; b: Pt }[];
  /** 期望绕向，仅用于构造后自检注释 */
  orientation: 'ccw' | 'cw';
}

let idCounter = 0;
function nextId(prefix: string): string {
  idCounter += 1;
  return seededId(prefix, idCounter);
}

/** 由环规格构造字形（点表去重、相邻段共用点 id） */
function buildGlyph(name: string, loops: LoopSpec[], advance: number): Glyph {
  const points: Record<string, Pt> = {};
  const contours: Contour[] = [];

  for (const loop of loops) {
    const startId = nextId('pt');
    points[startId] = loop.start;
    const segments: QuadSeg[] = [];
    let prevId = startId;
    loop.segs.forEach((s, i) => {
      const isLast = i === loop.segs.length - 1;
      const endId = isLast ? startId : nextId('pt');
      if (!isLast) points[endId] = s.b;
      const chordMid = mid(points[prevId]!, points[endId]!);
      const isLine = Math.hypot(s.c.x - chordMid.x, s.c.y - chordMid.y) < 1e-9;
      segments.push({
        id: nextId('seg'),
        aId: prevId,
        bId: endId,
        c: isLine ? chordMid : s.c,
        kind: isLine ? 'line' : 'curve',
      });
      prevId = endId;
    });
    contours.push({ id: nextId('ct'), startId, segments });
  }

  return { id: nextId('g'), name, points, contours, advance, version: 1 };
}

/** 圆环（环形字样）：外 CCW + 内 CW，默认中心 (500,520) */
export function makeRing(name = 'O', rOuter = 380, rInner = 205, advance = 900): Glyph {
  const cx = 500;
  const cy = 520;
  const outer: LoopSpec = {
    orientation: 'ccw',
    start: { x: cx + rOuter, y: cy },
    segs: [
      { c: { x: cx + Q * rOuter, y: cy + Q * rOuter }, b: { x: cx, y: cy + rOuter } },
      { c: { x: cx - Q * rOuter, y: cy + Q * rOuter }, b: { x: cx - rOuter, y: cy } },
      { c: { x: cx - Q * rOuter, y: cy - Q * rOuter }, b: { x: cx, y: cy - rOuter } },
      { c: { x: cx + Q * rOuter, y: cy - Q * rOuter }, b: { x: cx + rOuter, y: cy } },
    ],
  };
  const ri = rInner;
  const inner: LoopSpec = {
    orientation: 'cw',
    start: { x: cx + ri, y: cy },
    segs: [
      { c: { x: cx + Q * ri, y: cy - Q * ri }, b: { x: cx, y: cy - ri } },
      { c: { x: cx - Q * ri, y: cy - Q * ri }, b: { x: cx - ri, y: cy } },
      { c: { x: cx - Q * ri, y: cy + Q * ri }, b: { x: cx, y: cy + ri } },
      { c: { x: cx + Q * ri, y: cy + Q * ri }, b: { x: cx + ri, y: cy } },
    ],
  };
  return buildGlyph(name, [outer, inner], advance);
}

/** 实心方框（单 CCW 直线环） */
export function makeSquare(name = '■', half = 360, advance = 880): Glyph {
  const cx = 500;
  const cy = 500;
  const x0 = cx - half;
  const x1 = cx + half;
  const y0 = cy - half;
  const y1 = cy + half;
  const loop: LoopSpec = {
    orientation: 'ccw',
    start: { x: x0, y: y0 },
    segs: [
      { c: mid({ x: x0, y: y0 }, { x: x0, y: y1 }), b: { x: x0, y: y1 } },
      { c: mid({ x: x0, y: y1 }, { x: x1, y: y1 }), b: { x: x1, y: y1 } },
      { c: mid({ x: x1, y: y1 }, { x: x1, y: y0 }), b: { x: x1, y: y0 } },
      { c: mid({ x: x1, y: y0 }, { x: x0, y: y0 }), b: { x: x0, y: y0 } },
    ],
  };
  return buildGlyph(name, [loop], advance);
}

/**
 * 曲线菱形（4 个轴向端点 + 外凸二次弧，单 CCW 环）。
 * 用于“控制点拉出端点包围盒，真实曲线极值决定边界”的检验：
 * 控制点沿对角线外推到系数 k>1，超出四个尖点构成的端点包围盒，
 * 真实曲线的内部极值因此比任何端点都更靠外。
 */
export function makeCurvedDiamond(name = '◇', r = 360, k = 1.15, advance = 900): Glyph {
  const cx = 500;
  const cy = 500;
  const east = { x: cx + r, y: cy };
  const north = { x: cx, y: cy + r };
  const west = { x: cx - r, y: cy };
  const south = { x: cx, y: cy - r };
  const e = k * r;
  // 每段控制点沿该象限对角线外推到端点包围盒之外
  const loop: LoopSpec = {
    orientation: 'ccw',
    start: east,
    segs: [
      { c: { x: cx + e, y: cy + e }, b: north },
      { c: { x: cx - e, y: cy + e }, b: west },
      { c: { x: cx - e, y: cy - e }, b: south },
      { c: { x: cx + e, y: cy - e }, b: east },
    ],
  };
  return buildGlyph(name, [loop], advance);
}

/** 双环相叠字样：两个部分重叠的 CCW 圆，检验重叠区域非零绕数仍填充 */
export function makeOverlap(name = '8', advance = 980): Glyph {
  const left = makeCircleLoop(380, 560, 240);
  const right = makeCircleLoop(640, 460, 240);
  return buildGlyph(name, [left, right], advance);
}

function makeCircleLoop(cx: number, cy: number, r: number): LoopSpec {
  return {
    orientation: 'ccw',
    start: { x: cx + r, y: cy },
    segs: [
      { c: { x: cx + Q * r, y: cy + Q * r }, b: { x: cx, y: cy + r } },
      { c: { x: cx - Q * r, y: cy + Q * r }, b: { x: cx - r, y: cy } },
      { c: { x: cx - Q * r, y: cy - Q * r }, b: { x: cx, y: cy - r } },
      { c: { x: cx + Q * r, y: cy - Q * r }, b: { x: cx + r, y: cy } },
    ],
  };
}

/** 内置字样工程的初始字形集 */
export function builtinGlyphs(): Glyph[] {
  return [makeRing(), makeSquare(), makeCurvedDiamond(), makeOverlap()];
}

/** 内置中心线描字样稿：一笔“十”字，演示并集外轮廓（宽度 120，设计单位） */
export function builtinCenterlineStrokes(): { id: string; width: number; vertices: { x: number; y: number }[] }[] {
  return [
    { id: 'sample_h', width: 120, vertices: [{ x: 220, y: 500 }, { x: 780, y: 500 }] },
    { id: 'sample_v', width: 120, vertices: [{ x: 500, y: 220 }, { x: 500, y: 780 }] },
  ];
}
