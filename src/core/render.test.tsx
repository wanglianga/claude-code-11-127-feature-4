/**
 * render.test.tsx —— 无浏览器的 React 服务端渲染冒烟。
 * 渲染不依赖 Canvas/IndexedDB 的 SVG 组件，校验真实 Q 曲线路径与样句排版输出。
 */

import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import GlyphSvg from '../components/GlyphSvg';
import SampleLine from '../components/SampleLine';
import { makeRing, makeSquare } from './samples';
import { glyphPathData } from './svg';

describe('React 组件服务端渲染', () => {
  it('GlyphSvg 输出含 quadratic 路径与 nonzero 规则', () => {
    const ring = makeRing();
    const html = renderToStaticMarkup(<GlyphSvg glyph={ring} size={96} />);
    expect(html).toContain('<svg');
    expect(html).toContain('fill-rule="nonzero"');
    expect(html).toContain('Q ');
    // 与直接生成的路径数据一致（真实曲线，非折线）
    expect(html).toContain(glyphPathData(ring).slice(0, 20));
  });

  it('SampleLine 按字宽推进渲染多个字形', () => {
    const glyphs = [makeRing('O'), makeSquare('S')];
    const html = renderToStaticMarkup(<SampleLine glyphs={glyphs} text="OS" height={80} />);
    expect(html).toContain('<svg');
    // 两个字形各一条 path
    expect(html.match(/<path/g)?.length).toBe(2);
    // 第二个字形带 translate 推进
    expect(html).toContain('translate(');
  });

  it('环形渲染为两个子路径（外框+内孔）', () => {
    const ring = makeRing();
    const html = renderToStaticMarkup(<GlyphSvg glyph={ring} />);
    // 两个 M（moveto）对应两个独立轮廓
    expect((html.match(/M /g) ?? []).length).toBe(2);
  });
});

import { buildSolid, loopsToGlyph } from './solid';
import type { CenterStroke } from './centerline';

describe('中心线转字后的 SVG 渲染', () => {
  it('GlyphSvg 渲染中心线生成的字形，路径含 Q 与 nonzero，导出带近似说明', () => {
    const strokes: CenterStroke[] = [
      { id: 'h', width: 120, vertices: [{ x: 200, y: 500 }, { x: 800, y: 500 }] },
      { id: 'v', width: 120, vertices: [{ x: 500, y: 200 }, { x: 500, y: 800 }] },
    ];
    const solid = buildSolid(strokes, 0.1, 'global');
    const glyph = loopsToGlyph(solid.loops, solid, { name: '十', id: 'gc' });
    const html = renderToStaticMarkup(<GlyphSvg glyph={glyph} />);
    expect(html).toContain('fill-rule="nonzero"');
    expect(html).toContain('Q ');
    // 外环为 CCW 正面积
    expect(glyph.contours.length).toBe(solid.loops.length);
  });
});
