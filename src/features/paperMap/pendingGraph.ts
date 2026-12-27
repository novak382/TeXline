import type { PaperGraph } from './types';

type Flight = { promise: Promise<PaperGraph>; controller: AbortController; readers: number };
const cancelled = () => new DOMException('Document changed', 'AbortError');

// Share only concurrent reads, never completed graphs. File watchers cannot
// certify an entire directory snapshot, especially across MCP requests.
export class PendingGraphs {
  private flights = new Map<string, Flight>();

  async read(key: string, signal: AbortSignal | undefined,
             load: (signal: AbortSignal) => Promise<PaperGraph>): Promise<PaperGraph> {
    if (signal?.aborted) throw cancelled();
    let flight = this.flights.get(key);
    if (!flight) {
      const controller = new AbortController();
      flight = { readers: 0, controller, promise: load(controller.signal) };
      if (this.flights.size < 4) this.flights.set(key, flight);
    }
    flight.readers++;
    let stop: (() => void) | undefined;
    try {
      const result = signal ? await Promise.race([flight.promise, new Promise<never>((_, reject) => {
        stop = () => reject(cancelled());
        if (signal.aborted) stop();
        else signal.addEventListener('abort', stop, { once: true });
      })]) : await flight.promise;
      if (signal?.aborted || flight.controller.signal.aborted) throw cancelled();
      return result;
    } finally {
      if (stop) signal?.removeEventListener('abort', stop);
      if (--flight.readers === 0) {
        if (this.flights.get(key) === flight) this.flights.delete(key);
        flight.controller.abort();
      }
    }
  }

  clear() {
    for (const job of this.flights.values()) job.controller.abort();
    this.flights.clear();
  }
}
