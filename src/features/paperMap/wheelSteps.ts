// Precision touchpads start with fractional pixels and finish with an
// inertial tail. Count intent rather than sampling only the first event.
export class WheelSteps {
  private last = -Infinity;
  private moved = 0;
  private fired = 0;
  private pinch = false;
  private detent = 0;
  private lastStep = -Infinity;

  feed(e: Pick<WheelEvent, 'deltaMode' | 'deltaX' | 'deltaY' | 'ctrlKey'>, now: number): number {
    const { deltaMode, deltaX, deltaY, ctrlKey } = e;
    if (!deltaY || (!ctrlKey && Math.abs(deltaX) > Math.abs(deltaY))) return 0;
    if (now - this.last > 225 || ctrlKey !== this.pinch) this.moved = this.fired = 0;
    // A precision gesture can emit a large peak followed by inertial deltas.
    // Only identical, separated whole notches can bypass the quiet interval.
    const tick = !ctrlKey && !deltaX && (deltaMode !== 0 ||
      (Number.isInteger(deltaY) && Math.abs(deltaY) >= 100)) ? deltaY : 0;
    if (tick && tick === this.detent && now - this.lastStep >= 48) this.fired = 0;
    this.detent = tick;
    this.last = now;
    this.pinch = ctrlKey;
    const amount = -deltaY * (deltaMode === 1 ? 16 : deltaMode === 2 ? 100 : 1);
    const direction = Math.sign(amount);
    if (direction === this.fired) { this.moved = 0; return 0; }
    if (direction !== Math.sign(this.moved)) this.moved = 0;
    this.moved += amount;
    const threshold = (ctrlKey ? 1.5 : 12) * (this.fired ? 1.5 : 1);
    if (Math.abs(this.moved) < threshold) return 0;
    this.moved = 0;
    this.lastStep = now;
    return this.fired = direction;
  }
}
