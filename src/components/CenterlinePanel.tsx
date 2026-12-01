/**
 * CenterlinePanel.tsx —— 中心线描字面板。
 *
 * 左侧编辑画布 + 右侧面板：误差界、合并方式、笔画列表/宽度、校验问题、
 * 求交工作量（全局 vs 增量）、两路等价性核对、确认转字（不破坏中心线稿）。
 */

import { useMemo, useState } from 'react';
import type { Workbench } from '../hooks/useWorkbench';
import type { CenterStroke } from '../core/centerline';
import { tangentEndpointPairs, validateStrokes } from '../core/centerline';
import { buildSolid, loopSetsEquivalent, solidArea, solidBounds } from '../core/solid';

export default function CenterlinePanel({ wb, solid }: { wb: Workbench; solid: ReturnType<typeof buildSolid> }) {
  const doc = wb.centerline;
  const [name, setName] = useState('X');
  const [confirmMsg, setConfirmMsg] = useState<string | null>(null);

  const issues = useMemo(() => validateStrokes(doc.strokes), [doc.strokes]);
  const errors = issues.filter((i) => i.level === 'error');
  const tangents = useMemo(() => tangentEndpointPairs(doc.strokes), [doc.strokes]);

  // 增量法结果（用于与当前全局法核对等价性并展示每步工作量）
  const incremental = useMemo(() => buildSolid(doc.strokes, doc.tolerance, 'incremental'), [doc.strokes, doc.tolerance]);
  const equivalence = useMemo(
    () => loopSetsEquivalent(solid.loops, incremental.loops, 140),
    [solid.loops, incremental.loops],
  );

  const updateStroke = (id: string, patch: Partial<CenterStroke>) => {
    wb.editCenterline((d) => ({ ...d, strokes: d.strokes.map((s) => (s.id === id ? { ...s, ...patch } : s)) }));
  };

  const b = solidBounds(solid.loops);

  return (
    <div>
      <div className="section-title">误差界与合并方式</div>
      <div className="field">
        <label>圆弧/圆端细分误差界（设计单位）—— 弧与弦最大偏差不超过该值</label>
        <div className="row">
          <input
            type="number"
            min={0.0001}
            step={0.01}
            value={doc.tolerance}
            onChange={(e) => wb.setTolerance(Number(e.target.value))}
          />
        </div>
        <div style={{ color: 'var(--muted)', fontSize: 11, marginTop: 3 }}>
          本次实际最大弦偏差 {solid.maxDeviation.toFixed(4)}（≤ {doc.tolerance} 即达标）。段数随半径与误差界自适应，非固定边数。
        </div>
      </div>
      <div className="field">
        <label>合并方式</label>
        <div className="row">
          <button className={doc.mergeMethod === 'global' ? 'toggled' : ''} onClick={() => wb.setMergeMethod('global')}>
            全局法
          </button>
          <button
            className={doc.mergeMethod === 'incremental' ? 'toggled' : ''}
            onClick={() => wb.setMergeMethod('incremental')}
          >
            增量法
          </button>
        </div>
        <div style={{ color: 'var(--muted)', fontSize: 11, marginTop: 3 }}>
          {doc.mergeMethod === 'global'
            ? '全局：一次构造全部边的平面安排，统一处理所有交点。'
            : '增量：逐笔并入当前实体；密集交叉时会反复切分已有边（见工作量）。'}
        </div>
      </div>

      <div className="section-title">笔画（{doc.strokes.length}）</div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
        <button onClick={() => wb.addStroke(40)}>+ 新笔画（矩形折线）</button>
        <button
          className="danger"
          disabled={!wb.selectedStrokeId}
          onClick={() => wb.selectedStrokeId && wb.deleteStroke(wb.selectedStrokeId)}
        >
          删除选中笔画
        </button>
      </div>
      <div style={{ marginTop: 8, maxHeight: 200, overflowY: 'auto' }}>
        {doc.strokes.length === 0 && (
          <div style={{ color: 'var(--muted)', fontSize: 12 }}>尚无笔画：用画笔工具在画布上单击加点、双击结束，或点上方新建。</div>
        )}
        {doc.strokes.map((s) => (
          <div
            key={s.id}
            className="check-card"
            style={{
              padding: 6,
              marginBottom: 6,
              borderLeft: `3px solid ${s.id === wb.selectedStrokeId ? 'var(--accent)' : 'var(--border)'}`,
            }}
            onClick={() => wb.selectStroke(s.id)}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: 11 }}>{s.vertices.length} 点 · {s.id.slice(0, 14)}…</span>
              <span className="row" style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                <span style={{ color: 'var(--muted)', fontSize: 11 }}>宽</span>
                <input
                  type="number"
                  min={0}
                  step={1}
                  value={s.width}
                  style={{ width: 64 }}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => updateStroke(s.id, { width: Number(e.target.value) })}
                />
              </span>
            </div>
          </div>
        ))}
      </div>

      <div className="section-title">校验</div>
      <div className={`check-card ${errors.length === 0 ? 'pass' : 'fail'}`}>
        {errors.length === 0 ? (
          <h4>
            <span className="pill ok">通过</span> 所有中心线端点不同、段长非零、无自交、宽度为正
          </h4>
        ) : (
          errors.map((e, k) => (
            <div key={k} className="reason">
              [{e.level === 'error' ? '错误' : '提示'}] {e.message}（{e.strokeId.slice(0, 12)}…）
            </div>
          ))
        )}
        {tangents.length > 0 && (
          <div style={{ color: '#fbbf24', fontSize: 11, marginTop: 4 }}>
            检测到 {tangents.length} 对端点相切（圆端恰接触）：并集在接触点合并为连续实体，不会凭空变成更宽通道。
          </div>
        )}
      </div>

      <div className="section-title">求交工作量</div>
      <table className="stat-table">
        <tbody>
          <tr>
            <th>方式</th>
            <th>求交判定</th>
            <th>交点</th>
            <th>共线对</th>
            <th>去重边</th>
            <th>边界边</th>
          </tr>
          <tr>
            <td>全局</td>
            <td>{solid.stats.edgePairTests}</td>
            <td>{solid.stats.intersections}</td>
            <td>{solid.stats.collinearPairs}</td>
            <td>{solid.stats.coincidentMerged}</td>
            <td>{solid.stats.boundaryEdges}</td>
          </tr>
          <tr>
            <td>增量</td>
            <td>{incremental.stats.edgePairTests}</td>
            <td>{incremental.stats.intersections}</td>
            <td>{incremental.stats.collinearPairs}</td>
            <td>{incremental.stats.coincidentMerged}</td>
            <td>{incremental.stats.boundaryEdges}</td>
          </tr>
        </tbody>
      </table>
      <div style={{ color: 'var(--muted)', fontSize: 11, marginTop: 4 }}>
        包围盒速拒 {solid.stats.bboxCulled} 对；切分后子边 {solid.stats.splitEdges}，唯一 {solid.stats.uniqueEdges}，
        内部丢弃 {solid.stats.droppedInside}。
      </div>

      <div className="section-title">两路等价性</div>
      <div className={`check-card ${equivalence.same ? 'pass' : 'fail'}`}>
        <h4>
          全局 vs 增量：{' '}
          <span className={`pill ${equivalence.same ? 'ok' : 'err'}`}>
            {equivalence.same ? '实体边界一致' : `差异 ${equivalence.diff} 点`}
          </span>
        </h4>
        <div style={{ fontSize: 11, color: 'var(--muted)' }}>
          {equivalence.total} 个采样点，差异占比 {(equivalence.diffRatio * 100).toFixed(3)}%。
          两路对同一折线近似生成相同实体边界。
        </div>
      </div>

      <div className="section-title">实体摘要</div>
      <div className="check-card">
        <div style={{ fontSize: 11 }}>
          外环/孔环共 <b>{solid.loops.length}</b> ，总面积 <b>{solidArea(solid.loops).toFixed(1)}</b>
          {b && (
            <span style={{ color: 'var(--muted)' }}>
              {' '}
              · 包围盒 [{b.minX.toFixed(1)},{b.maxX.toFixed(1)}]×[{b.minY.toFixed(1)},{b.maxY.toFixed(1)}]
            </span>
          )}
        </div>
        <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 3 }}>
          环绕向已整理：外环 CCW / 孔环 CW（内部恒在行进方向左侧），交父任务 non-zero 填充。
        </div>
      </div>

      <div className="section-title">确认转成可编辑字形</div>
      <div className="check-card">
        <div className="field">
          <label>字形字符名（单字符）</label>
          <input value={name} maxLength={2} onChange={(e) => setName(e.target.value)} />
        </div>
        <button
          className="primary"
          style={{ width: '100%' }}
          disabled={solid.loops.length === 0 || errors.length > 0}
          onClick={() => {
            const id = wb.convertToGlyph(name, solid);
            setConfirmMsg(id ? `已生成字形 ${name}，中心线稿仍保留可继续修改。` : '无实体可转换');
          }}
        >
          预览满意 → 确认转成可编辑字形
        </button>
        {errors.length > 0 && (
          <div style={{ color: '#fca5a5', fontSize: 11, marginTop: 6 }}>存在校验错误，修正后才能转字。</div>
        )}
        {confirmMsg && <div style={{ color: '#4ade80', fontSize: 11, marginTop: 6 }}>{confirmMsg}</div>}
        <div style={{ color: 'var(--muted)', fontSize: 11, marginTop: 6 }}>
          预览与确认分离：拖中心线只改预览；确认前中心线稿不被破坏，转字后可回到本模式继续改并再次转字。
        </div>
      </div>

      <button style={{ width: '100%', marginTop: 8 }} className="danger" onClick={wb.clearCenterline}>
        清空全部中心线
      </button>
    </div>
  );
}
