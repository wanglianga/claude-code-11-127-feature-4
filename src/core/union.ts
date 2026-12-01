/**
 * union.ts —— 多边形并集的平面安排引擎（纯几何，无 DOM）。
 *
 * 输入一组简单多边形（约定为 CCW，内部在行进方向左侧）。
 * 输出并集实体的**外边界环**：外环 CCW、孔环 CW（内部恒在行进方向左侧），
 * 可直接交给父任务的 non-zero 绕数填充。
 *
 * 构造方式（一次构造全部边的平面安排）：
 *   1) 收集所有源多边形的有向边；
 *   2) 两两求交（含 T 形接触与共线重叠），在每个交点处切分边；
 *   3) 以量化坐标合并顶点、按无向端点对去重“重合边”；
 *   4) 对每条候选边在中点两侧各取探针点，按“到全部源多边形的绕数和 ≠ 0”判定实体；
 *      仅当一侧实体、另一侧空时保留，并令实体位于行进方向左侧；
 *   5) 沿顶点按“顺时针取最近出边”的规则追踪边界环，得到外环/孔环。
 *
 * 增量合并（incremental）复用同一引擎：把“当前已得边界环 + 新笔段形状”
 * 作为源再求并集——孔环以 CW 计入绕数和，天然表示“当前实体”。
 * 因此两条路径对同一折线近似给出同一实体边界。
 */

export interface Vec2 {
  x: number;
  y: number;
}

/** 简单多边形（顶点环，首尾不重复） */
export type Poly = Vec2[];

export interface UnionStats {
  /** 参与合并的源多边形数量 */
  shapes: number;
  /** 源多边形边总数 */
  sourceEdges: number;
  /** 通过包围盒筛选、实际做了求交判定的边对数 */
  edgePairTests: number;
  /** 被包围盒直接排除的边对数 */
  bboxCulled: number;
  /** 检测到的真交点（含 T 形接触）数量 */
  intersections: number;
  /** 共线重叠边对数量 */
  collinearPairs: number;
  /** 切分后（去重前）的子边数 */
  splitEdges: number;
  /** 去重合并掉的重复边数 */
  coincidentMerged: number;
  /** 唯一几何边数 */
  uniqueEdges: number;
  /** 判为实体边界的边数 */
  boundaryEdges: number;
  /** 判为内部（两侧均实体）而丢弃的边数 */
  droppedInside: number;
  /** 判为外部（两侧均空）而丢弃的边数 */
  droppedOutside: number;
  /** 最终边界环数 */
  loops: number;
  /** 追踪失败的开放链数（正常应为 0） */
  openChains: number;
}

export interface UnionResult {
  loops: Poly[];
  stats: UnionStats;
}

const LEN_EPS = 1e-9;
/**
 * 顶点焊接容差（设计单位）。远小于视觉尺度，用于把圆弧节距造成的亚微米缝隙
 * （例如两笔圆端“恰相切”时，两侧离散多边形相差不到一个节距）焊成共享顶点，
 * 使接触点在并集中合并，而不会凭空生成一条正宽通道。
 */
const WELD = 1e-3;
/** 探针离边的法向距离上限（设计单位） */
const PROBE_CAP = 0.01;

export function vsub(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x - b.x, y: a.y - b.y };
}

export function vadd(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x + b.x, y: a.y + b.y };
}

export function vscale(a: Vec2, s: number): Vec2 {
  return { x: a.x * s, y: a.y * s };
}

export function vcross(a: Vec2, b: Vec2): number {
  return a.x * b.y - a.y * b.x;
}

export function vdot(a: Vec2, b: Vec2): number {
  return a.x * b.x + a.y * b.y;
}

export function vlen(a: Vec2): number {
  return Math.hypot(a.x, a.y);
}

/** 多边形有向面积（y 向上：正值 CCW） */
export function signedArea(pts: Vec2[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

/** 点相对有向边的侧向（>0 在边左侧） */
function isLeft(a: Vec2, b: Vec2, p: Vec2): number {
  return vcross(vsub(b, a), vsub(p, a));
}

/**
 * 绕数（非零规则）：逆时针多边形内部 +1，外部 0；顺时针为 -1/0。
 * 采用半开区间标准实现，避免顶点重计数。
 */
export function windingOf(p: Vec2, poly: Vec2[]): number {
  let w = 0;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % n]!;
    if (a.y <= p.y) {
      if (b.y > p.y && isLeft(a, b, p) > 0) w++;
    } else {
      if (b.y <= p.y && isLeft(a, b, p) < 0) w--;
    }
  }
  return w;
}

/** 点是否在“一组多边形并集”实体内部（绕数和 ≠ 0） */
export function pointInPolys(p: Vec2, polys: Poly[]): boolean {
  let w = 0;
  for (const poly of polys) w += windingOf(p, poly);
  return w !== 0;
}

interface RawEdge {
  shape: number;
  a: Vec2;
  b: Vec2;
  splits: number[];
}

interface IntersectInfo {
  tSplits: number[];
  uSplits: number[];
  proper: number;
  collinearOverlap: boolean;
}

/**
 * 线段求交：返回在两条线段参数上的切分位置。
 * 平行且共线时，把彼此端点投影到对方参数上，保证重叠段能被切到同一组端点、进而去重。
 */
function intersectSegments(p1: Vec2, p2: Vec2, q1: Vec2, q2: Vec2): IntersectInfo | null {
  const r = vsub(p2, p1);
  const s = vsub(q2, q1);
  const lenR = vlen(r);
  const lenS = vlen(s);
  if (lenR < LEN_EPS || lenS < LEN_EPS) return null;
  const denom = vcross(r, s);
  const parallelThreshold = 1e-12 * lenR * lenS;
  if (Math.abs(denom) > parallelThreshold) {
    const t = vcross(vsub(q1, p1), s) / denom;
    const u = vcross(vsub(q1, p1), r) / denom;
    if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) return null;
    return { tSplits: [Math.min(1, Math.max(0, t))], uSplits: [Math.min(1, Math.max(0, u))], proper: 1, collinearOverlap: false };
  }
  // 平行：检查共线（点到直线距离）
  const dist = Math.abs(vcross(vsub(q1, p1), r)) / lenR;
  if (dist > 1e-7) return null;
  const rr = vdot(r, r);
  const ss = vdot(s, s);
  const t1 = vdot(vsub(q1, p1), r) / rr;
  const t2 = vdot(vsub(q2, p1), r) / rr;
  const u1 = vdot(vsub(p1, q1), s) / ss;
  const u2 = vdot(vsub(p2, q1), s) / ss;
  const tSplits: number[] = [];
  const uSplits: number[] = [];
  for (const t of [t1, t2]) if (t > 1e-9 && t < 1 - 1e-9) tSplits.push(t);
  for (const u of [u1, u2]) if (u > 1e-9 && u < 1 - 1e-9) uSplits.push(u);
  const loP = Math.min(1, Math.max(0, Math.min(t1, t2)));
  const hiP = Math.min(1, Math.max(0, Math.max(t1, t2)));
  const overlap = hiP - loP > 1e-9;
  if (!overlap && tSplits.length === 0 && uSplits.length === 0) return null;
  return { tSplits, uSplits, proper: 0, collinearOverlap: overlap };
}

interface SubEdge {
  a: number;
  b: number;
}

interface DirEdge {
  a: number;
  b: number;
  angle: number;
  used: boolean;
}

function pointOnEdge(edge: RawEdge, t: number): Vec2 {
  return { x: edge.a.x + (edge.b.x - edge.a.x) * t, y: edge.a.y + (edge.b.y - edge.a.y) * t };
}

/** 去掉连续重复点与共线点，减小边界顶点噪声 */
function simplifyLoop(pts: Vec2[]): Vec2[] {
  if (pts.length < 3) return pts;
  const out: Vec2[] = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n]!;
    const cur = pts[i]!;
    const next = pts[(i + 1) % n]!;
    const e1 = vsub(cur, prev);
    const e2 = vsub(next, cur);
    const l1 = vlen(e1);
    const l2 = vlen(e2);
    if (l1 < 1e-9) continue; // 重复点
    if (l2 > 1e-9 && Math.abs(vcross(e1, e2)) <= 1e-9 * l1 * l2 && vdot(e1, e2) > 0) continue; // 共线
    out.push(cur);
  }
  return out;
}

/**
 * 计算一组简单多边形的并集实体边界。
 * 所有源多边形应为 CCW 简单多边形（允许相互重叠、相切、共边）。
 *
 * 健壮性：圆弧/圆端离散与相近整数坐标会产生大量“近切触”，严格求交会留下
 * 亚微米残段和 T 形悬挂边。因此采用焊接 + 清洗：
 *   - 顶点按 WELD 容差焊接（小半径聚类，不引入网格误差叠加）；
 *   - 先求交切分，再对“端点落在另一条边内部”的 T 结点插入切分（迭代到稳定）；
 *   - 丢弃短于 WELD 的退化边、合并重合边；
 *   - 追踪后丢弃几何面积过小的环。
 * 焊接误差 WELD 远小于作者给的误差界，视觉不可见。
 */
export function unionPolygons(shapes: Poly[]): UnionResult {
  const stats: UnionStats = {
    shapes: shapes.length,
    sourceEdges: 0,
    edgePairTests: 0,
    bboxCulled: 0,
    intersections: 0,
    collinearPairs: 0,
    splitEdges: 0,
    coincidentMerged: 0,
    uniqueEdges: 0,
    boundaryEdges: 0,
    droppedInside: 0,
    droppedOutside: 0,
    loops: 0,
    openChains: 0,
  };

  // 1) 收集源边
  const raw: RawEdge[] = [];
  shapes.forEach((poly, si) => {
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % n]!;
      if (vlen(vsub(b, a)) < LEN_EPS) continue;
      raw.push({ shape: si, a, b, splits: [0, 1] });
      stats.sourceEdges++;
    }
  });
  if (raw.length === 0) {
    stats.uniqueEdges = 0;
    return { loops: [], stats };
  }

  // 2) 两两求交并记录切分参数
  const boxes = raw.map((e) => ({
    minX: Math.min(e.a.x, e.b.x),
    maxX: Math.max(e.a.x, e.b.x),
    minY: Math.min(e.a.y, e.b.y),
    maxY: Math.max(e.a.y, e.b.y),
  }));
  const boxPad = WELD;
  for (let i = 0; i < raw.length; i++) {
    for (let j = i + 1; j < raw.length; j++) {
      const ei = raw[i]!;
      const ej = raw[j]!;
      if (ei.shape === ej.shape) continue; // 简单多边形自身不相交
      const bi = boxes[i]!;
      const bj = boxes[j]!;
      if (bi.maxX < bj.minX - boxPad || bj.maxX < bi.minX - boxPad || bi.maxY < bj.minY - boxPad || bj.maxY < bi.minY - boxPad) {
        stats.bboxCulled++;
        continue;
      }
      stats.edgePairTests++;
      const hit = intersectSegments(ei.a, ei.b, ej.a, ej.b);
      if (!hit) continue;
      if (hit.proper) stats.intersections++;
      if (hit.collinearOverlap) stats.collinearPairs++;
      for (const t of hit.tSplits) ei.splits.push(t);
      for (const u of hit.uSplits) ej.splits.push(u);
    }
  }

  // 3) 焊接顶点 + 切分，迭代清洗 T 结点
  const vertexPos: Vec2[] = [];
  const weldBuckets = new Map<string, number[]>();
  function weldKey(cx: number, cy: number): string {
    return `${cx}|${cy}`;
  }
  function intern(pt: Vec2): number {
    const cx = Math.round(pt.x / WELD);
    const cy = Math.round(pt.y / WELD);
    // 查 3×3 邻域，取容差内最近的已焊顶点
    let best = -1;
    let bestD = WELD * WELD;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = weldBuckets.get(weldKey(cx + dx, cy + dy));
        if (!list) continue;
        for (const id of list) {
          const p = vertexPos[id]!;
          const d2 = (p.x - pt.x) ** 2 + (p.y - pt.y) ** 2;
          if (d2 <= bestD) {
            bestD = d2;
            best = id;
          }
        }
      }
    }
    if (best >= 0) {
      // 已焊顶点位置取融合平均，抑制累积漂移
      const p = vertexPos[best]!;
      vertexPos[best] = { x: (p.x + pt.x) / 2, y: (p.y + pt.y) / 2 };
      return best;
    }
    const id = vertexPos.length;
    vertexPos.push({ x: pt.x, y: pt.y });
    const k = weldKey(cx, cy);
    const list = weldBuckets.get(k);
    if (list) list.push(id);
    else weldBuckets.set(k, [id]);
    return id;
  }

  let subEdges: SubEdge[] = [];
  for (const e of raw) {
    const ts = e.splits.slice().sort((a, b) => a - b);
    const kept: number[] = [];
    for (const t of ts) {
      if (kept.length === 0 || t - kept[kept.length - 1]! > 1e-7) kept.push(t);
    }
    if (kept[kept.length - 1]! < 1 - 1e-7) kept.push(1);
    for (let k = 0; k + 1 < kept.length; k++) {
      const a = intern(pointOnEdge(e, kept[k]!));
      const b = intern(pointOnEdge(e, kept[k + 1]!));
      if (a === b) continue;
      subEdges.push({ a, b });
      stats.splitEdges++;
    }
  }

  // 3b) T 结点清洗：端点若落在另一条子边内部（容差内），在该处切分那条边
  for (let pass = 0; pass < 6; pass++) {
    let changed = false;
    const nextEdges: SubEdge[] = [];
    for (const se of subEdges) {
      const pa = vertexPos[se.a]!;
      const pb = vertexPos[se.b]!;
      const d = vsub(pb, pa);
      const len2 = vdot(d, d);
      if (len2 < WELD * WELD) {
        changed = true;
        continue; // 退化边丢弃
      }
      // 收集落在该边内部的顶点（来自其它边）
      const cuts: { id: number; t: number }[] = [];
      for (let vid = 0; vid < vertexPos.length; vid++) {
        if (vid === se.a || vid === se.b) continue;
        const q = vertexPos[vid]!;
        const t = vdot(vsub(q, pa), d) / len2;
        if (t <= 1e-6 || t >= 1 - 1e-6) continue;
        const proj = { x: pa.x + d.x * t, y: pa.y + d.y * t };
        if (vlen(vsub(proj, q)) <= WELD) cuts.push({ id: vid, t });
      }
      if (cuts.length === 0) {
        nextEdges.push(se);
        continue;
      }
      changed = true;
      cuts.sort((x, y) => x.t - y.t);
      let prev = se.a;
      for (const c of cuts) {
        if (c.id === prev) continue;
        nextEdges.push({ a: prev, b: c.id });
        prev = c.id;
      }
      if (prev !== se.b) nextEdges.push({ a: prev, b: se.b });
    }
    subEdges = nextEdges;
    if (!changed) break;
  }

  // 4) 去重重合边（无向端点对）
  const uniqueMap = new Map<string, SubEdge>();
  for (const se of subEdges) {
    if (se.a === se.b) continue;
    const key = se.a < se.b ? `${se.a}_${se.b}` : `${se.b}_${se.a}`;
    if (uniqueMap.has(key)) {
      stats.coincidentMerged++;
      continue;
    }
    uniqueMap.set(key, se);
  }
  const unique = [...uniqueMap.values()];
  stats.uniqueEdges = unique.length;

  // 5) 判定每条唯一边是否属于并集边界（探针：两侧绕数比较）
  const dirEdges: DirEdge[] = [];
  for (const e of unique) {
    const pa = vertexPos[e.a]!;
    const pb = vertexPos[e.b]!;
    const d = vsub(pb, pa);
    const len = vlen(d);
    if (len < WELD) continue;
    const nrm = { x: -d.y / len, y: d.x / len };
    const mid = { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 };
    const probe = Math.max(WELD, Math.min(len * 0.25, PROBE_CAP));
    const leftPt = { x: mid.x + nrm.x * probe, y: mid.y + nrm.y * probe };
    const rightPt = { x: mid.x - nrm.x * probe, y: mid.y - nrm.y * probe };
    const leftIn = pointInPolys(leftPt, shapes);
    const rightIn = pointInPolys(rightPt, shapes);
    if (leftIn === rightIn) {
      if (leftIn) stats.droppedInside++;
      else stats.droppedOutside++;
      continue;
    }
    // 边分裂方向：实体在左侧
    if (leftIn) dirEdges.push({ a: e.a, b: e.b, angle: Math.atan2(d.y, d.x), used: false });
    else dirEdges.push({ a: e.b, b: e.a, angle: Math.atan2(-d.y, -d.x), used: false });
    stats.boundaryEdges++;
  }

  // 6) 追踪边界环（顺时针取最近出边）
  const outgoing = new Map<number, number[]>();
  dirEdges.forEach((de, idx) => {
    const list = outgoing.get(de.a);
    if (list) list.push(idx);
    else outgoing.set(de.a, [idx]);
  });
  const normalize2pi = (a: number): number => {
    let v = a % (Math.PI * 2);
    if (v <= 0) v += Math.PI * 2;
    return v;
  };

  const loops: Poly[] = [];
  for (let startIdx = 0; startIdx < dirEdges.length; startIdx++) {
    const startEdge = dirEdges[startIdx]!;
    if (startEdge.used) continue;
    const startA = startEdge.a;
    const pts: Vec2[] = [vertexPos[startA]!];
    let cur = startEdge;
    let closed = false;
    let guard = 0;
    const limit = dirEdges.length + 5;
    while (guard++ < limit) {
      if (cur.used) break;
      cur.used = true;
      const headPos = vertexPos[cur.b]!;
      if (cur.b === startA) {
        closed = true;
        break;
      }
      pts.push(headPos);
      const tailPos = vertexPos[cur.a]!;
      const revAngle = Math.atan2(tailPos.y - headPos.y, tailPos.x - headPos.x);
      const outs = outgoing.get(cur.b) ?? [];
      let best = -1;
      let bestCw = Infinity;
      for (const oi of outs) {
        const oe = dirEdges[oi]!;
        if (oe.used) continue;
        let cw = normalize2pi(revAngle - oe.angle);
        if (cw < 1e-9) cw += Math.PI * 2;
        if (cw < bestCw) {
          bestCw = cw;
          best = oi;
        }
      }
      if (best < 0) break;
      cur = dirEdges[best]!;
    }
    if (!closed) {
      stats.openChains++;
      continue;
    }
    const simp = simplifyLoop(pts);
    if (simp.length >= 3 && Math.abs(signedArea(simp)) > WELD * WELD) loops.push(simp);
  }

  stats.loops = loops.length;
  return { loops, stats };
}

/** 多笔增量合并：逐笔把新形状并入当前实体，记录每次并集的求交工作量 */
export interface IncrementalResult extends UnionResult {
  steps: UnionStats[];
}

export function incrementalUnion(groups: Poly[][]): IncrementalResult {
  const aggregate: UnionStats = {
    shapes: 0,
    sourceEdges: 0,
    edgePairTests: 0,
    bboxCulled: 0,
    intersections: 0,
    collinearPairs: 0,
    splitEdges: 0,
    coincidentMerged: 0,
    uniqueEdges: 0,
    boundaryEdges: 0,
    droppedInside: 0,
    droppedOutside: 0,
    loops: 0,
    openChains: 0,
  };
  const steps: UnionStats[] = [];
  let loops: Poly[] = [];
  for (const group of groups) {
    const sources = [...loops, ...group];
    const res = unionPolygons(sources);
    loops = res.loops;
    steps.push(res.stats);
    aggregate.shapes += group.length;
    aggregate.sourceEdges += res.stats.sourceEdges;
    aggregate.edgePairTests += res.stats.edgePairTests;
    aggregate.bboxCulled += res.stats.bboxCulled;
    aggregate.intersections += res.stats.intersections;
    aggregate.collinearPairs += res.stats.collinearPairs;
    aggregate.splitEdges += res.stats.splitEdges;
    aggregate.coincidentMerged += res.stats.coincidentMerged;
    aggregate.uniqueEdges += res.stats.uniqueEdges;
    aggregate.boundaryEdges += res.stats.boundaryEdges;
    aggregate.droppedInside += res.stats.droppedInside;
    aggregate.droppedOutside += res.stats.droppedOutside;
    aggregate.openChains += res.stats.openChains;
  }
  aggregate.loops = loops.length;
  return { loops, stats: aggregate, steps };
}
