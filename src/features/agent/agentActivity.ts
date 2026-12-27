export type AiPilotPhase =
  | 'idle'
  | 'linked'
  | 'perceiving'
  | 'navigating'
  | 'editing'
  | 'compiling'
  | 'inspecting_pdf'
  | 'verifying';

export interface AiPilotPdfSignal {
  action: 'aim' | 'inspect' | 'capture' | 'answer' | 'clear';
  page: number;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  cropYFrac?: number;
  cropHFrac?: number;
  scroll?: boolean;
  buildGen?: number;
}

export interface AiPilotClientInfo {
  name?: string;
  version?: string;
  sessionId?: string;
  transport?: string;
}

export interface AiPilotActivityEvent {
  reqId?: string;
  operationId?: string;
  controlEpoch: number;
  stage: 'start' | 'progress' | 'end' | 'error' | 'cancelled' | 'paused' | 'resumed';
  phase?: AiPilotPhase;
  tool?: string;
  client?: AiPilotClientInfo;
  silent?: boolean;
  file?: string;
  line?: number;
  endLine?: number;
  summary?: string;
  hunkCount?: number;
  mode?: string;
  pdf?: AiPilotPdfSignal;
  error?: string;
  timedOut?: boolean;
}

export interface AiPilotState {
  active: boolean;
  paused: boolean;
  phase: AiPilotPhase;
  controlEpoch: number;
  reqId: string;
  operationId: string;
  tool: string;
  clientName: string;
  file: string;
  line?: number;
  endLine?: number;
  summary: string;
  hunkCount?: number;
  mode?: string;
  pdf?: AiPilotPdfSignal;
  beamBurstSeq: number;
  updatedAt: number;
}

export interface AgentActivityControllerOptions {
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => number;
  clearTimer?: (id: number) => void;
  fastReadDelayMs?: number;
  retargetIntervalMs?: number;
  settleMs?: number;
  captureSettleMs?: number;
  onYieldRequest?: (opts: { cooldownMs: number; reason: string }) => void;
}

const MAX_ACTIVE_OPS = 32;
const FAST_READ_TOOLS = new Set(['get_workspace_state', 'get_structure', 'get_paper_map', 'run_preflight']);

const DEFAULT_CLIENT_MAP: Record<string, string> = {
  antigravity: 'Antigravity',
  codex: 'Codex',
  claude: 'Claude',
  'claude-code': 'Claude',
  claudecode: 'Claude',
  'claude-desktop': 'Claude',
  cursor: 'Cursor',
  cli: 'CLI',
  'texline-cli': 'CLI',
};

export function sanitizeClientDisplayName(raw?: string): string {
  if (!raw || typeof raw !== 'string') return 'MCP';
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40);
  if (!cleaned) return 'MCP';
  const key = cleaned.toLowerCase();
  return Object.prototype.hasOwnProperty.call(DEFAULT_CLIENT_MAP, key) ? DEFAULT_CLIENT_MAP[key] : cleaned;
}

export function inferPhaseFromTool(tool?: string, explicit?: AiPilotPhase): AiPilotPhase {
  if (explicit && explicit !== 'idle') return explicit;
  switch (tool) {
    case 'get_workspace_state':
    case 'get_structure':
    case 'get_paper_map':
    case 'run_preflight':
      return 'perceiving';
    case 'navigate':
      return 'navigating';
    case 'propose_edit':
    case 'revert_agent_turn':
      return 'editing';
    case 'compile':
      return 'compiling';
    case 'inspect_pdf_region':
    case 'render_pdf_page':
      return 'inspecting_pdf';
    case 'trace_impact':
      return 'verifying';
    default:
      return 'linked';
  }
}

function makeIdleState(controlEpoch: number, paused: boolean, beamBurstSeq: number, updatedAt: number): AiPilotState {
  return {
    active: false,
    paused,
    phase: 'idle',
    controlEpoch,
    reqId: '',
    operationId: '',
    tool: '',
    clientName: '',
    file: '',
    summary: '',
    beamBurstSeq,
    updatedAt,
  };
}

function makeTargetSignature(st: AiPilotState): string {
  const p = st.pdf;
  const pdfPart = p
    ? `${p.action}:${p.page}:${Math.round(p.x ?? 0)}:${Math.round(p.y ?? 0)}:${p.scroll ? 1 : 0}`
    : '';
  return `${st.phase}|${st.clientName}|${st.file}|${st.line ?? ''}|${st.endLine ?? ''}|${st.summary}|${pdfPart}`;
}

export class AgentActivityController {
  private readonly nowFn: () => number;
  private readonly setTimerFn: (fn: () => void, ms: number) => number;
  private readonly clearTimerFn: (id: number) => void;
  private readonly fastReadDelayMs: number;
  private readonly retargetIntervalMs: number;
  private readonly settleMs: number;
  private readonly captureSettleMs: number;
  private readonly onYieldRequest?: (opts: { cooldownMs: number; reason: string }) => void;

  private readonly subscribers = new Set<(state: AiPilotState) => void>();
  private readonly activeOps = new Map<string, AiPilotActivityEvent>();

  private controlEpoch = 0;
  private paused = false;
  private beamBurstSeq = 0;
  private burstBeamFired = false;
  private lastEmitAt = 0;
  private lastTargetSig = '';
  private disposed = false;

  private fastReadTimer: number | null = null;
  private fastReadOpKey: string | null = null;
  private retargetTimer: number | null = null;
  private pendingEvent: AiPilotActivityEvent | null = null;
  private settleTimer: number | null = null;

  private state: AiPilotState;

  constructor(opts: AgentActivityControllerOptions = {}) {
    this.nowFn = opts.now ?? (() => Date.now());
    this.setTimerFn = opts.setTimer ?? ((fn, ms) => globalThis.setTimeout(fn, ms) as unknown as number);
    this.clearTimerFn = opts.clearTimer ?? ((id) => globalThis.clearTimeout(id as unknown as ReturnType<typeof setTimeout>));
    this.fastReadDelayMs = Math.max(0, opts.fastReadDelayMs ?? 60);
    this.retargetIntervalMs = Math.max(0, opts.retargetIntervalMs ?? 250);
    this.settleMs = Math.max(0, opts.settleMs ?? 180);
    this.captureSettleMs = Math.max(0, opts.captureSettleMs ?? 420);
    this.onYieldRequest = opts.onYieldRequest;
    this.state = makeIdleState(0, false, 0, this.nowFn());
  }

  public getState(): AiPilotState {
    return this.state;
  }

  public subscribe(fn: (state: AiPilotState) => void): () => void {
    this.subscribers.add(fn);
    return () => {
      this.subscribers.delete(fn);
    };
  }

  public onActivity(ev: AiPilotActivityEvent): void {
    if (this.disposed || !ev || ev.silent === true) return;

    if (typeof ev.controlEpoch === 'number' && Number.isFinite(ev.controlEpoch)) {
      if (ev.controlEpoch < this.controlEpoch) return;
      if (ev.controlEpoch > this.controlEpoch) this.controlEpoch = ev.controlEpoch;
    }

    if (ev.stage === 'cancelled' || ev.timedOut === true) {
      this.clearImmediate();
      return;
    }

    if (ev.stage === 'paused') {
      this.paused = true;
      this.clearImmediate();
      return;
    }

    if (ev.stage === 'resumed') {
      this.paused = false;
      this.publish(makeIdleState(this.controlEpoch, false, this.beamBurstSeq, this.nowFn()), true);
      return;
    }

    const opKey = ev.operationId || ev.reqId || `op:${ev.tool || 'mcp'}`;

    if (ev.stage === 'start' || ev.stage === 'progress') {
      this.cancelSettleTimer();
      this.trackActiveOp(opKey, ev);

      const fastRead = ev.stage === 'start' && !ev.pdf && FAST_READ_TOOLS.has(ev.tool || '');
      if (!this.state.active && fastRead && this.fastReadDelayMs > 0) {
        if (this.fastReadTimer === null) {
          this.fastReadOpKey = opKey;
          this.fastReadTimer = this.setTimerFn(() => {
            this.fastReadTimer = null;
            const key = this.fastReadOpKey;
            this.fastReadOpKey = null;
            if (!key) return;
            const latest = this.activeOps.get(key);
            if (latest) this.applyVisualEvent(latest, false);
          }, this.fastReadDelayMs);
        }
        return;
      }

      if (this.fastReadTimer !== null) {
        this.clearTimerFn(this.fastReadTimer);
        this.fastReadTimer = null;
        this.fastReadOpKey = null;
      }

      this.applyVisualEvent(ev, false);
      return;
    }

    if (ev.stage === 'end' || ev.stage === 'error') {
      const prior = this.activeOps.get(opKey);
      this.activeOps.delete(opKey);

      if (this.fastReadOpKey === opKey && this.fastReadTimer !== null) {
        this.clearTimerFn(this.fastReadTimer);
        this.fastReadTimer = null;
        this.fastReadOpKey = null;
        if (!this.state.active && this.activeOps.size === 0) return;
      }

      if (this.pendingEvent) {
        const pendingKey = this.pendingEvent.operationId || this.pendingEvent.reqId || `op:${this.pendingEvent.tool || 'mcp'}`;
        if (pendingKey === opKey) {
          this.pendingEvent = null;
          this.cancelRetargetTimer();
        }
      }

      const mergedEnd: AiPilotActivityEvent = prior
        ? {
            ...prior,
            ...ev,
            client: ev.client ?? prior.client,
            file: ev.file ?? prior.file,
            line: ev.line ?? prior.line,
            endLine: ev.endLine ?? prior.endLine,
            summary: ev.summary ?? prior.summary,
          }
        : ev;

      const hasTerminalPdfSignal =
        ev.stage === 'end' &&
        Boolean(mergedEnd.pdf) &&
        (mergedEnd.pdf!.action === 'capture' || mergedEnd.pdf!.action === 'answer');

      if (hasTerminalPdfSignal) {
        this.applyVisualEvent(mergedEnd, true);
        if (this.activeOps.size === 0) {
          this.scheduleSettle(this.captureSettleMs);
        }
        return;
      }

      if (this.activeOps.size > 0) {
        const remaining = Array.from(this.activeOps.values());
        this.applyVisualEvent(remaining[remaining.length - 1], true);
        return;
      }

      if (!this.state.active) return;

      if (ev.stage === 'error' || ev.pdf?.action === 'clear' || this.settleMs === 0) {
        this.resetToIdle();
      } else {
        this.scheduleSettle(this.settleMs);
      }
    }
  }

  public yieldNow(opts: { cooldownMs?: number; reason?: string } = {}): void {
    const cooldownMs = typeof opts.cooldownMs === 'number' && Number.isFinite(opts.cooldownMs)
      ? Math.max(0, Math.round(opts.cooldownMs))
      : 5000;
    const reason = opts.reason || 'user-yield';
    this.controlEpoch += 1;
    this.clearImmediate();
    this.onYieldRequest?.({ cooldownMs, reason });
  }

  public clearImmediate(): void {
    this.cancelAllTimers();
    this.activeOps.clear();
    this.pendingEvent = null;
    this.burstBeamFired = false;
    this.lastTargetSig = '';
    const next = makeIdleState(this.controlEpoch, this.paused, this.beamBurstSeq, this.nowFn());
    if (this.state.active || this.state.paused !== next.paused || this.state.phase !== 'idle') {
      this.publish(next, true);
    } else {
      this.state = next;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelAllTimers();
    this.activeOps.clear();
    this.pendingEvent = null;
    this.subscribers.clear();
  }

  private trackActiveOp(opKey: string, ev: AiPilotActivityEvent): void {
    const prev = this.activeOps.get(opKey);
    const merged: AiPilotActivityEvent = prev
      ? {
          ...prev,
          ...ev,
          client: ev.client ?? prev.client,
          file: ev.file ?? prev.file,
          line: ev.line ?? prev.line,
          endLine: ev.endLine ?? prev.endLine,
          summary: ev.summary ?? prev.summary,
          pdf: ev.pdf ?? prev.pdf,
        }
      : ev;
    this.activeOps.delete(opKey);
    this.activeOps.set(opKey, merged);
    while (this.activeOps.size > MAX_ACTIVE_OPS) {
      const oldest = this.activeOps.keys().next().value;
      if (oldest === undefined) break;
      this.activeOps.delete(oldest);
    }
  }

  private applyVisualEvent(ev: AiPilotActivityEvent, immediate: boolean): void {
    const now = this.nowFn();
    const urgent =
      immediate ||
      ev.pdf?.action === 'answer' ||
      ev.pdf?.action === 'capture' ||
      !this.state.active;

    const candidate = this.buildStateFromEvent(ev, now, false);
    const sig = makeTargetSignature(candidate);

    if (this.state.active && sig === this.lastTargetSig && ev.pdf?.action !== 'answer' && ev.pdf?.action !== 'capture') {
      return;
    }

    if (!urgent && this.retargetIntervalMs > 0) {
      const elapsed = now - this.lastEmitAt;
      if (elapsed < this.retargetIntervalMs) {
        this.pendingEvent = ev;
        if (this.retargetTimer === null) {
          this.retargetTimer = this.setTimerFn(() => {
            this.retargetTimer = null;
            const nextEv = this.pendingEvent;
            this.pendingEvent = null;
            if (nextEv && !this.disposed) {
              this.applyVisualEvent(nextEv, true);
            }
          }, Math.max(1, this.retargetIntervalMs - elapsed));
        }
        return;
      }
    }

    this.cancelRetargetTimer();
    this.pendingEvent = null;
    const finalState = this.buildStateFromEvent(ev, now, true);
    this.lastEmitAt = now;
    this.lastTargetSig = makeTargetSignature(finalState);
    this.publish(finalState, false);
  }

  private buildStateFromEvent(ev: AiPilotActivityEvent, now: number, commitBeam: boolean): AiPilotState {
    const phase = inferPhaseFromTool(ev.tool, ev.phase);
    const wantsBeam =
      phase === 'navigating' ||
      ev.pdf?.action === 'aim' ||
      ev.pdf?.action === 'answer';

    let nextBeamSeq = this.beamBurstSeq;
    if (commitBeam && wantsBeam) {
      if (!this.burstBeamFired || ev.pdf?.action === 'answer') {
        nextBeamSeq = this.beamBurstSeq + 1;
        this.beamBurstSeq = nextBeamSeq;
        this.burstBeamFired = true;
      }
    }

    return {
      active: true,
      paused: this.paused,
      phase,
      controlEpoch: this.controlEpoch,
      reqId: ev.reqId || '',
      operationId: ev.operationId || ev.reqId || '',
      tool: ev.tool || '',
      clientName: sanitizeClientDisplayName(ev.client?.name || this.state.clientName),
      file: ev.file || '',
      line: typeof ev.line === 'number' && Number.isFinite(ev.line) ? ev.line : undefined,
      endLine: typeof ev.endLine === 'number' && Number.isFinite(ev.endLine) ? ev.endLine : undefined,
      summary: (ev.summary || '').slice(0, 120),
      hunkCount: typeof ev.hunkCount === 'number' ? ev.hunkCount : undefined,
      mode: ev.mode,
      pdf: ev.pdf ? { ...ev.pdf } : undefined,
      beamBurstSeq: nextBeamSeq,
      updatedAt: now,
    };
  }

  private scheduleSettle(delayMs: number): void {
    this.cancelSettleTimer();
    if (delayMs <= 0) {
      this.resetToIdle();
      return;
    }
    this.settleTimer = this.setTimerFn(() => {
      this.settleTimer = null;
      if (this.activeOps.size === 0 && !this.disposed) {
        this.resetToIdle();
      }
    }, delayMs);
  }

  private resetToIdle(): void {
    this.cancelAllTimers();
    this.pendingEvent = null;
    this.burstBeamFired = false;
    this.lastTargetSig = '';
    this.publish(makeIdleState(this.controlEpoch, this.paused, this.beamBurstSeq, this.nowFn()), true);
  }

  private publish(next: AiPilotState, force: boolean): void {
    if (!force && this.state === next) return;
    this.state = next;
    for (const fn of this.subscribers) {
      try {
        fn(next);
      } catch {
        // Isolate subscriber errors so telemetry cleanup never breaks.
      }
    }
  }

  private cancelRetargetTimer(): void {
    if (this.retargetTimer !== null) {
      this.clearTimerFn(this.retargetTimer);
      this.retargetTimer = null;
    }
  }

  private cancelSettleTimer(): void {
    if (this.settleTimer !== null) {
      this.clearTimerFn(this.settleTimer);
      this.settleTimer = null;
    }
  }

  private cancelAllTimers(): void {
    if (this.fastReadTimer !== null) {
      this.clearTimerFn(this.fastReadTimer);
      this.fastReadTimer = null;
      this.fastReadOpKey = null;
    }
    this.cancelRetargetTimer();
    this.cancelSettleTimer();
  }
}
