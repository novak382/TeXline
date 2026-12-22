export type OpticalDiffKind = 'local' | 'reflow' | 'unchanged';

export type OpticalCoverage = 'none' | 'targeted' | 'extended' | 'complete';

export interface OpticalDiffBandLike {
  yFrac: number;
  hFrac: number;
  xFrac?: number;
  wFrac?: number;
}

export interface OpticalDiffClassifyOptions {
  hasChanges?: boolean;
  changedBands?: readonly OpticalDiffBandLike[];
  totalBandHeightFrac?: number;
  pageDelta?: number;
}

export interface OpticalPageDelta {
  page: number;
  kind: OpticalDiffKind;
  changedRatio: number;
  firstChangeYFrac?: number;
}

export interface OpticalImpactSummary {
  examinedPages: number[];
  coverage: OpticalCoverage;
  changedPages: OpticalPageDelta[];
}

export function classifyOpticalDiff(
  changedRatio: number,
  _firstChangeYFrac?: number,
  opts?: OpticalDiffClassifyOptions,
): OpticalDiffKind {
  const safeRatio = Number.isFinite(changedRatio) ? Math.max(0, changedRatio) : 0;
  const hasBands = Boolean(opts?.changedBands && opts.changedBands.length > 0);
  const hasChanges = opts?.hasChanges !== undefined
    ? opts.hasChanges
    : (safeRatio > 0 || hasBands);

  if (!hasChanges || (safeRatio <= 0 && !hasBands)) {
    return 'unchanged';
  }

  let totalH = 0;
  if (opts?.totalBandHeightFrac !== undefined && Number.isFinite(opts.totalBandHeightFrac)) {
    totalH = Math.max(0, opts.totalBandHeightFrac);
  } else if (opts?.changedBands) {
    for (const band of opts.changedBands) {
      if (Number.isFinite(band.hFrac) && band.hFrac > 0) {
        totalH += band.hFrac;
      }
    }
  }

  const pageDelta = opts?.pageDelta !== undefined && Number.isFinite(opts.pageDelta)
    ? opts.pageDelta
    : 0;

  const isReflow =
    totalH > 0.36 ||
    safeRatio > 0.35 ||
    (pageDelta !== 0 && (hasBands || opts?.totalBandHeightFrac !== undefined ? totalH > 0.30 : safeRatio > 0.25));

  return isReflow ? 'reflow' : 'local';
}

export function summarizeOpticalImpact(params: {
  hasPrevBuild: boolean;
  totalPages: number;
  pageDeltas: Iterable<OpticalPageDelta>;
  targetPages?: readonly number[];
}): OpticalImpactSummary {
  const totalPages = Number.isFinite(params.totalPages) ? Math.max(0, Math.trunc(params.totalPages)) : 0;
  if (!params.hasPrevBuild || totalPages <= 0) {
    return { examinedPages: [], coverage: 'none', changedPages: [] };
  }

  const byPage = new Map<number, OpticalPageDelta>();
  for (const item of params.pageDeltas) {
    if (!item || !Number.isFinite(item.page)) continue;
    const page = Math.trunc(item.page);
    if (page < 1 || page > totalPages) continue;
    const ratio = Number.isFinite(item.changedRatio) ? Math.max(0, Math.min(1, item.changedRatio)) : 0;
    const delta: OpticalPageDelta = {
      page,
      kind: item.kind,
      changedRatio: ratio,
    };
    if (item.firstChangeYFrac !== undefined && Number.isFinite(item.firstChangeYFrac)) {
      delta.firstChangeYFrac = Math.max(0, Math.min(1, item.firstChangeYFrac));
    }
    byPage.set(page, delta);
  }

  const examinedPages = [...byPage.keys()].sort((a, b) => a - b);
  if (examinedPages.length === 0) {
    return { examinedPages: [], coverage: 'none', changedPages: [] };
  }

  const changedPages: OpticalPageDelta[] = [];
  for (const page of examinedPages) {
    const entry = byPage.get(page)!;
    if (entry.kind !== 'unchanged') {
      changedPages.push(entry);
    }
  }

  let coverage: OpticalCoverage;
  if (examinedPages.length >= totalPages) {
    coverage = 'complete';
  } else {
    const validTargets = new Set<number>();
    if (params.targetPages) {
      for (const raw of params.targetPages) {
        if (!Number.isFinite(raw)) continue;
        const p = Math.trunc(raw);
        if (p >= 1 && p <= totalPages) validTargets.add(p);
      }
    }

    const hasRequestedTargets = Boolean(params.targetPages && params.targetPages.length > 0);
    if (hasRequestedTargets) {
      if (validTargets.size === 0) {
        coverage = 'none';
      } else {
        let coveredTargets = 0;
        for (const t of validTargets) {
          if (byPage.has(t)) coveredTargets++;
        }
        if (coveredTargets === 0) {
          coverage = 'none';
        } else if (coveredTargets === validTargets.size && examinedPages.length > validTargets.size) {
          coverage = 'extended';
        } else {
          coverage = 'targeted';
        }
      }
    } else {
      coverage = examinedPages.length > 1 ? 'extended' : 'targeted';
    }
  }

  return { examinedPages, coverage, changedPages };
}
