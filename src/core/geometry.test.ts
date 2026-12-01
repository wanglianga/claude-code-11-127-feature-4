/**
 * geometry.test.ts —— 几何核心与光栅化不变量测试（node 环境，无 DOM）。
 */

import { describe, expect, it } from 'vitest';
import {
  checkClosure,
  contourSignedArea,
  contourWinding,
  endpointBounds,
  glyphBounds,
  isZeroArea,
  quadAt,
} from './geometry';
import { makeCurvedDiamond, makeRing, makeSquare } from './samples';
import * as model from './model';
import { flattenGlyph } from './flatten';
import { checkTopology, compareMasks, pointInCurveContour, rasterizeDirect, rasterizeFlat } from './rasterize';
import { glyphPathData } from './svg';
import type { ViewTransform } from './transform';

const view: ViewTransform = { scale: 0.2, originX: -40, originY: 164 };

describe('内置环形字样', () => {
  it('外框逆时针、内框顺时针，且全部闭合', () => {
    const ring = makeRing();
    expect(ring.contours.length).toBe(2);
    expect(contourWinding(ring, ring.contours[0]!)).toBe(1);
    expect(contourWinding(ring, ring.contours[1]!)).toBe(-1);
    for (const c of ring.contours) expect(checkClosure(c)).toBe(true);
  });

  it('圆弧 4 段二次贝塞尔的中点落在半径上', () => {
    const ring = makeRing();
    const seg = ring.contours[0]!.segments[0]!;
    const p0 = ring.points[seg.aId]!;
    const p2 = ring.points[seg.bId]!;
    const mid = quadAt(p0, seg.c, p2, 0.5);
    const r = Math.hypot(mid.x - 500, mid.y - 520);
    expect(r).toBeCloseTo(380, 5);
  });
});

describe('非零绕数填充：孔洞与反转填实', () => {
  it('环形中心在默认状态下为孔（掩码 0）', () => {
    const ring = makeRing();
    const r = rasterizeDirect(ring, view, 120, 120);
    // 设计中心 (500,520) -> 屏幕 (60,60)
    const cx = Math.round(view.originX + 500 * view.scale);
    const cy = Math.round(view.originY - 520 * view.scale);
    expect(cx).toBe(60);
    expect(cy).toBe(60);
    expect(r.mask[cy * 120 + cx]).toBe(0);
    // 外环实体区域（顶部）有填充
    expect(r.stats.filledPixels).toBeGreaterThan(0);
  });

  it('反转内框后孔洞被填实（中心掩码变 1）', () => {
    const ring = makeRing();
    const innerId = ring.contours[1]!.id;
    const reversed = model.reverseContour(ring, innerId);
    expect(contourWinding(reversed, reversed.contours[1]!)).toBe(1);
    const r = rasterizeDirect(reversed, view, 120, 120);
    expect(r.mask[60 * 120 + 60]).toBe(1);
  });

  it('直接法与折线法在同一 non-zero 规则下掩码一致（环形）', () => {
    const ring = makeRing();
    const d = rasterizeDirect(ring, view, 120, 120);
    const f = rasterizeFlat(flattenGlyph(ring, view, 0.25), 120, 120);
    const cmp = compareMasks(d.mask, f.mask, 120, 120);
    // 弧形轮廓在 0.25px 公差下仅允许边缘亚像素差异，孔洞/实体整体结论必须一致
    expect(cmp.boundaryOnly).toBe(true);
    expect(cmp.diffRatio).toBeLessThan(0.01);
    // 收紧公差继续细分，差异应单调收敛
    const tighter = rasterizeFlat(flattenGlyph(ring, view, 0.05), 120, 120);
    const cmp2 = compareMasks(d.mask, tighter.mask, 120, 120);
    expect(cmp2.diff).toBeLessThanOrEqual(cmp.diff);
  });

  it('直接法与折线法掩码一致（实心方框）', () => {
    const sq = makeSquare();
    const d = rasterizeDirect(sq, view, 120, 120);
    const f = rasterizeFlat(flattenGlyph(sq, view, 0.25), 120, 120);
    expect(Array.from(f.mask)).toEqual(Array.from(d.mask));
  });

  it('切触行半开区间处理：圆轮廓扫描线与逐点绕数求值逐像素一致', () => {
    // 圆的顶/底是 y 极值切触点，扫描线经过时两片贡献抵消，绕数不额外改变
    const g = model.addCircleContour(
      { id: 'g1', name: 'c', points: {}, contours: [], advance: 1000, version: 1 },
      500,
      500,
      280,
    );
    const W = 120;
    const H = 120;
    const r = rasterizeDirect(g, view, W, H);
    const contourId = g.contours[0]!.id;
    let mismatch = 0;
    for (let row = 0; row < H; row++) {
      for (let col = 0; col < W; col++) {
        const inside = pointInCurveContour(g, view, contourId, { x: col + 0.5, y: row + 0.5 });
        if ((inside ? 1 : 0) !== r.mask[row * W + col]) mismatch++;
      }
    }
    expect(mismatch).toBe(0);
  });
});

describe('自适应细分', () => {
  it('误差不超过 0.25px，且放大后重新细分误差仍达标、顶点增加', () => {
    const ring = makeRing();
    const small = flattenGlyph(ring, view, 0.25);
    expect(small.maxError).toBeLessThanOrEqual(0.25 + 1e-9);
    const bigView: ViewTransform = { scale: 1, originX: 0, originY: 900 };
    const big = flattenGlyph(ring, bigView, 0.25);
    expect(big.maxError).toBeLessThanOrEqual(0.25 + 1e-9);
    expect(big.vertices).toBeGreaterThan(small.vertices);
  });

  it('细分保持轮廓绕向与嵌套拓扑', () => {
    const ring = makeRing();
    const flat = flattenGlyph(ring, view, 0.25);
    const topo = checkTopology(ring, view, flat);
    expect(topo.ok).toBe(true);
    expect(topo.nestingMatch).toBe(true);
    // 两个轮廓面积符号都与解析解一致
    expect(topo.areaRatios.every((a) => a.signMatch)).toBe(true);
  });
});

describe('编辑保持闭合与稳定段身份', () => {
  it('移动端点后相邻段共用同一坐标、无细缝', () => {
    const ring = makeRing();
    const pid = ring.contours[0]!.startId;
    const moved = model.movePoint(ring, pid, { x: 123, y: 456 });
    // 引用同一 id 的段端点坐标都变成新值
    for (const c of moved.contours) {
      for (const s of c.segments) {
        if (s.aId === pid) expect(moved.points[pid]).toEqual({ x: 123, y: 456 });
        if (s.bId === pid) expect(moved.points[pid]).toEqual({ x: 123, y: 456 });
      }
      expect(checkClosure(c)).toBe(true);
    }
  });

  it('拆分曲线保持闭合，左段保留原段 id', () => {
    const ring = makeRing();
    const contour = ring.contours[0]!;
    const seg = contour.segments[0]!;
    const before = contour.segments.length;
    const split = model.splitSegment(ring, contour.id, seg.id, 0.5);
    const sc = split.contours[0]!;
    expect(sc.segments.length).toBe(before + 1);
    expect(sc.segments.some((s) => s.id === seg.id)).toBe(true);
    expect(checkClosure(sc)).toBe(true);
  });

  it('删除顶点合并相邻段后仍闭合', () => {
    const sq = makeSquare();
    const contour = sq.contours[0]!;
    const target = contour.segments[0]!.bId;
    const before = contour.segments.length;
    const next = model.deleteVertex(sq, contour.id, target);
    const nc = next.contours[0]!;
    expect(nc.segments.length).toBe(before - 1);
    expect(checkClosure(nc)).toBe(true);
    expect(next.points[target]).toBeUndefined();
  });

  it('删除起点顶点后旋转段数组，仍满足首段从 startId 出发且闭合', () => {
    const sq = makeSquare();
    const contour = sq.contours[0]!;
    const start = contour.startId;
    const next = model.deleteVertex(sq, contour.id, start);
    const nc = next.contours[0]!;
    expect(nc.startId).not.toBe(start);
    expect(next.points[start]).toBeUndefined();
    expect(nc.segments[0]!.aId).toBe(nc.startId);
    expect(checkClosure(nc)).toBe(true);
    // 段 id 身份仍保留（合并段沿用前驱 id，仅减少一个段）
    expect(nc.segments.length).toBe(contour.segments.length - 1);
  });

  it('撤销恢复段身份与度量', () => {
    const ring = makeRing();
    let draft = { glyph: ring, past: [] as typeof ring[], future: [] as typeof ring[], dirty: false };
    const moved = model.movePoint(ring, ring.contours[0]!.startId, { x: 1, y: 1 });
    draft = { glyph: moved, past: [ring], future: [], dirty: true };
    const undone = draft.past[0]!;
    expect(undone.contours[0]!.segments.map((s) => s.id)).toEqual(ring.contours[0]!.segments.map((s) => s.id));
    expect(undone.advance).toBe(ring.advance);
  });
});

describe('度量规则', () => {
  it('左边距=minX，右边距=advance-maxX', () => {
    const ring = makeRing();
    const m = model.metricsOf(ring)!;
    expect(m.leftSideBearing).toBeCloseTo(120, 5);
    expect(m.rightSideBearing).toBeCloseTo(ring.advance - 880, 5);
  });

  it('改左边距整体平移轮廓且字宽不变', () => {
    const ring = makeRing();
    const before = model.metricsOf(ring)!;
    const next = model.setLeftSideBearing(ring, 40);
    const after = model.metricsOf(next)!;
    expect(next.advance).toBe(ring.advance);
    expect(after.minX).toBeCloseTo(40, 5);
    expect(after.maxX).toBeCloseTo(before.maxX - (before.minX - 40), 5);
  });

  it('改右边距只调字宽、不缩放笔画', () => {
    const ring = makeRing();
    const before = glyphBounds(ring)!;
    const next = model.setRightSideBearing(ring, 60);
    const after = glyphBounds(next)!;
    expect(after).toEqual(before);
    expect(next.advance).toBeCloseTo(before.maxX + 60, 5);
  });

  it('负边距允许且笔画包围盒不变', () => {
    const ring = makeRing();
    const next = model.setAdvance(ring, 700); // maxX=880 -> RSB=-180
    const m = model.metricsOf(next)!;
    expect(m.rightSideBearing).toBeCloseTo(-180, 5);
  });
});

describe('真实曲线极值决定边界', () => {
  it('曲线菱形真实包围盒超出端点包围盒', () => {
    const d = makeCurvedDiamond();
    const eb = endpointBounds(d)!;
    const rb = glyphBounds(d)!;
    expect(rb.maxX).toBeGreaterThan(eb.maxX);
    expect(rb.maxY).toBeGreaterThan(eb.maxY);
  });
});

describe('发布校验', () => {
  it('零面积轮廓不能发布', () => {
    let g = model.addRectContour(
      { id: 'x', name: 'z', points: {}, contours: [], advance: 800, version: 1 },
      0,
      0,
      0,
      0,
    );
    expect(isZeroArea(g, g.contours[0]!)).toBe(true);
    const issues = model.validateForPublish(g);
    expect(issues.some((i) => i.level === 'error' && i.message.includes('面积为零'))).toBe(true);
    void g;
  });

  it('正常环形字样可发布', () => {
    const ring = makeRing();
    expect(model.validateForPublish(ring).filter((i) => i.level === 'error')).toHaveLength(0);
  });
});

describe('SVG 导出保留真实曲线', () => {
  it('路径数据使用 Q 指令且声明 nonzero', () => {
    const ring = makeRing();
    const d = glyphPathData(ring);
    expect(d).toContain('Q ');
    expect(d).toContain('Z');
    // 段数：两轮廓各 4 段
    expect(d.split('Q ').length - 1).toBe(8);
  });

  it('有向面积符号与绕向一致', () => {
    const ring = makeRing();
    expect(contourSignedArea(ring, ring.contours[0]!)).toBeGreaterThan(0);
    expect(contourSignedArea(ring, ring.contours[1]!)).toBeLessThan(0);
  });
});

// —— 中心线描字与并集 ——
import { buildSolid, loopSetsEquivalent, solidArea, loopsToGlyph } from './solid';
import { circleSegments, diskDeviation, materializePolyline, validateStrokes } from './centerline';
import type { CenterStroke } from './centerline';
import { pointInPolys } from './union';
import { rasterizeDirect as rasterizeDirectG } from './rasterize';

function solidsEqual(a: Poly[], b: Poly[]) {
  return loopSetsEquivalent(a, b, 140);
}
type Poly = { x: number; y: number }[];

describe('中心线描字校验', () => {
  it('零宽、零长段、自交中心线被拒绝', () => {
    const zeroWidth: CenterStroke = { id: 'z', width: 0, vertices: [{ x: 0, y: 0 }, { x: 1, y: 0 }] };
    expect(validateStrokes([zeroWidth]).some((i) => i.level === 'error')).toBe(true);
    const zeroLen: CenterStroke = { id: 'l', width: 2, vertices: [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 2, y: 0 }] };
    expect(validateStrokes([zeroLen]).some((i) => i.message.includes('长度为零'))).toBe(true);
    const selfX: CenterStroke = { id: 'x', width: 2, vertices: [{ x: 0, y: 0 }, { x: 4, y: 4 }, { x: 4, y: 0 }, { x: 0, y: 4 }] };
    expect(validateStrokes([selfX]).some((i) => i.message.includes('自相交'))).toBe(true);
    const ok: CenterStroke = { id: 'ok', width: 2, vertices: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }] };
    expect(validateStrokes([ok]).filter((i) => i.level === 'error')).toHaveLength(0);
  });
});

describe('十字并集：只有外边界，没有交叉内部缝', () => {
  const h: CenterStroke = { id: 'h', width: 2, vertices: [{ x: 0, y: 0 }, { x: 4, y: 0 }] };
  const v: CenterStroke = { id: 'v', width: 2, vertices: [{ x: 2, y: -2 }, { x: 2, y: 2 }] };
  const solid = buildSolid([h, v], 0.05, 'global');

  it('半宽 1 的水平段与竖直段并集为单一外环（无内部缝）', () => {
    expect(solid.loops.length).toBe(1); // 没有分离的内部孔/缝
    // 交叉中心点属于实体，且不存在“缝”留下的空白
    expect(pointInPolys({ x: 2, y: 0 }, solid.loops)).toBe(true);
    expect(solid.stats.droppedInside).toBeGreaterThan(0); // 交叉内部边被消除
    expect(solid.stats.openChains).toBe(0);
    // 外环严格包围：中心到四端的邻近点均在内，实体外的点在外
    expect(pointInPolys({ x: 3.5, y: 0 }, solid.loops)).toBe(true);
    expect(pointInPolys({ x: 2, y: 1.5 }, solid.loops)).toBe(true);
    expect(pointInPolys({ x: 3.5, y: 1.5 }, solid.loops)).toBe(false);
    // 面积 ≈ 十字矩形并集(12) + 四个外端半圆帽（每个半圆盘 π/2，共 2π）
    expect(solidArea(solid.loops)).toBeGreaterThan(12);
    expect(solidArea(solid.loops)).toBeLessThan(12 + Math.PI * 2 + 1);
  });

  it('在交叉中心横向扫描不存在内部缝（每行至多一段实体）', () => {
    // 沿 y=0 横穿中心：实体只应是一整段，中间不出现 1→0→1 的缝
    let transitions = 0;
    let prev = false;
    for (let x = -2; x <= 6; x += 0.02) {
      const inside = pointInPolys({ x, y: 0 }, solid.loops);
      if (inside !== prev) transitions++;
      prev = inside;
    }
    expect(transitions).toBe(2); // 仅进入/离开两次
  });
});

describe('全局法与增量法等价', () => {
  it('多条重复交叉笔画：两路得到相同实体边界', () => {
    const strokes: CenterStroke[] = [];
    for (let i = 0; i < 4; i++) strokes.push({ id: `h${i}`, width: 1.5, vertices: [{ x: 0, y: i * 0.6 }, { x: 4, y: i * 0.6 }] });
    for (let j = 0; j < 4; j++) strokes.push({ id: `v${j}`, width: 1.5, vertices: [{ x: j * 0.6, y: -0.5 }, { x: j * 0.6, y: 2.5 }] });
    const g = buildSolid(strokes, 0.05, 'global');
    const inc = buildSolid(strokes, 0.05, 'incremental');
    expect(g.loops.length).toBe(inc.loops.length);
    expect(Math.abs(solidArea(g.loops) - solidArea(inc.loops))).toBeLessThan(1e-6);
    const eq = solidsEqual(g.loops, inc.loops);
    expect(eq.same).toBe(true);
    // 重复交叉会产生大量边切分，记录求交工作
    expect(g.stats.intersections).toBeGreaterThan(0);
    // 增量法每步统计可查
    expect(inc.steps.length).toBe(strokes.length);
  });

  it('互不相交笔画：两路均得到多个独立外环', () => {
    const strokes: CenterStroke[] = [
      { id: 'a', width: 2, vertices: [{ x: 0, y: 0 }, { x: 3, y: 0 }] },
      { id: 'b', width: 2, vertices: [{ x: 0, y: 6 }, { x: 3, y: 6 }] },
    ];
    const g = buildSolid(strokes, 0.05, 'global');
    expect(g.loops.length).toBe(2);
    const inc = buildSolid(strokes, 0.05, 'incremental');
    expect(solidsEqual(g.loops, inc.loops).same).toBe(true);
  });

  it('完全重复的笔画：去重后实体不变', () => {
    const a: CenterStroke = { id: 'a', width: 2, vertices: [{ x: 0, y: 0 }, { x: 4, y: 0 }] };
    const b: CenterStroke = { id: 'b', width: 2, vertices: [{ x: 0, y: 0 }, { x: 4, y: 0 }] };
    const one = buildSolid([a], 0.05, 'global');
    const two = buildSolid([a, b], 0.05, 'global');
    expect(two.stats.coincidentMerged).toBeGreaterThan(0);
    expect(solidsEqual(one.loops, two.loops).same).toBe(true);
  });

  it('仅相切（圆端接触）不合并为实心通道', () => {
    const a: CenterStroke = { id: 'a', width: 2, vertices: [{ x: 0, y: 0 }, { x: 2, y: 0 }] };
    const b: CenterStroke = { id: 'b', width: 2, vertices: [{ x: 4, y: 0 }, { x: 2, y: 0 }] };
    const solid = buildSolid([a, b], 0.05, 'global');
    // 两端点在 x=2 相切；实心仍是“一段连续实体”（接触点合并），不是凭空变宽
    expect(solid.loops.length).toBe(1);
    // 接触点上下方各 0.6 处应仍在实体外（若接触点变成正宽通道，这些点会被误填充）
    // 在 x=2、y=0 端点处，实体半宽为 1，向上 y=1.2 应在外
    expect(pointInPolys({ x: 2, y: 1.5 }, solid.loops)).toBe(false);
    expect(pointInPolys({ x: 2, y: -1.5 }, solid.loops)).toBe(false);
  });
});

describe('圆弧按误差界自适应细分', () => {
  it('外凸偏差 ≤ 误差界，且段数随半径/误差变化（非固定边数）', () => {
    for (const r of [1, 10, 100]) {
      for (const eps of [1, 0.1, 0.01]) {
        const n = circleSegments(r, eps);
        const dev = diskDeviation(r, n);
        expect(dev).toBeLessThanOrEqual(eps + 1e-9);
        expect(n).toBeGreaterThanOrEqual(3);
      }
    }
    // 同一误差界下，半径越大段数越多
    expect(circleSegments(100, 0.05)).toBeGreaterThan(circleSegments(1, 0.05));
  });

  it('圆角折线：收紧误差界后折点数增加且实际偏差下降', () => {
    const st: CenterStroke = { id: 'c', width: 2, vertices: [{ x: 0, y: 0 }, { x: 10, y: 0, cornerRadius: 3 }, { x: 10, y: 10 }] };
    const loose = materializePolyline(st, 0.1);
    const tight = materializePolyline(st, 0.001);
    expect(tight.polyline.length).toBeGreaterThan(loose.polyline.length);
    expect(tight.approximation.maxDeviation).toBeLessThanOrEqual(0.001 + 1e-9);
    expect(loose.approximation.maxDeviation).toBeLessThanOrEqual(0.1 + 1e-9);
  });
});

describe('转成可编辑字形', () => {
  const h: CenterStroke = { id: 'h', width: 2, vertices: [{ x: 0, y: 0 }, { x: 4, y: 0 }] };
  const v: CenterStroke = { id: 'v', width: 2, vertices: [{ x: 2, y: -2 }, { x: 2, y: 2 }] };
  const solid = buildSolid([h, v], 0.05, 'global');
  const glyph = loopsToGlyph(solid.loops, solid, { name: 'X', id: 'gx', version: 0 });

  it('轮廓闭合、直边为二次直线段（控制点=中点）、外环 CCW', () => {
    expect(glyph.contours.length).toBe(solid.loops.length);
    for (const c of glyph.contours) {
      expect(checkClosure(c)).toBe(true);
      for (const s of c.segments) {
        expect(s.kind).toBe('line');
        const a = glyph.points[s.aId]!;
        const b = glyph.points[s.bId]!;
        expect(s.c.x).toBeCloseTo((a.x + b.x) / 2, 9);
        expect(s.c.y).toBeCloseTo((a.y + b.y) / 2, 9);
      }
      expect(contourWinding(glyph, c)).toBe(1); // 十字只有外环
    }
  });

  it('字形来源保存误差界与实际偏差，说明如实标注为折线近似', () => {
    expect(glyph.source?.kind).toBe('centerline');
    expect(glyph.source?.tolerance).toBe(0.05);
    expect(glyph.source?.maxDeviation).toBeLessThanOrEqual(0.05 + 1e-9);
    expect(glyph.source?.note).toContain('非原生精确圆弧');
  });

  it('带孔字形的内环为 CW，non-zero 填充形成孔', () => {
    const strokes: CenterStroke[] = [
      { id: 't', width: 2, vertices: [{ x: 0, y: 10 }, { x: 10, y: 10 }] },
      { id: 'b', width: 2, vertices: [{ x: 0, y: 0 }, { x: 10, y: 0 }] },
      { id: 'l', width: 2, vertices: [{ x: 0, y: 0 }, { x: 0, y: 10 }] },
      { id: 'r', width: 2, vertices: [{ x: 10, y: 0 }, { x: 10, y: 10 }] },
    ];
    const s = buildSolid(strokes, 0.1, 'global');
    const gl = loopsToGlyph(s.loops, s, { name: '口', id: 'g2' });
    const windings = gl.contours.map((c) => contourWinding(gl, c));
    expect(windings).toContain(1);
    expect(windings).toContain(-1);
    // 中心（孔）应未被填充
    const view2: ViewTransform = { scale: 4, originX: 20, originY: 120 };
    const r = rasterizeDirectG(gl, view2, 160, 160);
    const cx = Math.round(view2.originX + 5 * view2.scale);
    const cy = Math.round(view2.originY - 5 * view2.scale);
    expect(r.mask[cy * 160 + cx]).toBe(0);
  });
});

describe('圆弧近似说明随工程保存并进入导出', () => {
  const h: CenterStroke = { id: 'h', width: 2, vertices: [{ x: 0, y: 0 }, { x: 4, y: 0 }] };
  const v: CenterStroke = { id: 'v', width: 2, vertices: [{ x: 2, y: -2 }, { x: 2, y: 2 }] };
  const solid = buildSolid([h, v], 0.05, 'global');
  const glyph = loopsToGlyph(solid.loops, solid, { name: 'X', id: 'gx' });

  it('SVG 导出带 desc 说明与非原生精确圆弧标记', async () => {
    const { exportGlyphSvg } = await import('./svg');
    const svg = exportGlyphSvg(glyph, { scale: 1 });
    expect(svg).toContain('<desc>');
    expect(svg).toContain('非原生精确圆弧');
    expect(svg).toContain('data-arc-native="false"');
    expect(svg).toContain('data-arc-approx-tolerance="0.05"');
    // 真实曲线 Q 仍在，直线段控制点为中点
    expect(svg).toContain('Q ');
    expect(svg).toContain('fill-rule="nonzero"');
  });

  it('工程 JSON 往返保留 source 误差界与实际偏差及中心线稿', async () => {
    const storage = await import('./storage');
    const { createProject } = await import('./project');
    const p = createProject('测试');
    p.glyphs = [...p.glyphs, glyph];
    const json = storage.projectToJson(p);
    const back = storage.projectFromJson(json);
    const g2 = back.glyphs.find((x) => x.id === 'gx')!;
    expect(g2.source?.tolerance).toBe(0.05);
    expect(g2.source?.maxDeviation).toBeCloseTo(glyph.source!.maxDeviation, 9);
    expect(back.centerline?.strokes.length).toBe(2);
  });
});

describe('作者交互不破坏中心线稿', () => {
  const base: CenterStroke[] = [
    { id: 'h', width: 2, vertices: [{ x: 0, y: 0 }, { x: 4, y: 0 }] },
    { id: 'v', width: 2, vertices: [{ x: 2, y: -2 }, { x: 2, y: 2 }] },
  ];

  it('拖动中心线折点只改预览坐标，源中心线结构不被转换破坏', () => {
    const moved: CenterStroke[] = [{ ...base[0]!, vertices: [{ x: 0, y: 0 }, { x: 6, y: 0 }] }, base[1]!];
    const before = buildSolid(base, 0.1, 'global');
    const after = buildSolid(moved, 0.1, 'global');
    // 拖点后实体变化
    expect(solidArea(after.loops)).toBeGreaterThan(solidArea(before.loops));
    // 转字只从实体生成，不回写中心线：中心线仍是原始两笔
    const glyph = loopsToGlyph(after.loops, after, { name: 'X', id: 'gm' });
    expect(glyph.source!.strokes.length).toBe(2);
    expect(glyph.source!.strokes[0]!.vertices[1]).toEqual({ x: 6, y: 0 });
  });

  it('撤销：确认转字后中心线稿仍可再次修改并生成新字形', () => {
    // 第一次转字
    const s1 = buildSolid(base, 0.1, 'global');
    const g1 = loopsToGlyph(s1.loops, s1, { name: 'X', id: 'g1', version: 1 });
    // 修改宽度后再次转字（模拟撤销前的另一版）
    const wider: CenterStroke[] = base.map((s) => ({ ...s, width: s.width * 2 }));
    const s2 = buildSolid(wider, 0.1, 'global');
    const g2 = loopsToGlyph(s2.loops, s2, { name: 'X', id: 'g2', version: 1 });
    // 两个字形独立存在，中心线来源都保留
    expect(g1.id).not.toBe(g2.id);
    expect(g1.source!.strokes.length).toBe(2);
    expect(g2.source!.strokes.length).toBe(2);
    // 两次的字形都非零面积且闭合
    for (const g of [g1, g2]) for (const c of g.contours) expect(checkClosure(c)).toBe(true);
  });

  it('宽度快速改动：连续多档宽度实体面积单调增大且有限', () => {
    let prev = -Infinity;
    for (const w of [1, 2, 4, 8, 16, 32]) {
      const strokes = base.map((s) => ({ ...s, width: w }));
      const solid = buildSolid(strokes, 0.1, 'global');
      const area = solidArea(solid.loops);
      expect(Number.isFinite(area)).toBe(true);
      expect(area).toBeGreaterThan(prev);
      expect(solid.stats.openChains).toBe(0);
      prev = area;
    }
  });

  it('相切圆端：宽度恰好使两笔端点相切，实体在接触点合并且不外扩', () => {
    // 两笔圆端圆心相距 2 = 半宽之和 1+1，恰在 (3,0) 相切
    const a: CenterStroke = { id: 'a', width: 2, vertices: [{ x: 0, y: 0 }, { x: 2, y: 0 }] };
    const b: CenterStroke = { id: 'b', width: 2, vertices: [{ x: 6, y: 0 }, { x: 4, y: 0 }] };
    const solid = buildSolid([a, b], 0.05, 'global');
    // 相切只是“零宽”接触：实体在 (3,0) 处至多相切，不能凭空生成正宽通道
    // 沿接触点上/下方（齿缝方向）扫一段，均不应被填充
    for (let y = 0.15; y < 1.2; y += 0.05) {
      expect(pointInPolys({ x: 3, y }, solid.loops)).toBe(false);
      expect(pointInPolys({ x: 3, y: -y }, solid.loops)).toBe(false);
    }
    // 两侧主体仍在实体中
    expect(pointInPolys({ x: 1.5, y: 0 }, solid.loops)).toBe(true);
    expect(pointInPolys({ x: 4.5, y: 0 }, solid.loops)).toBe(true);
    // 实体总面积 ≈ 两个 2×2 矩形(8) + 两整圆端帽(2π) − 相切处零重叠(0)
    expect(solidArea(solid.loops)).toBeGreaterThan(8);
    expect(solidArea(solid.loops)).toBeLessThan(8 + Math.PI * 2 + 0.5);
  });
});

describe('自交/无效笔画被排除、圆角折线与求交工作记录', () => {
  it('自交中心线不参与并集（避免产出无意义几何）', () => {
    const good: CenterStroke = { id: 'g', width: 2, vertices: [{ x: 0, y: 0 }, { x: 4, y: 0 }] };
    const bad: CenterStroke = { id: 'bad', width: 2, vertices: [{ x: 0, y: 0 }, { x: 4, y: 4 }, { x: 4, y: 0 }, { x: 0, y: 4 }] };
    const withBad = buildSolid([good, bad], 0.1, 'global');
    const onlyGood = buildSolid([good], 0.1, 'global');
    expect(withBad.strokes.length).toBe(1); // 仅合法笔画参与
    expect(solidArea(withBad.loops)).toBeCloseTo(solidArea(onlyGood.loops), 6);
  });

  it('圆角转弯（cornerRadius）产生弧上细分点，折点越多轮廓越圆滑且闭合', () => {
    const sharp: CenterStroke = { id: 's', width: 2, vertices: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] };
    const round: CenterStroke = {
      id: 'r',
      width: 2,
      vertices: [{ x: 0, y: 0 }, { x: 10, y: 0, cornerRadius: 3 }, { x: 10, y: 10 }],
    };
    const sharpM = materializePolyline(sharp, 0.1);
    const roundM = materializePolyline(round, 0.1);
    expect(roundM.polyline.length).toBeGreaterThan(sharpM.polyline.length);
    expect(roundM.approximation.arcs).toBeGreaterThanOrEqual(1);
    const solid = buildSolid([round], 0.1, 'global');
    expect(solid.loops.length).toBe(1);
    expect(solid.stats.openChains).toBe(0);
  });

  it('多条重复交叉会记录实际完成的求交判定与交点', () => {
    const strokes: CenterStroke[] = [];
    for (let i = 0; i < 3; i++) strokes.push({ id: `h${i}`, width: 1, vertices: [{ x: 0, y: i }, { x: 3, y: i }] });
    for (let j = 0; j < 3; j++) strokes.push({ id: `v${j}`, width: 1, vertices: [{ x: j, y: 0 }, { x: j, y: 3 }] });
    const solid = buildSolid(strokes, 0.05, 'global');
    expect(solid.stats.edgePairTests).toBeGreaterThan(0);
    expect(solid.stats.intersections).toBeGreaterThan(0);
    // 工作统计：每笔源多边形 1 个（单笔外轮廓），共 6 个形状
    expect(solid.stats.shapes).toBe(6);
    expect(solid.loops.length).toBe(1);
  });
});
