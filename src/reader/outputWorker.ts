import { writeReaderPdf, detachReaderMarks } from './pdfWriter';
import { zipSync } from 'fflate';
import type { PagePlan, ReaderMark } from './readerTypes';

interface OutputJob {
  action: 'write' | 'detach';
  sources: Uint8Array[];
  plans: PagePlan[];
  split: boolean;
  marks: ReaderMark[];
  replace: boolean;
  prune: boolean;
}

self.onmessage = async ({data:job}:MessageEvent<OutputJob>) => {
  try {
    const { sources, plans, marks, replace, prune } = job;
    let result: {bytes:Uint8Array;marks?:ReaderMark[]};
    if (job.action === 'detach') {
      result = await detachReaderMarks(sources[0]);
    } else if (!job.split) {
      result = {bytes:await writeReaderPdf(sources, plans[0], marks, replace, prune)};
    } else {
      if (!plans.length || plans.length>50) throw Error('readerPro.tooLarge');
      const parts: Record<string,Uint8Array> = {};
      let total=0;
      for (let i=0;i<plans.length;i++) {
        const bytes = await writeReaderPdf(sources,plans[i],marks,replace,prune);
        total += bytes.length;
        if (total>128*1024*1024) throw Error('readerPro.tooLarge');
        parts['part-'+String(i+1).padStart(2,'0')+'.pdf'] = bytes;
      }
      result = { bytes:zipSync(parts,{level:0}) };
    }
    self.postMessage(result,{transfer:[result.bytes.buffer]});
  } catch (e) {
    self.postMessage({error:e instanceof Error ? e.message : 'readerPro.failed'});
  }
};
