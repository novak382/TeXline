import {spawnSync} from 'node:child_process';
const suites=['locale_parity','save_comparison','live_writing','review_fidelity','table_fidelity','preview_fidelity',
  'reading_history','mcp_reliability','reader_layout','reader_region','reader_annotation_tools',
  'reader_writer','organize_reader','frontend_polish','pdf_loupe_budget','pdf_perf_v21',
  'beamer_fidelity','bib_manager','bib_refactor_transaction','bib_refactor','bib_rename',
  'citation_reliability','citation_source','figure_source','find_scope','formula_source',
  'map_cursor','map_flow_layout','map_media','object_content','object_context',
  'object_sidebar','p0_regressions_v23','paper_domains','paper_flight','paper_graph',
  'paper_map_mcp','paper_scene','paper_timeline','project_structure','source_bytes',
  'timeline_reliability','timeline_store','visual_integrity'];
let failed=0;
for(const name of suites){
  console.log('Running',name);
  const run=spawnSync(process.execPath,['tools/test_'+name+'.mjs'],{stdio:'inherit'});
  if(run.status!==0){console.error('FAIL',name,run.error||run.status);failed++;}
}
console.log(suites.length-failed,'/',suites.length,'passed');
if(failed)process.exitCode=1;
