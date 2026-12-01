/**
 * CenterlineCanvas.tsx —— 中心线描字画布。
 *
 * 作者在画布上画出折线中心线并给每条线一个正宽度；右侧实时预览
 * “折线 → 距离 ≤ 半宽点集”的并集填充（外轮廓+孔洞）。
 *  - 圆端/圆连接与圆弧转折按误差界细分；
 *  - 预览不修改中心线稿；确认转字后才生成可编辑字形；
 *  - 拖动折点即时重算实体（交互期间不入历史，抬起一次入账）。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import type { Workbench } from '../hooks/useWorkbench';
import type { Vec2 } from '../core/union';
import { solidBounds, type SolidResult } from '../core/solid';
import { buildStrokeShape, materializePolyline } from '../core/centerline';
import { toDesign, toScreen, type ViewTransform } from '../core/transform';
import { drawCenterVertices, drawCenterlines, drawSolidLoops } from '../core/canvasRender';
import { uid } from '../core/ids';

const VERTEX_PICK = 10;

type Tool = 'select' | 'pen';

export default function CenterlineCanvas({ wb, solid }: { wb: Workbench; solid: SolidResult }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [tool, setTool] = useState<Tool>('select');
  const [penWidth, setPenWidth] = useState(48);
  const [pending, setPending] = useState<Vec2[]>([]);
  const dragRef = useRef<{ strokeId: string; index: number } | null>(null);
  const [active, setActive] = useState<{ strokeId: string | null; vertexIndex: number | null }>({
    strokeId: null,
    vertexIndex: null,
  });

  const doc = wb.centerline;

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  // 视图：中心线 + 实体 + 字身框，统一适配
  const view: ViewTransform = useMemo(() => {
    let minX = 0,
      maxX = 1000,
      minY = 0,
      maxY = 1000;
    const add = (x: number, y: number) => {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    };
    for (const s of doc.strokes) {
      const hw = s.width / 2;
      for (const v of s.vertices) {
        add(v.x - hw, v.y - hw);
        add(v.x + hw, v.y + hw);
      }
    }
    const b = solidBounds(solid.loops);
    if (b) {
      add(b.minX, b.minY);
      add(b.maxX, b.maxY);
    }
    for (const p of pending) add(p.x, p.y);
    const designW = Math.max(1, maxX - minX);
    const designH = Math.max(1, maxY - minY);
    const margin = 56;
    const scale = Math.max(0.02, Math.min((size.w - margin * 2) / designW, (size.h - margin * 2) / designH));
    return {
      scale,
      originX: size.w / 2 - ((minX + maxX) / 2) * scale,
      originY: size.h / 2 + ((minY + maxY) / 2) * scale,
    };
  }, [doc, solid, pending, size]);

  // 每条笔画材料化后的中心轨迹（含圆角细分），用于虚线绘制
  const polylines = useMemo(() => doc.strokes.map((s) => materializePolyline(s, doc.tolerance).polyline), [doc]);

  // 绘制
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = size.w;
    canvas.height = size.h;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, size.w, size.h);

    // 字身框参考线
    ctx.save();
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 1;
    const x0 = toScreen(view, { x: 0, y: 0 }).x;
    ctx.beginPath();
    ctx.moveTo(x0, 0);
    ctx.lineTo(x0, size.h);
    ctx.stroke();
    ctx.restore();

    // 并集实体填充预览（外轮廓 + 孔洞）
    drawSolidLoops(ctx, solid.loops, view, {
      fill: 'rgba(37,99,235,0.72)',
      stroke: '#93c5fd',
      lineWidth: 1,
    });

    // 中心线稿（虚线）与折点
    drawCenterlines(
      ctx,
      polylines,
      view,
      { stroke: '#38bdf8', selected: doc.strokes.map((s) => s.id === wb.selectedStrokeId), lineWidth: 1.6 },
    );
    drawCenterVertices(ctx, doc.strokes, view, active);

    // 正在绘制的折线
    if (pending.length > 0) {
      ctx.save();
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      pending.forEach((p, i) => {
        const s = toScreen(view, p);
        if (i === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.stroke();
      ctx.setLineDash([]);
      for (const p of pending) {
        const s = toScreen(view, p);
        ctx.fillStyle = '#f59e0b';
        ctx.beginPath();
        ctx.arc(s.x, s.y, 4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }, [solid, polylines, view, size, active, pending, wb.selectedStrokeId, doc.strokes]);

  function screenOf(e: React.PointerEvent<HTMLCanvasElement>) {
    const rect = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function pickVertex(screen: { x: number; y: number }): { strokeId: string; index: number } | null {
    let bestId: string | null = null;
    let bestIndex = -1;
    let bestD = Infinity;
    for (const s of doc.strokes) {
      for (let i = 0; i < s.vertices.length; i++) {
        const sc = toScreen(view, s.vertices[i]!);
        const d = Math.hypot(sc.x - screen.x, sc.y - screen.y);
        if (d <= VERTEX_PICK && d < bestD) {
          bestD = d;
          bestId = s.id;
          bestIndex = i;
        }
      }
    }
    return bestId === null ? null : { strokeId: bestId, index: bestIndex };
  }

  function pickStroke(screen: { x: number; y: number }): string | null {
    let bestId: string | null = null;
    let bestD = Infinity;
    for (let si = 0; si < doc.strokes.length; si++) {
      const s = doc.strokes[si]!;
      for (const p of polylines[si] ?? []) {
        const sc = toScreen(view, p);
        const d = Math.hypot(sc.x - screen.x, sc.y - screen.y);
        if (d <= 8 && d < bestD) {
          bestD = d;
          bestId = s.id;
        }
      }
    }
    return bestId;
  }

  function finishPen() {
    if (pending.length >= 2) {
      const id = uid('g').replace(/^g/, 'stroke');
      wb.editCenterline((d) => ({
        ...d,
        strokes: [...d.strokes, { id, width: penWidth > 0 ? penWidth : 40, vertices: pending.map((p) => ({ x: p.x, y: p.y })) }],
      }));
      wb.selectStroke(id);
      wb.showToast(`已添加笔画（宽度 ${penWidth}）`);
    }
    setPending([]);
  }

  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const screen = screenOf(e);
    const design = toDesign(view, screen);
    if (tool === 'pen') {
      setPending((p) => [...p, { x: design.x, y: design.y }]);
      return;
    }
    const hit = pickVertex(screen);
    if (hit) {
      wb.selectStroke(hit.strokeId);
      setActive({ strokeId: hit.strokeId, vertexIndex: hit.index });
      dragRef.current = hit;
      wb.beginStrokeInteraction();
      canvasRef.current!.setPointerCapture(e.pointerId);
      return;
    }
    const sid = pickStroke(screen);
    if (sid) wb.selectStroke(sid);
    else setActive({ strokeId: null, vertexIndex: null });
  }

  function onPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    const design = toDesign(view, screenOf(e));
    wb.applyStrokeInteraction({
      ...doc,
      strokes: doc.strokes.map((s) =>
        s.id === drag.strokeId
          ? { ...s, vertices: s.vertices.map((v, i) => (i === drag.index ? { ...v, x: design.x, y: design.y } : v)) }
          : s,
      ),
    });
  }

  function onPointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    if (dragRef.current) {
      wb.endStrokeInteraction();
      dragRef.current = null;
      canvasRef.current!.releasePointerCapture(e.pointerId);
    }
  }

  function onDoubleClick() {
    if (tool === 'pen') finishPen();
  }

  const selectedStroke = doc.strokes.find((s) => s.id === wb.selectedStrokeId) ?? null;
  const issues = useMemo(() => {
    // 只为当前选中笔画取校验明细（见右侧面板的全局校验）
    return selectedStroke ? buildStrokeShape(selectedStroke, doc.tolerance) : null;
  }, [selectedStroke, doc.tolerance]);

  return (
    <div className="canvas-wrap" ref={wrapRef}>
      <canvas
        ref={canvasRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onDoubleClick={onDoubleClick}
        style={{ cursor: tool === 'pen' ? 'copy' : dragRef.current ? 'grabbing' : 'default' }}
      />
      <div
        style={{
          position: 'absolute',
          top: 10,
          left: 12,
          background: 'rgba(30,41,59,0.92)',
          padding: '7px 10px',
          borderRadius: 8,
          border: '1px solid var(--border)',
          display: 'flex',
          gap: 8,
          alignItems: 'center',
          flexWrap: 'wrap',
        }}
      >
        <button className={tool === 'select' ? 'toggled' : ''} onClick={() => setTool('select')}>
          选择/拖动
        </button>
        <button className={tool === 'pen' ? 'toggled' : ''} onClick={() => setTool('pen')}>
          画笔（折线）
        </button>
        <label style={{ color: 'var(--muted)', marginLeft: 4 }}>新线宽</label>
        <input
          type="number"
          value={penWidth}
          min={1}
          style={{ width: 64 }}
          onChange={(e) => setPenWidth(Number(e.target.value))}
        />
        {tool === 'pen' && (
          <>
            <button className="primary" onClick={finishPen} disabled={pending.length < 2}>
              完成折线（{pending.length} 点）
            </button>
            <button onClick={() => setPending([])} disabled={pending.length === 0}>
              取消
            </button>
            <span style={{ color: 'var(--muted)', fontSize: 11 }}>单击加点，双击结束</span>
          </>
        )}
        {tool === 'select' && selectedStroke && (
          <span style={{ color: 'var(--muted)', fontSize: 11 }}>
            选中笔画 {selectedStroke.vertices.length} 点 · 宽 {selectedStroke.width}
            {issues ? ` · 源多边形 ${issues.polygons.length}` : ''}
          </span>
        )}
      </div>
    </div>
  );
}
