import React, { useEffect, useRef } from 'react';

export const VIDEO_QUALITY_OPTIONS = [
  { value: 'auto', label: '自动最高' },
  { value: '1080p', label: '1080P' },
  { value: '720p', label: '720P' },
  { value: '540p', label: '540P' },
  { value: '480p', label: '480P' },
  { value: '360p', label: '360P' },
];

export const ENHANCE_MODE_OPTIONS = [
  { value: 'off', label: '原画', fullLabel: '关闭（原画）', desc: '不做额外渲染处理，最低功耗' },
  { value: 'cas', label: '清晰 CAS', fullLabel: '清晰锐化（WebGL CAS）', desc: 'AMD FSR 对比度自适应锐化，适合真人短剧' },
  { value: 'anime4k', label: '漫剧超分', fullLabel: '漫剧增强（WebGL Anime4K）', desc: '轻量边缘线条重建与抗锯齿，适合漫剧 / AI 剧' },
  { value: 'css-sharp', label: '轻锐化', fullLabel: '轻量锐利（SVG 滤镜）', desc: '零显卡负担，轻度边缘锐化兜底' },
  { value: 'css-vivid', label: '通透', fullLabel: '通透锐利（SVG + 色彩）', desc: '轻微锐化并提升对比度与通透度' },
];

export function isWebglEnhanceMode(mode) {
  return mode === 'cas' || mode === 'anime4k';
}

export function getCssEnhanceFilter(mode, strength = 0.6) {
  const s = Math.min(1, Math.max(0.2, Number(strength) || 0.6));
  if (mode === 'css-sharp') {
    const contrast = (1 + 0.04 * s).toFixed(3);
    return `url(#hg-sharpen-light) contrast(${contrast})`;
  }
  if (mode === 'css-vivid') {
    const contrast = (1 + 0.1 * s).toFixed(3);
    const saturate = (1 + 0.12 * s).toFixed(3);
    const brightness = (1 + 0.02 * s).toFixed(3);
    return `url(#hg-sharpen-vivid) contrast(${contrast}) saturate(${saturate}) brightness(${brightness})`;
  }
  return 'none';
}

/**
 * 全局轻量 SVG 锐化滤镜定义（挂在 DOM 中一次即可复用）
 */
export function EnhanceSvgFilters() {
  return (
    <svg width="0" height="0" aria-hidden="true" className="pointer-events-none absolute">
      <defs>
        <filter id="hg-sharpen-light">
          <feConvolveMatrix
            order="3 3"
            preserveAlpha="true"
            kernelMatrix="0 -0.25 0 -0.25 2 -0.25 0 -0.25 0"
          />
        </filter>
        <filter id="hg-sharpen-vivid">
          <feConvolveMatrix
            order="3 3"
            preserveAlpha="true"
            kernelMatrix="0 -0.42 0 -0.42 2.68 -0.42 0 -0.42 0"
          />
        </filter>
      </defs>
    </svg>
  );
}

const VERT_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = (a_pos + 1.0) * 0.5;
  v_uv.y = 1.0 - v_uv.y;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

// AMD FSR 1.0 CAS（对比度自适应锐化）轻量 5-tap WebGL 实现
const FRAG_CAS = `
precision mediump float;
uniform sampler2D u_tex;
uniform vec2 u_texel;
uniform float u_strength;
varying vec2 v_uv;

void main() {
  vec3 a = texture2D(u_tex, v_uv + vec2(0.0, -u_texel.y)).rgb;
  vec3 b = texture2D(u_tex, v_uv + vec2(-u_texel.x, 0.0)).rgb;
  vec3 c = texture2D(u_tex, v_uv).rgb;
  vec3 d = texture2D(u_tex, v_uv + vec2(u_texel.x, 0.0)).rgb;
  vec3 e = texture2D(u_tex, v_uv + vec2(0.0, u_texel.y)).rgb;

  vec3 minRGB = min(c, min(min(a, b), min(d, e)));
  vec3 maxRGB = max(c, max(max(a, b), max(d, e)));
  vec3 amp = clamp(min(minRGB, 1.0 - maxRGB) / max(maxRGB, vec3(0.0001)), 0.0, 1.0);
  amp = sqrt(amp);

  float peak = mix(-0.125, -0.2, clamp(u_strength, 0.0, 1.0));
  vec3 w = amp * peak;
  vec3 outRGB = (c + (a + b + d + e) * w) / (1.0 + 4.0 * w);
  gl_FragColor = vec4(clamp(outRGB, 0.0, 1.0), 1.0);
}
`;

// 轻量 Anime4K 风格边缘线条重建 + 对比度增强（适合漫剧 / AI 剧）
const FRAG_ANIME4K = `
precision mediump float;
uniform sampler2D u_tex;
uniform vec2 u_texel;
uniform float u_strength;
varying vec2 v_uv;

float luma(vec3 c) {
  return dot(c, vec3(0.299, 0.587, 0.114));
}

void main() {
  vec3 tl = texture2D(u_tex, v_uv + vec2(-u_texel.x, -u_texel.y)).rgb;
  vec3 t  = texture2D(u_tex, v_uv + vec2(0.0, -u_texel.y)).rgb;
  vec3 tr = texture2D(u_tex, v_uv + vec2(u_texel.x, -u_texel.y)).rgb;
  vec3 l  = texture2D(u_tex, v_uv + vec2(-u_texel.x, 0.0)).rgb;
  vec3 c  = texture2D(u_tex, v_uv).rgb;
  vec3 r  = texture2D(u_tex, v_uv + vec2(u_texel.x, 0.0)).rgb;
  vec3 bl = texture2D(u_tex, v_uv + vec2(-u_texel.x, u_texel.y)).rgb;
  vec3 b  = texture2D(u_tex, v_uv + vec2(0.0, u_texel.y)).rgb;
  vec3 br = texture2D(u_tex, v_uv + vec2(u_texel.x, u_texel.y)).rgb;

  // Sobel 边缘梯度强度
  float gx = -luma(tl) - 2.0 * luma(l) - luma(bl) + luma(tr) + 2.0 * luma(r) + luma(br);
  float gy = -luma(tl) - 2.0 * luma(t) - luma(tr) + luma(bl) + 2.0 * luma(b) + luma(br);
  float edge = clamp(sqrt(gx * gx + gy * gy) * 1.4, 0.0, 1.0);

  // 拉普拉斯细节提锐 + 暗线压深（改善漫剧/AI 剧糊边与压缩振铃）
  vec3 blur = (t + l + r + b) * 0.25;
  vec3 detail = c - blur;
  float s = clamp(u_strength, 0.0, 1.0);
  vec3 sharpened = c + detail * mix(0.45, 1.25, s) * (0.4 + 0.6 * edge);

  // 对高梯度边缘做轻度暗化以强化轮廓线条
  float minLuma = min(luma(c), min(min(luma(t), luma(b)), min(luma(l), luma(r))));
  float lineBoost = (luma(c) - minLuma) * edge * mix(0.12, 0.34, s);
  vec3 finalColor = sharpened - vec3(lineBoost * 0.55);

  gl_FragColor = vec4(clamp(finalColor, 0.0, 1.0), 1.0);
}
`;

function compileShader(gl, type, source) {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, source);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

function createProgram(gl, fragSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  if (!vs || !fs) return null;
  const prog = gl.createProgram();
  if (!prog) return null;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

/**
 * 实时 WebGL 着色器超分 / 锐化叠加层（pointer-events-none，不干扰点击、全屏与画中画）
 */
export function VideoEnhanceCanvas({
  videoRef,
  mode = 'off',
  strength = 0.6,
  fitMode = 'contain',
  active = false,
  onFallback,
}) {
  const canvasRef = useRef(null);
  const strengthRef = useRef(strength);
  strengthRef.current = strength;
  const onFallbackRef = useRef(onFallback);
  onFallbackRef.current = onFallback;

  useEffect(() => {
    if (!active || !isWebglEnhanceMode(mode)) return undefined;
    const canvas = canvasRef.current;
    const video = videoRef?.current;
    if (!canvas || !video) return undefined;

    const gl = canvas.getContext('webgl', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
    if (!gl) {
      onFallbackRef.current?.();
      return undefined;
    }

    const fragSrc = mode === 'anime4k' ? FRAG_ANIME4K : FRAG_CAS;
    const program = createProgram(gl, fragSrc);
    if (!program) {
      onFallbackRef.current?.();
      return undefined;
    }

    gl.useProgram(program);
    const posBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW
    );
    const aPos = gl.getAttribLocation(program, 'a_pos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    const uTex = gl.getUniformLocation(program, 'u_tex');
    const uTexel = gl.getUniformLocation(program, 'u_texel');
    const uStrength = gl.getUniformLocation(program, 'u_strength');
    gl.uniform1i(uTex, 0);

    let disposed = false;
    let failed = false;
    let rvfcId = 0;
    let rafId = 0;

    const renderFrame = () => {
      if (disposed || failed) return;
      const vw = video.videoWidth || 0;
      const vh = video.videoHeight || 0;
      if (vw > 0 && vh > 0 && video.readyState >= 2) {
        if (canvas.width !== vw || canvas.height !== vh) {
          canvas.width = vw;
          canvas.height = vh;
        }
        try {
          gl.viewport(0, 0, vw, vh);
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
          gl.uniform2f(uTexel, 1 / vw, 1 / vh);
          gl.uniform1f(uStrength, Math.min(1, Math.max(0.2, Number(strengthRef.current) || 0.6)));
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        } catch {
          failed = true;
          onFallbackRef.current?.();
        }
      }
    };

    const scheduleNext = () => {
      if (disposed || failed) return;
      if (typeof video.requestVideoFrameCallback === 'function') {
        rvfcId = video.requestVideoFrameCallback(() => {
          renderFrame();
          scheduleNext();
        });
      } else {
        rafId = requestAnimationFrame(() => {
          if (!video.paused) renderFrame();
          scheduleNext();
        });
      }
    };

    const onLoadedOrSeeked = () => renderFrame();
    const onContextLost = (e) => {
      e.preventDefault();
      failed = true;
      onFallbackRef.current?.();
    };

    video.addEventListener('seeked', onLoadedOrSeeked);
    video.addEventListener('loadeddata', onLoadedOrSeeked);
    video.addEventListener('play', onLoadedOrSeeked);
    canvas.addEventListener('webglcontextlost', onContextLost);

    renderFrame();
    scheduleNext();

    return () => {
      disposed = true;
      if (rvfcId && typeof video.cancelVideoFrameCallback === 'function') {
        try {
          video.cancelVideoFrameCallback(rvfcId);
        } catch {}
      }
      if (rafId) cancelAnimationFrame(rafId);
      video.removeEventListener('seeked', onLoadedOrSeeked);
      video.removeEventListener('loadeddata', onLoadedOrSeeked);
      video.removeEventListener('play', onLoadedOrSeeked);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      try {
        gl.deleteTexture(tex);
        gl.deleteBuffer(posBuf);
        gl.deleteProgram(program);
      } catch {}
    };
  }, [active, mode, videoRef]);

  if (!active || !isWebglEnhanceMode(mode)) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={`pointer-events-none absolute inset-0 z-[15] h-full w-full ${
        fitMode === 'cover' ? 'object-cover' : 'object-contain'
      }`}
    />
  );
}
