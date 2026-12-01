/**
 * canvasRender.ts —— Canvas 渲染。
 *
 * 与 SVG 共用 ViewTransform（y 向上）。提供三种层次：
 *  1) 矢量轮廓层：直接用 ctx.quadraticCurveTo 画真实二次曲线（编辑器用）；
 *  2) 折线层：画自适应细分结果（核对细分几何用）；
 *  3) 光栅层：把 non-zero 扫描线掩码写入 ImageData（双策略填充验证用）。
 * 设计→屏幕的轴向变换与 svg.ts 完全一致。
 */

import type { Glyph, QuadSeg } from './geometry';
import { applyToCanvas, toScreen, type ViewTransform } from './transform';
import type { FlattenResult } from './flatten';
import type { RasterResult } from './rasterize';

/** 画真实二次曲线轮廓（不填充或用平台 non-zero 填充） */
export function drawGlyphVector(
  ctx: CanvasRenderingContext2D,
  glyph: Glyph,
  view: ViewTransform,
  options: { stroke?: string; fill?: string; lineWidth?: number } = {},
): void {
  ctx.save();
  applyToCanvas(ctx, view);
  ctx.beginPath();
  for (const contour of glyph.contours) {
    const start = glyph.points[contour.startId]!;
    ctx.moveTo(start.x, start.y);
    for (const seg of contour.segments) {
      const c = seg.c;
      const b = glyph.points[seg.bId]!;
      ctx.quadraticCurveTo(c.x, c.y, b.x, b.y);
    }
    ctx.closePath();
  }
  if (options.fill) {
    ctx.fillStyle = options.fill;
    ctx.fill('nonzero');
  }
  if (options.stroke) {
    ctx.strokeStyle = options.stroke;
    ctx.lineWidth = (options.lineWidth ?? 1.5) / view.scale;
    ctx.stroke();
  }
  ctx.restore();
}

/** 画细分折线（屏幕坐标直接画，不再施加设计变换） */
export function drawFlatPolygons(
  ctx: CanvasRenderingContext2D,
  flat: FlattenResult,
  options: { stroke?: string; fill?: string } = {},
): void {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  for (const fc of flat.contours) {
    ctx.beginPath();
    fc.pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.closePath();
    if (options.fill) {
      ctx.fillStyle = options.fill;
      ctx.fill('nonzero');
    }
    if (options.stroke) {
      ctx.strokeStyle = options.stroke;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }
  ctx.restore();
}

/** 把扫描线掩码写入 ImageData（双策略结果可视化，确认孔不被填死） */
export function drawMask(ctx: CanvasRenderingContext2D, raster: RasterResult, color: [number, number, number] = [17, 17, 17]): void {
  const img = ctx.createImageData(raster.width, raster.height);
  const [r, g, b] = color;
  for (let i = 0; i < raster.mask.length; i++) {
    if (raster.mask[i] === 1) {
      img.data[i * 4] = r;
      img.data[i * 4 + 1] = g;
      img.data[i * 4 + 2] = b;
      img.data[i * 4 + 3] = 255;
    }
  }
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.putImageData(img, 0, 0);
  ctx.restore();
}

/** 画编辑器控制点/端点/控制柄（屏幕坐标） */
export function drawHandles(
  ctx: CanvasRenderingContext2D,
  glyph: Glyph,
  view: ViewTransform,
  selected: { pointId?: string; segId?: string },
): void {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  // 控制柄连线
  ctx.strokeStyle = '#9aa5b1';
  ctx.lineWidth = 1;
  for (const contour of glyph.contours) {
    for (const seg of contour.segments) {
      const a = toScreen(view, glyph.points[seg.aId]!);
      const c = toScreen(view, seg.c);
      const b = toScreen(view, glyph.points[seg.bId]!);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(c.x, c.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
  }

  // 控制点（菱形）
  for (const contour of glyph.contours) {
    for (const seg of contour.segments) {
      const c = toScreen(view, seg.c);
      const active = selected.segId === seg.id;
      ctx.fillStyle = active ? '#d97706' : '#f59e0b';
      ctx.beginPath();
      ctx.moveTo(c.x, c.y - 5);
      ctx.lineTo(c.x + 5, c.y);
      ctx.lineTo(c.x, c.y + 5);
      ctx.lineTo(c.x - 5, c.y);
      ctx.closePath();
      ctx.fill();
    }
  }

  // 端点（圆），共用点只画一次
  const drawn = new Set<string>();
  for (const contour of glyph.contours) {
    for (const id of [contour.startId, ...contour.segments.map((s: QuadSeg) => s.bId)]) {
      if (drawn.has(id)) continue;
      drawn.add(id);
      const p = toScreen(view, glyph.points[id]!);
      const active = selected.pointId === id;
      ctx.fillStyle = active ? '#1d4ed8' : '#2563eb';
      ctx.beginPath();
      ctx.arc(p.x, p.y, active ? 6 : 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }
  ctx.restore();
}

/** 画推进框与左右边距参考线 */
export function drawMetricsGuides(ctx: CanvasRenderingContext2D, glyph: Glyph, view: ViewTransform): void {
  ctx.save();
  applyToCanvas(ctx, view);
  ctx.strokeStyle = '#cbd5e1';
  ctx.setLineDash([6 / view.scale, 6 / view.scale]);
  ctx.lineWidth = 1 / view.scale;
  // 推进框：x=0 与 x=advance，纵向跨设计 y 范围
  const y0 = -200;
  const y1 = 1200;
  for (const x of [0, glyph.advance]) {
    ctx.beginPath();
    ctx.moveTo(x, y0);
    ctx.lineTo(x, y1);
    ctx.stroke();
  }
  ctx.restore();
}

/** 填充实体边界环（外环/孔环一起，按 nonzero；环已按内部在左整理） */
export function drawSolidLoops(
  ctx: CanvasRenderingContext2D,
  loops: { x: number; y: number }[][],
  view: ViewTransform,
  options: { fill?: string; stroke?: string; lineWidth?: number } = {},
): void {
  if (loops.length === 0) return;
  ctx.save();
  applyToCanvas(ctx, view);
  ctx.beginPath();
  for (const loop of loops) {
    if (loop.length < 2) continue;
    ctx.moveTo(loop[0]!.x, loop[0]!.y);
    for (let i = 1; i < loop.length; i++) ctx.lineTo(loop[i]!.x, loop[i]!.y);
    ctx.closePath();
  }
  if (options.fill) {
    ctx.fillStyle = options.fill;
    ctx.fill('nonzero');
  }
  if (options.stroke) {
    ctx.strokeStyle = options.stroke;
    ctx.lineWidth = (options.lineWidth ?? 1.5) / view.scale;
    ctx.stroke();
  }
  ctx.restore();
}

/** 画中心线笔画：材料化折线的中心轨迹（虚线，草稿） */
export function drawCenterlines(
  ctx: CanvasRenderingContext2D,
  polylines: { x: number; y: number }[][],
  view: ViewTransform,
  options: { stroke?: string; selected?: boolean[]; lineWidth?: number } = {},
): void {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  polylines.forEach((line, idx) => {
    if (line.length < 2) return;
    const sel = options.selected?.[idx] ?? false;
    ctx.strokeStyle = sel ? '#f59e0b' : (options.stroke ?? '#38bdf8');
    ctx.lineWidth = options.lineWidth ?? 1.5;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    line.forEach((p, i) => {
      const s = toScreen(view, p);
      if (i === 0) ctx.moveTo(s.x, s.y);
      else ctx.lineTo(s.x, s.y);
    });
    ctx.stroke();
    // 端点小圆
    ctx.setLineDash([]);
    for (const [k, p] of line.entries()) {
      if (k !== 0 && k !== line.length - 1) continue;
      const s = toScreen(view, p);
      ctx.fillStyle = sel ? '#f59e0b' : '#38bdf8';
      ctx.beginPath();
      ctx.arc(s.x, s.y, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
  });
  ctx.restore();
}

/** 画中心线折点控制柄（屏幕坐标） */
export function drawCenterVertices(
  ctx: CanvasRenderingContext2D,
  strokes: { id: string; vertices: { x: number; y: number }[] }[],
  view: ViewTransform,
  active: { strokeId: string | null; vertexIndex: number | null },
): void {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  for (const s of strokes) {
    s.vertices.forEach((v, vi) => {
      const p = toScreen(view, v);
      const isActive = active.strokeId === s.id && active.vertexIndex === vi;
      ctx.fillStyle = isActive ? '#f97316' : '#0ea5e9';
      ctx.beginPath();
      ctx.arc(p.x, p.y, isActive ? 6 : 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#f8fafc';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    });
  }
  ctx.restore();
}
