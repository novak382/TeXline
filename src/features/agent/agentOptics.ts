import type { AiPilotDecorationState } from '../../editor/aiPilotExtension';
import { detachLiquidGlassElement, syncLiquidGlassElement } from '../../ui/liquidGlass';
import { clearInverseAgentBeam } from '../../ui/syncOptics';

export interface AiPilotVisualState {
  active: boolean;
  phase: string;
  paused?: boolean;
  clientName?: string;
  client?: { name?: string; version?: string; sessionId?: string; transport?: string } | null;
  tool?: string;
  file?: string;
  line?: number;
  endLine?: number;
  caretPos?: number;
  scopeStartLine?: number;
  scopeEndLine?: number;
  page?: number;
  pdf?: { page?: number; action?: string } | null;
  summary?: string;
  hunkCount?: number;
}

export interface AgentOpticsEditorAdapter {
  setAiPilotState: (s: AiPilotDecorationState | null) => void;
  getLineVisualCoords?: (line: number) => { top: number; bottom: number; left: number } | null;
  getScopeForLine?: (line: number) => { startLine: number; endLine: number } | null;
}

export interface MountAgentOpticsOptions {
  container: HTMLElement;
  editor: AgentOpticsEditorAdapter;
  onYield: () => void;
  t: (key: string, params?: Record<string, string | number>) => string;
  isFocusMode: () => boolean;
}

export interface AgentOpticsHandle {
  update(state: AiPilotVisualState): void;
  clearImmediate(): void;
  dispose(): void;
}

const PHASE_LABEL_KEYS: Record<string, string> = {
  linked: 'aiPilot.perceiving',
  perceiving: 'aiPilot.perceiving',
  navigating: 'aiPilot.navigating',
  editing: 'aiPilot.editing',
  compiling: 'aiPilot.compiling',
  inspecting_pdf: 'aiPilot.inspectingPdf',
  verifying: 'aiPilot.verifying',
};

function isReducedMotion(container: HTMLElement): boolean {
  if (typeof document !== 'undefined') {
    if (document.documentElement.classList.contains('reduce-motion')) return true;
    if (document.body?.classList?.contains('reduce-motion')) return true;
  }
  if (container.closest?.('.reduce-motion')) return true;
  return typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function resolveClientLabel(state: AiPilotVisualState): string {
  const raw = (state.clientName || state.client?.name || '').trim();
  return raw ? raw.slice(0, 28) : 'MCP';
}

function resolveAriaPhase(
  state: AiPilotVisualState,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  if (state.paused) return t('aiPilot.paused');
  const phase = state.phase || 'perceiving';
  if (phase === 'inspecting_pdf') {
    const rawPage = state.page ?? state.pdf?.page;
    const page = typeof rawPage === 'number' && Number.isFinite(rawPage) && rawPage >= 1 ? Math.round(rawPage) : 1;
    return t('aiPilot.inspectingPdf', { page });
  }
  const key = PHASE_LABEL_KEYS[phase] || 'aiPilot.perceiving';
  return t(key);
}

export function mountAgentOptics(opts: MountAgentOpticsOptions): AgentOpticsHandle {
  let capsuleEl: HTMLElement | null = null;
  let labelEl: HTMLSpanElement | null = null;
  let yieldBtnEl: HTMLButtonElement | null = null;
  let scanLayerEl: HTMLElement | null = null;
  let scanBeamEl: HTMLElement | null = null;
  let scanAnim: Animation | null = null;
  let glassRaf = 0;
  let scanRaf = 0;
  let lastScanY: number | null = null;
  let disposed = false;

  const cancelPendingFrames = () => {
    if (glassRaf) {
      window.cancelAnimationFrame(glassRaf);
      glassRaf = 0;
    }
    if (scanRaf) {
      window.cancelAnimationFrame(scanRaf);
      scanRaf = 0;
    }
    if (scanAnim) {
      try { scanAnim.cancel(); } catch { /* ignore */ }
      scanAnim = null;
    }
  };

  const unmountCapsule = () => {
    if (!capsuleEl) return;
    detachLiquidGlassElement(capsuleEl);
    capsuleEl.remove();
    capsuleEl = null;
    labelEl = null;
    yieldBtnEl = null;
  };

  const unmountScanLayer = () => {
    if (scanRaf) {
      window.cancelAnimationFrame(scanRaf);
      scanRaf = 0;
    }
    if (scanAnim) {
      try { scanAnim.cancel(); } catch { /* ignore */ }
      scanAnim = null;
    }
    if (scanLayerEl) {
      scanLayerEl.remove();
      scanLayerEl = null;
      scanBeamEl = null;
    }
    lastScanY = null;
  };

  const ensureCapsule = (): HTMLElement => {
    if (capsuleEl?.isConnected) return capsuleEl;
    const el = document.createElement('div');
    el.id = 'ai-pilot-capsule';
    // Reuse `.focus-capsule` so Snell liquid glass applies with zero extra backdrop-filter rules.
    el.className = 'focus-capsule ai-pilot-capsule';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');

    const needle = document.createElement('span');
    needle.className = 'ai-pilot-needle';
    needle.setAttribute('aria-hidden', 'true');

    const label = document.createElement('span');
    label.className = 'ai-pilot-label';

    const sep = document.createElement('span');
    sep.className = 'ai-pilot-sep';
    sep.setAttribute('aria-hidden', 'true');

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ai-pilot-yield';
    btn.addEventListener('mousedown', (ev) => {
      ev.preventDefault();
    });
    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      opts.onYield();
    });

    el.append(needle, label, sep, btn);
    opts.container.appendChild(el);
    capsuleEl = el;
    labelEl = label;
    yieldBtnEl = btn;
    return el;
  };

  const scheduleGlassSync = () => {
    if (glassRaf || disposed || !capsuleEl?.isConnected) return;
    glassRaf = window.requestAnimationFrame(() => {
      glassRaf = 0;
      if (!disposed && capsuleEl?.isConnected) syncLiquidGlassElement(capsuleEl);
    });
  };

  const placeScanBeam = (line: number | undefined, phase: string) => {
    if (scanRaf) {
      window.cancelAnimationFrame(scanRaf);
      scanRaf = 0;
    }
    if (
      disposed ||
      opts.isFocusMode() ||
      isReducedMotion(opts.container) ||
      typeof line !== 'number' ||
      !Number.isFinite(line) ||
      !opts.editor.getLineVisualCoords
    ) {
      unmountScanLayer();
      return;
    }

    const commit = () => {
      if (disposed || opts.isFocusMode() || isReducedMotion(opts.container)) {
        unmountScanLayer();
        return;
      }
      const coords = opts.editor.getLineVisualCoords?.(line);
      const hostRect = opts.container.getBoundingClientRect();
      if (!coords || hostRect.height <= 0) {
        unmountScanLayer();
        return;
      }
      const nextY = Math.round(coords.bottom - hostRect.top);
      if (nextY < 0 || nextY > hostRect.height) {
        unmountScanLayer();
        return;
      }

      if (!scanLayerEl?.isConnected) {
        const layer = document.createElement('div');
        layer.id = 'ai-scan-layer';
        layer.className = 'ai-scan-layer';
        layer.setAttribute('aria-hidden', 'true');
        const beam = document.createElement('div');
        beam.className = 'ai-scan-beam';
        layer.appendChild(beam);
        opts.container.appendChild(layer);
        scanLayerEl = layer;
        scanBeamEl = beam;
      }

      scanLayerEl.dataset.phase = phase;
      const beam = scanBeamEl!;
      const targetTransform = `translate3d(0, ${nextY}px, 0)`;

      if (lastScanY !== null && Math.abs(nextY - lastScanY) >= 2 && typeof beam.animate === 'function') {
        if (scanAnim) {
          try { scanAnim.cancel(); } catch { /* ignore */ }
          scanAnim = null;
        }
        const fromY = lastScanY;
        beam.style.transform = targetTransform;
        const anim = beam.animate(
          [
            { transform: `translate3d(0, ${fromY}px, 0)` },
            { transform: targetTransform },
          ],
          { duration: 210, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
        );
        scanAnim = anim;
        anim.onfinish = () => {
          if (scanAnim === anim) scanAnim = null;
        };
      } else {
        beam.style.transform = targetTransform;
      }
      lastScanY = nextY;
    };

    // The first beam belongs to the same paint as the new CM gutter and caret.
    // A busy compositor can defer rAF beyond the entire activity. Only pay for
    // the initial measurement once, then coalesce moves in the frame below.
    if (!scanLayerEl?.isConnected) commit();
    // A pending CM6 jump/scrollIntoView may settle after the first measurement.
    scanRaf = window.requestAnimationFrame(() => {
      scanRaf = 0;
      commit();
    });
  };

  const clearImmediate = () => {
    cancelPendingFrames();
    if (typeof document !== 'undefined') {
      delete document.documentElement.dataset.aiPilot;
    }
    unmountCapsule();
    unmountScanLayer();
    clearInverseAgentBeam();
    opts.editor.setAiPilotState(null);
  };

  const update = (state: AiPilotVisualState) => {
    if (disposed) return;
    if (!state || !state.active || state.phase === 'idle' || opts.isFocusMode()) {
      clearImmediate();
      return;
    }

    const phase = state.phase || 'perceiving';
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.aiPilot = phase;
    }

    const capsule = ensureCapsule();
    capsule.dataset.phase = phase;
    // Wordless optics: visible capsule shows ONLY WHO (<ClientName>) + OVERRIDE (Esc takeover).
    // Optical kinematics and `data-phase` convey WHAT & WHERE; screen-reader phase lives in aria-label.
    const client = resolveClientLabel(state);
    const ariaPhase = resolveAriaPhase(state, opts.t);
    const takeoverLabel = opts.t('aiPilot.takeover');
    capsule.setAttribute('aria-label', ariaPhase ? `${client} · ${ariaPhase}` : client);

    let sizeChanged = false;
    if (labelEl && labelEl.textContent !== client) {
      labelEl.textContent = client;
      sizeChanged = true;
    }
    if (yieldBtnEl && yieldBtnEl.textContent !== takeoverLabel) {
      yieldBtnEl.textContent = takeoverLabel;
      yieldBtnEl.setAttribute('aria-label', takeoverLabel);
      sizeChanged = true;
    }
    const reduced = isReducedMotion(opts.container);
    if (reduced) {
      if (glassRaf) {
        window.cancelAnimationFrame(glassRaf);
        glassRaf = 0;
      }
      unmountScanLayer();
      clearInverseAgentBeam();
      detachLiquidGlassElement(capsule);
    } else if (sizeChanged || !capsule.style.getPropertyValue('--lg-lens-url')) {
      scheduleGlassSync();
    }

    const targetLine = typeof state.line === 'number' && Number.isFinite(state.line) ? Math.round(state.line) : undefined;
    const scope =
      typeof state.scopeStartLine === 'number' && typeof state.scopeEndLine === 'number'
        ? { startLine: state.scopeStartLine, endLine: state.scopeEndLine }
        : targetLine !== undefined
          ? (opts.editor.getScopeForLine?.(targetLine) ?? { startLine: targetLine, endLine: state.endLine ?? targetLine })
          : null;

    opts.editor.setAiPilotState({
      active: true,
      phase,
      line: targetLine,
      endLine: state.endLine,
      caretPos: state.caretPos,
      scopeStartLine: scope?.startLine,
      scopeEndLine: scope?.endLine,
    });

    if (!reduced) {
      placeScanBeam(targetLine, phase);
    }
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    clearImmediate();
  };

  return { update, clearImmediate, dispose };
}
