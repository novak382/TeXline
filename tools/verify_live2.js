// Injected only into the private verification entry. Exercise the real editor,
// intercepting exclusively the live RPC channel to force hard-to-time races.
const result={checks:[],transport:'replayed'},wait=ms=>new Promise(r=>setTimeout(r,ms));
const snap=async name=>{await wait(240);await api.invoke('debug.capturePng',{path:dir+'/'+name+'.png',target:'editor'});};
const check=(x,n)=>{if(!x)throw Error(n);result.checks.push(n)};
const q=s=>document.querySelector(s),view=app.editor.view,source=app.editor.getText();
const invoke=api.invoke.bind(api),on=api.on.bind(api);
let receiver,session,opens=0,closes=0;
const actions=[];
api.on=(name,fn)=>{
  if(name!=='live.event')return on(name,fn);
  receiver=fn;return ()=>receiver=undefined;
};
api.invoke=async(name,p)=>{
  if(name!=='live.command')return invoke(name,p);
  actions.push({...p});
  if(p.action==='connect'){session=p.session;opens++}
  if(p.action==='close')closes++;
  return true;
};
const fire=(kind,data={})=>receiver?.({session,kind,threadId:'paper',turnId:'turn',item:'a',...data});
const command=id=>app.getCommands().find(x=>x.id===id);
const from=source.indexOf('Consider'), to=source.indexOf('\n\n\\end{document}'), old=source.slice(from,to);
const after=old.replace('Consider','We study').replace('1-\\cos(2\\pi/n)','2\\sin^2(\\pi/n)').replace('quadratically','as $n^{-2}$');
async function start(manual){
  view.dispatch({selection:{anchor:from,head:to}});await app.startWriting();fire('ready');
  const input=q('.lw-prompt textarea');
  input.value='Rewrite the selected paragraph';input.dispatchEvent(new Event('input'));
  if(q('.lw-manual').checked!==manual){q('.lw-options').click();q('.lw-manual').click();}
  if(!opens||opens===1)await snap('prompt');
  q('.lw-send').click();fire('thread');fire('turn');
}
async function finish(text,phase='final_answer'){
  fire('item',{text,phase});fire('complete',{status:'completed'});await wait(180);
}
try{
  app.settings.autoCompileMode='manual';
  app.settings.preferredEngine='pdflatex';
  await start(false);
  check(!actions.some(a=>a.action==='list'),'no history read for new writing');
  check(!actions.find(a=>a.action==='send').quick,'inherit reasoning by default');
  fire('delta',{delta:'late',turnId:'wrong'});await wait(70);
  check(!q('.lw-ink'),'ignore stale delta');
  fire('delta',{delta:after.slice(0,after.indexOf('\\end'))});await snap('stream');
  check(q('.lw-caret')&&app.editor.getText()===source,'projection');
  const prefix='% local\n';
  view.dispatch({changes:{from:0,insert:prefix},selection:{anchor:2},userEvent:'input.type'});
  view.focus();await app.startWriting();await wait(100);
  check(opens===1&&!!q('.lw-caret'),'resume without restarting');
  await finish(after);
  check(app.editor.getText()===prefix+source.replace(old,after)&&view.state.selection.main.head===2,'auto apply and preserve caret');
  const pos=app.editor.getText().indexOf('label');
  view.dispatch({changes:{from:pos,insert:' '},userEvent:'input.type'});
  const keep=app.editor.getText();
  await command('live-withdraw').run();
  check(app.editor.getText()===keep.replace(after.replace('label',' label'),old.replace('label',' label')),'selective undo preserves later human edit');
  app.editor.undo();check(app.editor.getText()===keep,'undo withdraw');
  app.editor.undo();app.editor.undo();app.editor.undo();check(app.editor.getText()===source,'full undo');
  await start(true);await finish(after);
  q('.lw-diff').click();q('.lw-next').click();q('.lw-base').click();
  await snap('compare');
  check(q('.lw-count').textContent==='2 / 3'&&app.editor.getText()===source,'review 2 of 3');
  q('.lw-keep').click();
  check(app.editor.getText()===source.replace(old,after.replace('2\\sin^2(\\pi/n)','1-\\cos(2\\pi/n)')),'cherry pick');
  app.editor.undo();check(app.editor.getText()===source,'one transaction');
  await start(false);await finish(after,'commentary');
  check(app.editor.getText()===source&&!!q('.lw-keep'),'nonfinal review only');
  q('.lw-reject').click();
  await start(false);
  fire('delta',{delta:after.slice(0,12)});await wait(80);
  app.setFocusMode(true);await wait(180);
  check(!q('.live-writing')&&!q('.lw-ink'),'focus mode is quiet');
  await finish(after);
  check(app.editor.getText()===source,'no hidden acceptance');
  app.setFocusMode(false);await wait(180);
  check(!q('.lw-keep').hidden,'review restored');
  q('.lw-reject').click();
  await start(false);
  fire('delta',{delta:'a'.repeat(8300)});await wait(100);
  const node=q('.lw-ink')?.firstChild;
  fire('delta',{delta:' end'});await wait(100);
  check(node&&node===q('.lw-ink').firstChild&&node.data.endsWith(' end'),'large text appended');
  q('.lw-stop').click();fire('complete',{status:'interrupted'});q('.lw-x').click();
  await start(false);
  const prior=session;
  fire('error',{request:'turn/start'});
  check(q('.lw-prompt textarea').value==='Rewrite the selected paragraph'&&!q('.lw-retry').hidden,'restore draft after failure');
  q('.lw-retry').click();
  fire('ready',{session:prior});check(q('.lw-send').disabled,'ignore old connection');
  fire('ready');check(!q('.lw-send').disabled&&!q('.lw-x').hidden,'reconnect without resubmission');
  q('.lw-x').click();
  await start(false);
  const delayed=receiver;
  view.dispatch({changes:{from:from+1,insert:'我'},userEvent:'input.type.compose'});await wait(60);
  delayed({kind:'complete',session,status:'completed',threadId:'paper',turnId:'turn'});
  check(!app.writing&&app.editor.getText()===source.slice(0,from+1)+'我'+source.slice(from+1),'conflict cancels');
  app.editor.undo();check(opens===closes&&!receiver&&!q('.lw-ink')&&!q('.live-writing'),'session cleanup');
  await app.setWindowLayoutMode('single',false);
  await start(false);await finish(after);
  check(!!command('live-proof')&&!command('live-pdf'),'stale PDF requires compile');
  const proof=command('live-proof');
  let verified=false;
  const sync=app.triggerForwardSync.bind(app);
  app.triggerForwardSync=async opts=>{
    const ok=await sync(opts);
    verified=ok&&opts.line===6&&!!opts.stillCurrent?.();
    return ok;
  };
  proof.run();
  for(let i=0;i<400&&!verified;++i)await wait(60);
  check(verified&&!app.dirtySinceCompile&&!!command('live-pdf'),'pdfLaTeX and forward SyncTeX');
  await snap('proof');
  command('live-withdraw').run();
  check(app.editor.getText()===source,'restore after proof');
  const restored=await app.compileCurrentFile(false,'pdflatex');
  check(restored?.ok&&!app.editor.isDirty(),'recompile original');
  actions.length=0;
  await app.startWriting();q('.lw-options').click();
  check(!actions.find(a=>a.action==='list'),'wait for connection before history');
  fire('ready');
  fire('list',{rows:[{id:'x',cwd:'project',title:'Test'}]});
  q('.lw-options').click();q('.lw-options').click();
  check(actions.filter(a=>a.action==='list').length===1&&q('.lw-chat').options.length===2,'history on demand once');
  q('.lw-quick').click();
  const input=q('.lw-prompt textarea');
  input.value='Example';input.dispatchEvent(new Event('input'));q('.lw-send').click();fire('thread');
  check(actions.find(a=>a.action==='send').quick===true,'quick preference scoped to writing');
  fire('turn');q('.lw-stop').click();fire('complete',{status:'interrupted'});q('.lw-x').click();
  check(opens===closes&&!receiver,'quick cancel releases session');
  result.ok=true;
}catch(error){result.failure=String(error);await snap('failure')}
finally{
  await invoke('debug.writeText',{path:dir+'/result.json',text:JSON.stringify(result)});
  await invoke('window.close');
}
