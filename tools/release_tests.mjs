import {spawnSync} from 'node:child_process';
const suites=['locale_parity','save_comparison','live_writing','review_fidelity','table_fidelity','preview_fidelity',
  'reading_history','mcp_reliability','reader_layout','reader_region','reader_annotation_tools',
  'reader_writer','organize_reader','frontend_polish','pdf_loupe_budget','pdf_perf_v21'];
let failed=0;
for(const name of suites){
  console.log('Running',name);
  const run=spawnSync(process.execPath,['tools/test_'+name+'.mjs'],{stdio:'inherit'});
  if(run.status!==0){console.error('FAIL',name,run.error||run.status);failed++;}
}
console.log(suites.length-failed,'/',suites.length,'passed');
if(failed)process.exitCode=1;
