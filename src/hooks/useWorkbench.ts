/**
 * useWorkbench.ts —— 工作台全局状态与动作。
 * 负责工程持久化、草稿/已确认版本、撤销栈、缩放、渲染策略与样句。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Glyph, Pt } from '../core/geometry';
import * as model from '../core/model';
import type { MergeMethod } from '../core/solid';
import { loopsToGlyph, type SolidResult } from '../core/solid';
import { uid } from '../core/ids';
import {
  confirmGlyph,
  createBlankGlyph,
  createProject,
  emptyCenterlineDoc,
  newDraft,
  redo as redoDraft,
  removeGlyph,
  revertDraft,
  undo as undoDraft,
  type CenterlineDoc,
  type DraftState,
  type Project,
} from '../core/project';
import * as storage from '../core/storage';
import { downloadText } from '../core/svg';

export type Strategy = 'direct' | 'flat';
export type DisplayMode = 'vector' | 'flat' | 'mask';
export type EditorMode = 'glyph' | 'centerline';


export interface Workbench {
  ready: boolean;
  project: Project;
  draft: DraftState;
  selectedId: string;
  zoom: number;
  strategy: Strategy;
  displayMode: DisplayMode;
  sampleText: string;
  rasterScale: number;
  saveState: 'idle' | 'saving' | 'saved' | 'error';
  toast: string | null;
  setZoom: (z: number) => void;
  setStrategy: (s: Strategy) => void;
  setDisplayMode: (m: DisplayMode) => void;
  setSampleText: (t: string) => void;
  setRasterScale: (s: number) => void;
  selectGlyph: (id: string) => void;
  /** 交互期间直接改草稿（不入历史），配合 endInteraction 一次入账 */
  beginInteraction: () => void;
  applyInteraction: (g: Glyph) => void;
  endInteraction: () => void;
  /** 离散编辑（按钮类），立即入历史 */
  edit: (fn: (g: Glyph) => Glyph) => void;
  undo: () => void;
  redo: () => void;
  confirm: () => void;
  revert: () => void;
  addGlyph: (name: string) => void;
  deleteGlyph: (id: string) => void;
  exportProject: () => void;
  importProject: (file: File) => void;
  showToast: (msg: string) => void;

  // —— 中心线描字模式 ——
  mode: EditorMode;
  setMode: (m: EditorMode) => void;
  /** 当前中心线文档（工程持久化） */
  centerline: CenterlineDoc;
  /** 当前选中的中心线笔画 id（多选简化为单选） */
  selectedStrokeId: string | null;
  selectStroke: (id: string | null) => void;
  /** 中心线撤销/重做栈 */
  centerlinePast: CenterlineDoc[];
  centerlineFuture: CenterlineDoc[];
  /** 交互期间直接改中心线（不入历史），配合 endStrokeInteraction 一次入账 */
  beginStrokeInteraction: () => void;
  applyStrokeInteraction: (doc: CenterlineDoc) => void;
  endStrokeInteraction: () => void;
  /** 离散编辑中心线（按钮类），立即入历史 */
  editCenterline: (fn: (doc: CenterlineDoc) => CenterlineDoc) => void;
  undoCenterline: () => void;
  redoCenterline: () => void;
  setTolerance: (t: number) => void;
  setMergeMethod: (m: MergeMethod) => void;
  addStroke: (width: number) => string;
  deleteStroke: (id: string) => void;
  /** 把当前实体确认转成可编辑字形（不破坏中心线稿），返回新字形 id */
  convertToGlyph: (name: string, solid: SolidResult) => string | null;
  clearCenterline: () => void;
}

export function useWorkbench(): Workbench {
  const [ready, setReady] = useState(false);
  const [project, setProject] = useState<Project>(() => createProject('默认工程'));
  const [selectedId, setSelectedId] = useState<string>('');
  const [draft, setDraft] = useState<DraftState>(() => newDraft(createProject().glyphs[0]!));
  const [zoom, setZoom] = useState(1);
  const [strategy, setStrategy] = useState<Strategy>('direct');
  const [displayMode, setDisplayMode] = useState<DisplayMode>('vector');
  const [sampleText, setSampleText] = useState('O■◇8O');
  const [rasterScale, setRasterScale] = useState(1);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [toast, setToast] = useState<string | null>(null);
  const interactionBase = useRef<Glyph | null>(null);
  const saveTimer = useRef<number | undefined>(undefined);

  // —— 中心线描字模式状态 ——
  const [mode, setMode] = useState<EditorMode>('glyph');
  const [centerline, setCenterline] = useState<CenterlineDoc>(() => emptyCenterlineDoc());
  const [selectedStrokeId, setSelectedStrokeId] = useState<string | null>(null);
  const [centerlinePast, setCenterlinePast] = useState<CenterlineDoc[]>([]);
  const [centerlineFuture, setCenterlineFuture] = useState<CenterlineDoc[]>([]);
  const strokeInteractionBase = useRef<CenterlineDoc | null>(null);
  const centerlinePastRef = useRef<CenterlineDoc[]>([]);
  const centerlineFutureRef = useRef<CenterlineDoc[]>([]);
  // 用 ref 持有最新中心线，避免在 setState 更新器里再触发其它 setState（StrictMode 双调用不安全）
  const centerlineRef = useRef<CenterlineDoc>(centerline);
  centerlineRef.current = centerline;

  // 启动：从 IndexedDB 恢复，没有则建默认工程
  useEffect(() => {
    let alive = true;
    storage
      .loadAllProjects()
      .then((all) => {
        if (!alive) return;
        const p = all[0] ?? createProject('默认工程');
        setProject(p);
        const doc0 = p.centerline ?? emptyCenterlineDoc();
        centerlineRef.current = doc0;
        centerlinePastRef.current = [];
        centerlineFutureRef.current = [];
        setCenterline(doc0);
        const first = p.glyphs[0];
        if (first) {
          setSelectedId(first.id);
          setDraft(newDraft(first));
        }
        setReady(true);
      })
      .catch(() => {
        if (!alive) return;
        const p = createProject('默认工程');
        setProject(p);
        const doc0 = p.centerline ?? emptyCenterlineDoc();
        centerlineRef.current = doc0;
        centerlinePastRef.current = [];
        centerlineFutureRef.current = [];
        setCenterline(doc0);
        setSelectedId(p.glyphs[0]!.id);
        setDraft(newDraft(p.glyphs[0]!));
        setReady(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  // 中心线文档变化：写回工程（触发落盘），但不改变已确认字形/草稿
  useEffect(() => {
    if (!ready) return;
    setProject((p) => (p.centerline === centerline ? p : { ...p, centerline, updatedAt: Date.now() }));
  }, [centerline, ready]);

  // 工程变更后防抖落盘（只保存已确认版本）
  useEffect(() => {
    if (!ready) return;
    setSaveState('saving');
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      storage
        .saveProject(project)
        .then(() => setSaveState('saved'))
        .catch(() => setSaveState('error'));
    }, 500);
    return () => window.clearTimeout(saveTimer.current);
  }, [project, ready]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2200);
  }, []);

  const selectGlyph = useCallback(
    (id: string) => {
      const g = project.glyphs.find((x) => x.id === id);
      if (!g) return;
      setSelectedId(id);
      setDraft(newDraft(g));
    },
    [project],
  );

  const beginInteraction = useCallback(() => {
    interactionBase.current = draft.glyph;
  }, [draft.glyph]);

  const applyInteraction = useCallback((g: Glyph) => {
    setDraft((d) => ({ ...d, glyph: g, dirty: true }));
  }, []);

  const endInteraction = useCallback(() => {
    const base = interactionBase.current;
    interactionBase.current = null;
    if (!base) return;
    setDraft((d) => {
      if (d.glyph === base) return d;
      return { glyph: d.glyph, past: [...d.past, base].slice(-100), future: [], dirty: true };
    });
  }, []);

  const edit = useCallback((fn: (g: Glyph) => Glyph) => {
    setDraft((d) => {
      const next = fn(d.glyph);
      return { glyph: next, past: [...d.past, d.glyph].slice(-100), future: [], dirty: true };
    });
  }, []);

  const undo = useCallback(() => setDraft((d) => undoDraft(d)), []);
  const redo = useCallback(() => setDraft((d) => redoDraft(d)), []);

  const confirm = useCallback(() => {
    const { project: np, draft: nd } = confirmGlyph(project, draft);
    setProject(np);
    setDraft(nd);
    showToast(`已确认：版本 v${nd.glyph.version}`);
  }, [project, draft, showToast]);

  const revert = useCallback(() => {
    const nd = revertDraft(project, selectedId);
    if (nd) {
      setDraft(nd);
      showToast('已回到已确认版本');
    }
  }, [project, selectedId, showToast]);

  // —— 中心线动作 ——
  const applyDoc = useCallback((next: CenterlineDoc) => {
    const prev = centerlineRef.current;
    centerlineRef.current = next;
    setCenterlinePast((past) => [...past, prev].slice(-100));
    setCenterlineFuture([]);
    setCenterline(next);
  }, []);

  const editCenterline = useCallback(
    (fn: (doc: CenterlineDoc) => CenterlineDoc) => {
      applyDoc(fn(centerlineRef.current));
    },
    [applyDoc],
  );

  const beginStrokeInteraction = useCallback(() => {
    strokeInteractionBase.current = centerlineRef.current;
  }, []);

  const applyStrokeInteraction = useCallback((doc: CenterlineDoc) => {
    centerlineRef.current = doc;
    setCenterline(doc);
  }, []);

  const endStrokeInteraction = useCallback(() => {
    const base = strokeInteractionBase.current;
    strokeInteractionBase.current = null;
    if (!base || centerlineRef.current === base) return;
    setCenterlinePast((past) => [...past, base].slice(-100));
    setCenterlineFuture([]);
  }, []);

  const undoCenterline = useCallback(() => {
    const past = centerlinePastRef.current;
    if (past.length === 0) return;
    const prev = past[past.length - 1]!;
    centerlinePastRef.current = past.slice(0, -1);
    setCenterlinePast(centerlinePastRef.current);
    setCenterlineFuture((f) => [centerlineRef.current, ...f]);
    centerlineRef.current = prev;
    setCenterline(prev);
  }, []);

  const redoCenterline = useCallback(() => {
    const future = centerlineFutureRef.current;
    if (future.length === 0) return;
    const next = future[0]!;
    centerlineFutureRef.current = future.slice(1);
    setCenterlineFuture(centerlineFutureRef.current);
    setCenterlinePast((p) => [...p, centerlineRef.current].slice(-100));
    centerlineRef.current = next;
    setCenterline(next);
  }, []);

  const setTolerance = useCallback(
    (t: number) => {
      editCenterline((doc) => ({ ...doc, tolerance: Math.max(1e-4, t) }));
    },
    [editCenterline],
  );

  const setMergeMethod = useCallback(
    (m: MergeMethod) => {
      editCenterline((doc) => ({ ...doc, mergeMethod: m }));
    },
    [editCenterline],
  );

  const addStroke = useCallback(
    (width: number) => {
      const id = uid('g').replace(/^g/, 'stroke');
      editCenterline((doc) => ({
        ...doc,
        strokes: [
          ...doc.strokes,
          { id, width: width > 0 ? width : 40, vertices: [{ x: 200, y: 200 }, { x: 600, y: 600 }] },
        ],
      }));
      setSelectedStrokeId(id);
      return id;
    },
    [editCenterline],
  );

  const deleteStroke = useCallback(
    (id: string) => {
      editCenterline((doc) => ({ ...doc, strokes: doc.strokes.filter((s) => s.id !== id) }));
      setSelectedStrokeId((cur) => (cur === id ? null : cur));
    },
    [editCenterline],
  );

  const clearCenterline = useCallback(() => {
    editCenterline(() => emptyCenterlineDoc());
    setSelectedStrokeId(null);
  }, [editCenterline]);

  const convertToGlyph = useCallback(
    (name: string, solid: SolidResult): string | null => {
      if (solid.loops.length === 0) return null;
      const glyph = loopsToGlyph(solid.loops, solid, { name: name || '?', version: 0 });
      // 直接作为已确认字形加入工程（v1），同时刷新草稿选中它
      const confirmed: Glyph = { ...glyph, version: 1 };
      setProject((p) => ({ ...p, glyphs: [...p.glyphs, confirmed], updatedAt: Date.now() }));
      setSelectedId(confirmed.id);
      setDraft(newDraft(confirmed));
      showToast(`已转成可编辑字形 ${confirmed.name}（中心线稿保留）`);
      return confirmed.id;
    },
    [showToast],
  );

  const addGlyph = useCallback(
    (name: string) => {
      const g = createBlankGlyph(name || '?');
      setProject((p) => ({ ...p, glyphs: [...p.glyphs, g], updatedAt: Date.now() }));
      setSelectedId(g.id);
      setDraft(newDraft(g));
      showToast('新建空白字形，可在右侧添加轮廓');
    },
    [showToast],
  );

  const deleteGlyph = useCallback(
    (id: string) => {
      const np = removeGlyph(project, id);
      if (np.glyphs.length === 0) {
        const blank = createBlankGlyph('?');
        np.glyphs = [blank];
        setProject(np);
        setSelectedId(blank.id);
        setDraft(newDraft(blank));
      } else if (id === selectedId) {
        const first = np.glyphs[0]!;
        setProject(np);
        setSelectedId(first.id);
        setDraft(newDraft(first));
      } else {
        setProject(np);
      }
    },
    [project, selectedId],
  );

  const exportProject = useCallback(() => {
    storage.saveProject(project).finally(() => {
      downloadText(`${project.name}.gwproject.json`, storage.projectToJson(project), 'application/json');
      showToast('工程文件已导出');
    });
  }, [project, showToast]);

  const importProject = useCallback(
    (file: File) => {
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const p = storage.projectFromJson(String(reader.result));
          setProject(p);
          const doc = p.centerline ?? emptyCenterlineDoc();
          centerlineRef.current = doc;
          centerlinePastRef.current = [];
          centerlineFutureRef.current = [];
          setCenterline(doc);
          setCenterlinePast([]);
          setCenterlineFuture([]);
          setSelectedStrokeId(null);
          const first = p.glyphs[0]!;
          setSelectedId(first.id);
          setDraft(newDraft(first));
          showToast('工程已导入');
        } catch (e) {
          showToast(`导入失败：${(e as Error).message}`);
        }
      };
      reader.readAsText(file);
    },
    [showToast],
  );

  return useMemo(
    () => ({
      ready,
      project,
      draft,
      selectedId,
      zoom,
      strategy,
      displayMode,
      sampleText,
      rasterScale,
      saveState,
      toast,
      setZoom,
      setStrategy,
      setDisplayMode,
      setSampleText,
      setRasterScale,
      selectGlyph,
      beginInteraction,
      applyInteraction,
      endInteraction,
      edit,
      undo,
      redo,
      confirm,
      revert,
      addGlyph,
      deleteGlyph,
      exportProject,
      importProject,
      showToast,
      mode,
      setMode,
      centerline,
      selectedStrokeId,
      selectStroke: setSelectedStrokeId,
      centerlinePast,
      centerlineFuture,
      beginStrokeInteraction,
      applyStrokeInteraction,
      endStrokeInteraction,
      editCenterline,
      undoCenterline,
      redoCenterline,
      setTolerance,
      setMergeMethod,
      addStroke,
      deleteStroke,
      convertToGlyph,
      clearCenterline,
    }),
    [
      ready,
      project,
      draft,
      selectedId,
      zoom,
      strategy,
      displayMode,
      sampleText,
      rasterScale,
      saveState,
      toast,
      selectGlyph,
      beginInteraction,
      applyInteraction,
      endInteraction,
      edit,
      undo,
      redo,
      confirm,
      revert,
      addGlyph,
      deleteGlyph,
      exportProject,
      importProject,
      showToast,
      mode,
      centerline,
      selectedStrokeId,
      centerlinePast,
      centerlineFuture,
      beginStrokeInteraction,
      applyStrokeInteraction,
      endStrokeInteraction,
      editCenterline,
      undoCenterline,
      redoCenterline,
      setTolerance,
      setMergeMethod,
      addStroke,
      deleteStroke,
      convertToGlyph,
      clearCenterline,
    ],
  );
}

/** 便捷：把设计点通过 edit 移动（离散场景） */
export function movePointEdit(wb: Workbench, pointId: string, p: Pt): void {
  wb.edit((g) => model.movePoint(g, pointId, p));
}
