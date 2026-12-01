/**
 * App.tsx —— 工作台总装：顶栏（撤销/确认/缩放/显示/策略）+ 左字形列表
 * + 中编辑画布 + 右四个标签页（度量/样句/自检/导出）+ 状态栏。
 */

import { useEffect, useMemo, useState } from 'react';
import { useWorkbench } from './hooks/useWorkbench';
import GlyphList from './components/GlyphList';
import EditorCanvas from './components/EditorCanvas';
import CenterlineCanvas from './components/CenterlineCanvas';
import CenterlinePanel from './components/CenterlinePanel';
import MetricsPanel from './components/MetricsPanel';
import SamplePanel from './components/SamplePanel';
import CheckPanel from './components/CheckPanel';
import ExportPanel from './components/ExportPanel';
import * as model from './core/model';
import { buildSolid } from './core/solid';

type Tab = 'metrics' | 'sample' | 'check' | 'export';

const TABS: { key: Tab; label: string }[] = [
  { key: 'metrics', label: '度量/轮廓' },
  { key: 'sample', label: '样句' },
  { key: 'check', label: '自检' },
  { key: 'export', label: '导出' },
];

export default function App() {
  const wb = useWorkbench();
  const [tab, setTab] = useState<Tab>('metrics');
  const g = wb.draft.glyph;
  const m = model.metricsOf(g);
  const issues = model.validateForPublish(g);
  const hasError = issues.some((i) => i.level === 'error');

  // 中心线实体（全局法用于画布预览；面板内另算增量法核对等价）
  const centerlineSolid = useMemo(
    () => buildSolid(wb.centerline.strokes, wb.centerline.tolerance, wb.centerline.mergeMethod),
    [wb.centerline],
  );

  // 中心线模式首次进入且已有笔画时，选中第一笔便于拖动
  useEffect(() => {
    if (wb.mode === 'centerline' && wb.selectedStrokeId === null && wb.centerline.strokes.length > 0) {
      wb.selectStroke(wb.centerline.strokes[0]!.id);
    }
    // 只在模式或笔画数量变化时检查，避免覆盖用户选择
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wb.mode, wb.centerline.strokes.length]);

  // 键盘快捷键：Ctrl/Cmd+Z 撤销，Ctrl/Cmd+Shift+Z / Ctrl+Y 重做（按当前模式作用到对应栈）
  const inCenterline = wb.mode === 'centerline';
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      const doUndo = inCenterline ? wb.undoCenterline : wb.undo;
      const doRedo = inCenterline ? wb.redoCenterline : wb.redo;
      if (e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        doUndo();
      } else if ((e.key.toLowerCase() === 'z' && e.shiftKey) || e.key.toLowerCase() === 'y') {
        e.preventDefault();
        doRedo();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [wb, inCenterline]);

  if (!wb.ready) {
    return <div style={{ padding: 40, color: 'var(--muted)' }}>正在从 IndexedDB 恢复工程…</div>;
  }

  const canUndo = inCenterline ? wb.centerlinePast.length > 0 : wb.draft.past.length > 0;
  const canRedo = inCenterline ? wb.centerlineFuture.length > 0 : wb.draft.future.length > 0;

  return (
    <div className="app">
      <header className="header">
        <h1>字形工作台</h1>
        <div className="group">
          <button
            className={!inCenterline ? 'toggled' : ''}
            onClick={() => wb.setMode('glyph')}
            title="编辑已转成的字形轮廓"
          >
            字形编辑
          </button>
          <button
            className={inCenterline ? 'toggled' : ''}
            onClick={() => wb.setMode('centerline')}
            title="折线中心线 + 恒定宽度 → 并集外轮廓"
          >
            中心线描字
          </button>
        </div>
        <div className="group">
          <button onClick={inCenterline ? wb.undoCenterline : wb.undo} disabled={!canUndo} title="Ctrl+Z">
            ↶ 撤销
          </button>
          <button onClick={inCenterline ? wb.redoCenterline : wb.redo} disabled={!canRedo} title="Ctrl+Shift+Z">
            ↷ 重做
          </button>
          {!inCenterline && (
            <>
              <button className="primary" onClick={wb.confirm} disabled={!wb.draft.dirty}>
                确认版本 v{g.version}→{g.version + 1}
              </button>
              <button onClick={wb.revert} disabled={!wb.draft.dirty}>
                回到已确认
              </button>
            </>
          )}
        </div>
        {!inCenterline && (
          <>
            <div className="group">
              <label>缩放</label>
              <input
                type="range"
                min={0.3}
                max={4}
                step={0.05}
                value={wb.zoom}
                style={{ width: 110 }}
                onChange={(e) => wb.setZoom(Number(e.target.value))}
              />
              <span style={{ color: 'var(--muted)', width: 42 }}>{wb.zoom.toFixed(2)}×</span>
            </div>

            <div className="group">
              <label>显示</label>
              {(['vector', 'flat', 'mask'] as const).map((mode) => (
                <button
                  key={mode}
                  className={wb.displayMode === mode ? 'toggled' : ''}
                  onClick={() => wb.setDisplayMode(mode)}
                >
                  {mode === 'vector' ? '真实曲线' : mode === 'flat' ? '细分折线' : 'non-zero 掩码'}
                </button>
              ))}
              {wb.displayMode === 'mask' && (
                <select
                  value={wb.strategy}
                  style={{ width: 150 }}
                  onChange={(e) => wb.setStrategy(e.target.value as 'direct' | 'flat')}
                >
                  <option value="direct">直接法（逐行求根）</option>
                  <option value="flat">折线法（细分）</option>
                </select>
              )}
            </div>
          </>
        )}

        <div className="spacer" />
        {inCenterline ? (
          <span className={`pill ${centerlineSolid.loops.length > 0 ? 'ok' : 'warn'}`}>
            {centerlineSolid.loops.length > 0 ? `实体 ${centerlineSolid.loops.length} 环` : '尚无笔画'}
          </span>
        ) : (
          <span className={`pill ${hasError ? 'err' : 'ok'}`}>{hasError ? '不可发布' : '可发布'}</span>
        )}
      </header>

      <div className="body">
        <GlyphList wb={wb} />

        {inCenterline ? (
          <main className="center">
            <div className="toolbar">
              <span style={{ color: 'var(--muted)' }}>
                中心线描字 · {wb.centerline.strokes.length} 笔 · 误差界 {wb.centerline.tolerance} ·{' '}
                {wb.centerline.mergeMethod === 'global' ? '全局合并' : '增量合并'}
              </span>
              <span style={{ flex: 1 }} />
              <span style={{ color: 'var(--muted)' }}>
                实体 {centerlineSolid.loops.length} 环 · 实际弦偏差 {centerlineSolid.maxDeviation.toFixed(4)}
              </span>
            </div>
            <CenterlineCanvas wb={wb} solid={centerlineSolid} />
            <div className="statusbar">
              <span>
                笔画 <b className="ok">{wb.centerline.strokes.length}</b>
              </span>
              <span>外/孔环 {centerlineSolid.loops.length}</span>
              <span>求交判定 {centerlineSolid.stats.edgePairTests}</span>
              <span>交点 {centerlineSolid.stats.intersections}</span>
              <span>去重边 {centerlineSolid.stats.coincidentMerged}</span>
              <span>
                中心线历史 {wb.centerlinePast.length}/{wb.centerlineFuture.length}
              </span>
              <span className="warn">中心线稿为草稿，确认转字前不进入已确认字形</span>
            </div>
          </main>
        ) : (
          <main className="center">
            <div className="toolbar">
              <span style={{ color: 'var(--muted)' }}>
                字符 {g.name || '(无名)'} · {g.contours.length} 轮廓 · {Object.keys(g.points).length} 端点 ·{' '}
                {g.contours.reduce((n, c) => n + c.segments.length, 0)} 段
              </span>
              {g.source?.kind === 'centerline' && (
                <span className="pill ok" title={g.source.note}>
                  源自中心线 · 弦偏差 {g.source.maxDeviation.toFixed(3)}
                </span>
              )}
              <span style={{ flex: 1 }} />
              <span style={{ color: 'var(--muted)' }}>
                {wb.displayMode === 'vector'
                  ? '渲染：真实二次贝塞尔'
                  : wb.displayMode === 'flat'
                    ? '渲染：0.25px 误差自适应折线'
                    : `渲染：non-zero 扫描线 / ${wb.strategy === 'direct' ? '直接求根' : '折线'}`}
              </span>
            </div>
            <EditorCanvas wb={wb} />
            <div className="statusbar">
              <span>
                字宽 advance <b className="ok">{g.advance.toFixed(1)}</b>
              </span>
              <span>左边距 {m ? m.leftSideBearing.toFixed(1) : '—'}</span>
              <span>右边距 {m ? m.rightSideBearing.toFixed(1) : '—'}</span>
              <span>
                历史栈 {wb.draft.past.length}/{wb.draft.future.length}
              </span>
              <span className={wb.draft.dirty ? 'warn' : 'ok'}>{wb.draft.dirty ? '草稿未确认' : '已确认版本'}</span>
              <span>坐标系：y 向上（设计空间）</span>
            </div>
          </main>
        )}

        <aside className="sidebar right">
          {inCenterline ? (
            <div className="tab-panel">
              <CenterlinePanel wb={wb} solid={centerlineSolid} />
            </div>
          ) : (
            <>
              <div className="tabs">
                {TABS.map((t) => (
                  <button key={t.key} className={tab === t.key ? 'active' : ''} onClick={() => setTab(t.key)}>
                    {t.label}
                  </button>
                ))}
              </div>
              <div className="tab-panel">
                {tab === 'metrics' && <MetricsPanel wb={wb} />}
                {tab === 'sample' && <SamplePanel wb={wb} />}
                {tab === 'check' && <CheckPanel wb={wb} />}
                {tab === 'export' && <ExportPanel wb={wb} />}
              </div>
            </>
          )}
        </aside>
      </div>

      {wb.toast && <div className="toast">{wb.toast}</div>}
    </div>
  );
}
