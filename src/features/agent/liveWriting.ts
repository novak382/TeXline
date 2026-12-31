import {safeDirectEdit} from './writingFidelity';
import {Annotation,EditorSelection,StateEffect,StateField,Transaction,type EditorState,type Text} from '@codemirror/state';
import {isolateHistory} from '@codemirror/commands';
import {Decoration,EditorView,WidgetType,type DecorationSet} from '@codemirror/view';
import {bridge} from '../../bridge/nativeBridge';
import {tr,type Lang,type MessageKey} from '../../ui/i18n';
import {latexStreamLanguage,highlightVisibleTex} from '../../editor/latexLanguage';
import {computeLineDiffHunks,buildMergedFromHunks,type HunkChoice} from '../collaboration/hunkDiff';
import {monoIcon,renderMonoSvg} from '../../ui/icons';
import './liveWriting.css';

export type WritingIntent={attach?:boolean; previous?:string;local?:boolean};
type Host=WritingIntent & {view:EditorView; lang:Lang; valid:()=>boolean; canCommit:()=>boolean; released:()=>void; notify:(s:string)=>void};
export type WritingSession=(()=>void)&{resume:()=>void;quiet:(enabled:boolean)=>void};
type Chat={id:string;cwd:string;title:string};
class Suggestion extends WidgetType {
  constructor(readonly node:HTMLElement,readonly invalidate:()=>void,readonly detach:()=>void){super();}
  toDOM(){return this.node;}
  ignoreEvent(){return true;}
}
// Temporary source projection. No transactions that change the document until commit.
class Ink extends WidgetType {
  readonly lineBreaksCount:number;
  constructor(readonly text:string,readonly writing:boolean){
    super();
    let lines=0;
    for(let i=0;i<text.length;i++)if(text.charCodeAt(i)===10)lines++;
    this.lineBreaksCount=lines;
  }
  get lineBreaks(){return this.lineBreaksCount;}
  toDOM(){
    const dom=document.createElement('span');
    this.updateDOM(dom);
    return dom;
  }
  updateDOM(dom:HTMLElement,_view?:EditorView,previous?:WidgetType){
    dom.className='lw-ink'+(this.writing?' lw-writing':'');
    if(this.writing&&previous instanceof Ink&&previous.writing&&previous.text.length>8192&&
       this.text.startsWith(previous.text)&&dom.firstChild?.nodeType===Node.TEXT_NODE){
      (dom.firstChild as CharacterData).appendData(this.text.slice(previous.text.length));
      return true;
    }
    // Keep the collaboration caret and unchanged glyph runs mounted between
    // deltas. Re-lex the bounded fragment, since a later token can change style.
    const last=dom.lastElementChild;
    const caret=last?.classList.contains('lw-caret')?last:null;
    let cursor:ChildNode|null=dom.firstChild;
    function run(value:string, style=''){
      if(!value)return;
      if(cursor && cursor!==caret && (style ? cursor instanceof HTMLElement && cursor.className===style
                                          : cursor.nodeType===Node.TEXT_NODE)){
        if(cursor.textContent!==value)cursor.textContent=value;
        cursor=cursor.nextSibling;
        return;
      }
      if(!style)dom.insertBefore(document.createTextNode(value),cursor);
      else{
        const span=document.createElement('span');
        span.className=style;span.textContent=value;
        dom.insertBefore(span,cursor);
      }
    }
    let offset=0;
    if(this.text.length<=8192){
      const tree=latexStreamLanguage.parser.parse(this.text);
      highlightVisibleTex(tree,0,this.text.length,(a,b,style)=>{
        if(a>offset)run(this.text.slice(offset,a));
        run(this.text.slice(a,b),style);offset=b;
      });
    }
    if(offset<this.text.length)run(this.text.slice(offset));
    while(cursor && cursor!==caret){
      const nextNode:ChildNode|null=cursor.nextSibling;
      cursor.remove();cursor=nextNode;
    }
    if(!this.writing)caret?.remove();
    else if(!caret){
      const next=document.createElement('span');
      next.className='lw-caret';next.setAttribute('aria-hidden','true');
      dom.append(next);
    }
    return true;
  }
}
type Target={from:number;to:number};
type Splice=Target & {insert:string};
type Usage={input:number;cached:number;output:number};
type Restore=Target & {before:Text;after:Text;block?:Target;request?:string;usage?:Usage};
const context=Annotation.define<{length:number;request:string;start:number;usage?:Usage}>();
const writingCommit=Annotation.define<boolean>();
// Track only the most recent accepted turn. Never retain a document snapshot.
// The receipt follows subsequent local changes, including edits in unchanged
// lines between two replacements. A conflicting transaction retires it entirely.
const receipt=StateField.define<readonly Restore[]>({
  create:()=>[],
  update(last,tx){
    if(!tx.docChanged)return last;
    if(tx.annotation(writingCommit)){
      const next:Restore[]=[];
      let budget=262144;
      tx.changes.iterChanges((a,b,c,d,value)=>{
        budget-=b-a+d-c;
        if(budget>=0&&next.length<=128)next.push({from:c,to:d,before:tx.startState.doc.slice(a,b),after:value});
      });
      const info=tx.annotation(context);
      if(info&&next.length&&info.length>0&&info.length<=24576){
        next[0].block={from:info.start,to:info.start+info.length};
        next[0].request=info.request;
        next[0].usage=info.usage;
      }
      return budget<0||next.length>128?[]:next;
    }
    if(!last.length)return last;
    const next:Restore[]=[];
    for(const entry of last){
      const mapped=mapTarget(entry,tx);
      if(!mapped)return [];
      // Edits between two hunks only retire whole-fragment follow-up.
      const block=entry.block ? mapTarget(entry.block,tx)??undefined : undefined;
      next.push({...entry,...mapped,block,request:block?entry.request:undefined});
    }
    return next;
  },
  provide:f=>EditorView.decorations.from(f,entries=>Decoration.set(entries.flatMap((e,i)=>
    e.from===e.to?[]:[Decoration.mark({class:'lw-edited',attributes:{'data-lw-part':String(i)}}).range(e.from,e.to)])))
});
export function writingPart(view:EditorView,index:number){
  return view.state.field(receipt,false)?.[index];
}
export function lastWriting(view:EditorView){
  return view.state.field(receipt,false)?.[0];
}
export function withdrawWriting(view:EditorView):boolean{
  const state=view.state, entries=state.field(receipt,false);
  if(!entries?.length||state.readOnly||view.compositionStarted||
     entries.some(e=>!state.doc.slice(e.from,e.to).eq(e.after)))return false;
  const changes=state.changes(entries.map(e=>({from:e.from,to:e.to,insert:e.before})));
  const tx=state.update({changes,annotations:[Transaction.userEvent.of('input.apply'),isolateHistory.of('full')]});
  if(!tx.docChanged||!tx.newDoc.eq(changes.apply(state.doc))||state!==view.state)return false;
  view.dispatch(tx);
  return view.state.doc===tx.newDoc;
}
// Strip matching edges at Unicode scalar boundaries. A whole-fragment fallback
// avoids quadratic diff work on unusually large selections.
function edits(before:string,after:string):Splice[]{
  const one=(a:string,b:string,start:number):Splice=>{
    let i=0,j=a.length,k=b.length;
    while(i<j&&i<k&&a[i]===b[i])i++;
    if(i&&/[\uD800-\uDBFF]/.test(a[i-1]))i--;
    while(j>i&&k>i&&a[j-1]===b[k-1]){j--;k--;}
    if(j<a.length&&/[\uDC00-\uDFFF]/.test(a[j])){j++;k++;}
    return {from:start+i,to:start+j,insert:b.slice(i,k)};
  };
  if(before===after)return [];
  if(!before||!after||before.length+after.length>131072||!before.includes('\n')||
     before.split('\n').length*after.split('\n').length>300000)return [one(before,after,0)];
  const summary=computeLineDiffHunks(before,after,0);
  const starts=(lines:string[])=>{
    const offsets=[0];
    for(const line of lines)offsets.push(offsets[offsets.length-1]+line.length+1);
    return offsets;
  };
  const a=starts(summary.baseLines),b=starts(summary.nextLines);
  const out:Splice[]=[];
  let check='',pos=0;
  for(const h of summary.hunks){
    const start=a[h.baseFromIdx];
    const p=one(before.slice(start,a[h.baseToIdx]),after.slice(b[h.nextFromIdx],b[h.nextToIdx]),start);
    if(p.from<pos||p.to>before.length||out.length>=128)return [one(before,after,0)];
    check+=before.slice(pos,p.from)+p.insert;
    pos=p.to;
    out.push(p);
  }
  return check+before.slice(pos)===after?out:[one(before,after,0)];
}
type Projection=Target & {widget:Suggestion;ink?:Ink;preserveSelection:boolean;hidden?:boolean};
type Layer={slot?:Projection;decorations:DecorationSet};
const place=StateEffect.define<Projection|null>();
const settled=StateEffect.define<{from:number;to:number}>();
const empty:Layer={decorations:Decoration.none};
function renderSlot(doc:Text,slot:Projection):Layer{
  if(slot.hidden)return {slot,decorations:Decoration.none};
  const {widget,ink,from,to}=slot;
  const list=[Decoration.widget({widget,side:1,block:true}).range(doc.lineAt(to).to)];
  if(ink)list.push(from===to?Decoration.widget({widget:ink,side:1}).range(from)
    :Decoration.replace({widget:ink}).range(from,to));
  return {slot,decorations:Decoration.set(list,true)};
}
// A nonempty range excludes insertions at either edge. A point has no
// unambiguous side when a second writer touches it, so relinquish it.
function mapTarget({from,to}:Target,tx:Transaction):Target|null{
  if(tx.isUserEvent('input.externalSync')||tx.annotation(Transaction.remote))return null;
  let conflict=false;
  tx.changes.iterChangedRanges((a,b)=>{
    if(from===to?a<=from&&b>=from:a<to&&b>from)conflict=true;
  },true);
  if(conflict)return null;
  return {from:tx.changes.mapPos(from,1),to:tx.changes.mapPos(to,-1)};
}
const layer=StateField.define<Layer>({
  create:()=>empty,
  update(current,tx){
    for(const effect of tx.effects)if(effect.is(place)){
      return effect.value?renderSlot(tx.newDoc,effect.value):empty;
    }else if(effect.is(settled)){
      const {from,to}=effect.value;
      return {decorations:Decoration.set([Decoration.mark({class:'lw-settled'}).range(from,to)])};
    }
    const {slot}=current;
    if(tx.docChanged){
      if(!slot)return empty;
      const mapped=mapTarget(slot,tx);
      return mapped?renderSlot(tx.newDoc,{...slot,...mapped,preserveSelection:true}):empty;
    }
    if(tx.selection&&slot&&!slot.preserveSelection)return {...current,slot:{...slot,preserveSelection:true}};
    return current;
  },
  provide:f=>[EditorView.decorations.from(f,s=>s.decorations),EditorView.updateListener.of(update=>{
    if(update.docChanged&&update.startState.field(receipt,false)?.length)
      update.view.dom.dispatchEvent(new Event('texline-revision-retired'));
    const previous=update.startState.field(f,false)?.slot;
    if(!previous)return;
    if(update.docChanged||update.selectionSet)previous.widget.detach();
    if(update.docChanged&&!update.state.field(f,false)?.slot)queueMicrotask(previous.widget.invalidate);
  })]
});
function commit(state:EditorState,{from,to,preserveSelection}:Projection,value:string,request="",usage?:Usage){
  const insert=state.toText(value);
  const source=state.doc.sliceString(from,to);
  const changes=state.changes(edits(source,insert.toString()).map(p=>({
    from:from+p.from,to:from+p.to,insert:state.toText(p.insert)
  })));
  const tx=state.update({
    changes,selection:preserveSelection?undefined:EditorSelection.cursor(from+insert.length),
    annotations:[Transaction.userEvent.of('input.apply'),isolateHistory.of('full'),writingCommit.of(true),
      context.of({usage,start:from,length:insert.length,request:request.length<=2048?request:''})]
  });
  return tx.changes===changes||tx.newDoc.eq(changes.apply(state.doc))?tx:null;
}
export function openWriting(host:Host):WritingSession{
  const {view,lang}=host,{from,to}=view.state.selection.main;
  const original=view.state.doc.slice(from,to);
  const t=(key:MessageKey)=>tr(lang,key);
  let session=crypto.randomUUID(),draft='',submitted='';
  let prepareTimer=0,preparing=false,prepared='';
  let waiting=false,canQueue=true,initialQuick=false;
  let usage:Usage|undefined;
  let disposed=false,connected=true,ready=false,pending=false,review=false,steering=false;
  let finalized=false,steerFailed=false;
  let following=true,composing=false,auto=false,returning=false,quietMode=false;
  const listeners=new AbortController();
  let threadId='',turnId='',item='',text='',queued='',cursor='',raf=0;
  let timer:number|undefined;
  const rows:Chat[]=[];
  const root=document.createElement('div');
  root.className='live-writing';root.contentEditable='false';
  root.innerHTML=`
    <textarea readonly class="lw-output" spellcheck="false" hidden></textarea>
    <div class="lw-compare" hidden>
      <div class="lw-change"><del></del><ins></ins></div>
    </div>
    <div class="lw-row">
      <div class="lw-step" hidden><button class="lw-prev">${monoIcon('back')}</button><span class="lw-count"></span>
        <button class="lw-next">${monoIcon('back')}</button><button class="lw-base"></button></div>
      <div class="lw-prompt">
        <textarea rows="1" spellcheck="false"></textarea>
        <button class="lw-options" aria-expanded="false">${monoIcon('more')}</button>
        <button class="lw-send">${monoIcon('arrowUp')}</button>
      </div>
      <button class="lw-add">${monoIcon('plus')}</button>
      <button class="lw-stop">${renderMonoSvg('<rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor" stroke="none"/>')}</button>
      <span role="status"></span>
      <button class="lw-retry" hidden>${monoIcon('refresh')}</button>
      <button class="lw-diff"></button>
      <button class="lw-reject"></button><button class="lw-part"></button><button class="lw-keep"></button>
      <button class="lw-x">${monoIcon('close')}</button>
    </div>
    <div class="lw-top" hidden>
      <select class="lw-project"></select><select class="lw-chat"></select><button class="lw-more">…</button>
      <label><input type="checkbox"></label>
    </div>`;
  const get=<T extends HTMLElement>(q:string)=>root.querySelector(q) as T;
  const prompt=get<HTMLTextAreaElement>('.lw-prompt textarea'),output=get<HTMLTextAreaElement>('.lw-output');
  const chats=get<HTMLSelectElement>('.lw-chat'),projects=get<HTMLSelectElement>('.lw-project');
  const status=get('[role=status]'),include=get<HTMLInputElement>('input'),more=get<HTMLButtonElement>('.lw-more');
  const send=get<HTMLButtonElement>('.lw-send'),keep=get<HTMLButtonElement>('.lw-keep'),part=get<HTMLButtonElement>('.lw-part');
  const stop=get<HTMLButtonElement>('.lw-stop'),reject=get<HTMLButtonElement>('.lw-reject');
  const compare=get('.lw-compare'),diff=get<HTMLButtonElement>('.lw-diff'),choose=get<HTMLButtonElement>('.lw-base');
  let summary:ReturnType<typeof computeLineDiffHunks>|undefined,index=0;
  const choices=new Map<number,HunkChoice>();
  function compareAt(i:number){
    if(!summary)return;
    const n=summary.hunks.length;
    index=(i+n)%n;
    const h=summary.hunks[index];
    const base=choices.get(h.id)==='base';
    get('del').textContent=h.removed.join('\n')||(h.removed.length?'↵':'');
    get('ins').textContent=h.added.join('\n')||(h.added.length?'↵':'');
    get('.lw-count').textContent=(index+1)+' / '+n;
    get('.lw-change').scrollTop=0;
    get('.lw-prev').hidden=get('.lw-next').hidden=n===1;
    compare.classList.toggle('lw-original',base);
    choose.textContent=t(base?'live.useNew':'live.useOld');
  }
  get('.lw-prev').onclick=()=>compareAt(index-1);
  get('.lw-next').onclick=()=>compareAt(index+1);
  choose.onclick=()=>{
    if(!summary)return;
    const id=summary.hunks[index].id;
    if(choices.has(id))choices.delete(id);else choices.set(id,'base');
    text=output.value=buildMergedFromHunks(summary,choices);
    compareAt(index);controls();project();
  };
  diff.onclick=()=>{
    if(!summary){
      const base=original.toString();
      if(base.split('\n').length*text.split('\n').length>300000){
        host.notify(t('live.large'));return;
      }
      const candidate=computeLineDiffHunks(base,text,0);
      if(!candidate.hunks.length)return;
      summary=candidate;
      choices.clear();compareAt(0);
    }else summary=undefined;
    controls();view.requestMeasure();
  };
  include.checked=from!==to&&!!host.attach;
  const attachedLabel=t('live.selection');
  const prior=document.createElement('input');
  prior.type='checkbox';prior.className='lw-prior';
  const priorLabel=document.createElement('label');
  priorLabel.append(prior,t('live.context'));
  if(host.previous){
    priorLabel.title=host.previous;
    get('.lw-top').append(priorLabel);
  }
  get('label').append(attachedLabel);
  const attachment=document.createElement('button');
  attachment.type='button';attachment.className='lw-attachment';
  attachment.textContent=attachedLabel;
  attachment.title=t('live.promptOnly');attachment.setAttribute('aria-label',attachment.title);
  attachment.onclick=()=>{include.checked=false;controls();prompt.focus();};
  include.onchange=()=>controls();
  prompt.before(attachment);
  const reviewLabel=document.createElement('label'),manual=document.createElement('input');
  manual.type='checkbox';manual.className='lw-manual';
  const reviewKey='texline.live.reviewFirst';
  try{manual.checked=localStorage.getItem(reviewKey)==='1';}catch{}
  manual.onchange=()=>{try{localStorage.setItem(reviewKey,manual.checked?'1':'0');}catch{}};
  reviewLabel.append(manual,t('live.reviewFirst'));get('.lw-top').append(reviewLabel);
  const edit=document.createElement('button');
  edit.textContent=t('live.edit');edit.className='lw-edit';reject.before(edit);
  const quickLabel=document.createElement('label'),quick=document.createElement('input');
  quick.type='checkbox';quick.className='lw-quick';
  quickLabel.append(quick,t('live.quick'));quickLabel.title=t('live.quickHint');
  const quickKey='texline.live.quick';
  try{quick.checked=localStorage.getItem(quickKey)==='1';}catch{}
  quick.onchange=()=>{try{localStorage.setItem(quickKey,quick.checked?'1':'0');}catch{}};
  get('.lw-top').append(quickLabel);
  let editing=false,expanded=false,adding=false,listRequested=false;
  function loadHistory(){
    if(!connected||!ready||pending||!expanded||listRequested)return;
    listRequested=true;
    command('list');
  }
  const options=get('button.lw-options'),add=get('button.lw-add');
  const retry=get<HTMLButtonElement>('.lw-retry');
  retry.title=t('live.reconnect');retry.setAttribute('aria-label',retry.title);
  options.title=t('live.options');add.title=t('live.steer');stop.title=t('live.stop');
  for(const button of [options,add,stop])button.setAttribute('aria-label',button.title);
  for(const [key,id] of [['.lw-prev','live.prev'],['.lw-next','live.next'],['.lw-x','live.close'],['.lw-output','live.edit']] as const){
    const el=get(key);el.title=t(id);el.setAttribute('aria-label',el.title);
  }
  options.onclick=()=>{
    expanded=!expanded;controls();loadHistory();
    if(expanded)projects.focus();else prompt.focus();
  };
  add.onclick=()=>{adding=true;controls();prompt.focus();};
  edit.onclick=()=>{editing=!editing;controls();project();if(editing)output.focus();};
  get('.lw-x').title=t('live.close');reject.textContent=t('live.reject');
  keep.textContent=t('live.keep');part.textContent=t('live.part');more.title=t('live.more');
  projects.title=t('live.project');chats.title=t('live.fork');
  for(const control of [projects,chats,more])control.setAttribute('aria-label',control.title);
  function controls(){
    const compose=!review&&(!pending||adding);
    retry.hidden=connected||review;
    options.hidden=review||pending;
    options.setAttribute('aria-expanded',String(expanded&&!options.hidden));
    add.hidden=!pending||!turnId||adding||stop.disabled;
    get('.lw-x').hidden=pending||review;
    const oldStatusHidden=status.hidden;
    status.hidden=review||pending&&!steerFailed||ready&&!pending&&!expanded&&!chats.value&&status.textContent===t('live.local');
    edit.hidden=!review||!!summary||editing&&!output.value;
    diff.hidden=!review||editing||from===to||original.length>131072||text.length>131072||!summary&&text===original.toString();
    diff.textContent=t(summary?'live.inline':'live.compare');
    compare.hidden=!review||!summary;
    get('.lw-step').hidden=compare.hidden;
    root.classList.toggle('lw-comparing',!compare.hidden);
    edit.textContent=t(editing?'live.inline':'live.edit');
    output.hidden=!review||!editing;
    get('.lw-top').hidden=pending||review||!expanded;
    reviewLabel.hidden=review;
    stop.hidden=!pending;reject.hidden=keep.hidden=!review;
    part.hidden=!editing||!review||from!==to||output.selectionStart===output.selectionEnd;
    get('.lw-prompt').hidden=!compose;
    chats.disabled=projects.disabled=pending||review;
    more.hidden=!cursor||pending||review;
    get('label').hidden=from===to||pending||review;
    priorLabel.hidden=!include.checked||!!chats.value;
    if(priorLabel.hidden)prior.checked=false;
    const attachedText=prior.checked?t('live.combined'):attachedLabel;
    if(attachment.textContent!==attachedText)attachment.textContent=attachedText;
    attachment.hidden=!include.checked||from===to||pending||expanded||review;
    prompt.placeholder=t(pending?'live.steer':include.checked&&from!==to?'live.instruction':'live.prompt');
    prompt.readOnly=steering&&pending;
    keep.setAttribute('aria-keyshortcuts','Control+Enter');
    send.title=t(pending?'live.steer':!ready?'live.waiting':include.checked?'live.included':'live.send');
    prompt.setAttribute('aria-label',prompt.placeholder);
    send.setAttribute('aria-label',send.title);
    root.classList.toggle('lw-waiting',pending&&!text&&!stop.disabled);
    send.disabled=!connected||!ready&&(!canQueue||expanded||pending)||steering||pending&&(!turnId||stop.disabled)||!prompt.value.trim();
    keep.disabled=!host.valid()||!output.value||output.value.length>131072||!!summary&&choices.size===summary.hunks.length;
    root.classList.toggle('lw-stream',pending);
    if(compose && oldStatusHidden!==status.hidden && prompt.value && root.isConnected) fitPrompt();
  }
  function current(){
    const slot=view.state.field(layer,false)?.slot;
    return slot?.widget===widget?slot:undefined;
  }
  function stale(){
    if(!disposed){close();host.notify(t('live.stale'));}
  }
  function detach(){following=false;returning=false;}
  function follow(){
    if(quietMode||!following||adding||!pending&&!returning)return;
    view.requestMeasure({
      key:widget,
      read(){
        const caret=view.contentDOM.querySelector('.lw-caret')||root;
        if(!caret||disposed||!following)return 0;
        const viewport=view.scrollDOM.getBoundingClientRect();
        const rect=caret.getBoundingClientRect(),edge=rect.bottom;
        if(returning&&rect.top<viewport.top)return rect.top-viewport.top-40;
        return Math.max(0,edge-viewport.bottom+Math.min(60,viewport.height/4));
      },
      write(dy){
        if(Math.abs(dy)>1&&!disposed&&following&&!adding)view.scrollDOM.scrollTop+=dy;
        returning=false;
      }
    });
  }
  function quiet(enabled:boolean){
    if(disposed||quietMode===enabled)return;
    const slot=current();
    if(!slot)return;
    quietMode=enabled;
    if(enabled){
      detach();auto=false;
      if(root.contains(document.activeElement))view.focus();
    }
    view.dispatch({effects:place.of({...slot,hidden:enabled,ink:undefined})});
    if(!enabled){project();controls();}
  }
  function resume(){
    quiet(false);
    const slot=current();
    if(!slot||!host.valid()){stale();return;}
    if(composing||view.compositionStarted)return;
    following=true;returning=true;
    view.dispatch({effects:EditorView.scrollIntoView(slot.to,{y:'center'})});
    follow();
    requestAnimationFrame(()=>{
      if(disposed||!following)return;
      const control=review?(editing?output:keep):pending&&!adding?stop:prompt;
      control.focus({preventScroll:true});
    });
  }
  function project(){
    if(disposed||composing||quietMode||view.compositionStarted)return;
    const slot=current();
    if(!slot||!host.valid()){stale();return;}
    const ink=!editing&&text&&(pending||review)&&!stop.disabled?new Ink(text,pending):undefined;
    view.dispatch({effects:place.of({...slot,ink})});
    follow();
  }
  function paint(){
    raf=0;if(disposed)return;
    if(composing||view.compositionStarted)return;
    if(auto){
      auto=false;
      if(!quietMode&&host.canCommit()){accept(false);if(disposed)return;}
    }
    project();
    controls();
  }
  function command(action:string,params:Record<string,string|boolean>={}){
    if(!connected)return;
    const key=session;
    void bridge.invoke<boolean>('live.command',{session,action,...params}).then(ok=>{
      if(!ok&&connected&&session===key)fail('live.failed');
    }).catch(()=>{if(connected&&session===key)fail('live.failed');});
  }
  function release(){
    if(!connected)return;
    connected=false;clearTimeout(timer);clearTimeout(prepareTimer);preparing=false;prepared='';off();
    void bridge.invoke('live.command',{session,action:'close'}).catch(()=>{});
  }
  function close(){
    if(disposed)return;
    disposed=true;release();cancelAnimationFrame(raf);observer.disconnect();listeners.abort();host.released();
    if(current())view.dispatch({effects:place.of(null)});
  }
  function fail(msg:MessageKey){
    if(pending&&draft){
      prompt.value=draft+(adding&&prompt.value?'\n'+prompt.value:'');
      draft='';
    }
    usage=undefined;waiting=false;canQueue=false;release();pending=false;ready=false;auto=false;review=false;
    steering=adding=steerFailed=finalized=false;
    text=threadId=turnId=item=queued='';
    stop.disabled=false;
    cancelAnimationFrame(raf);raf=0;project();
    status.textContent=t(msg);controls();if(prompt.value)fitPrompt();
  }
  function arm(ms=90000){clearTimeout(timer);timer=window.setTimeout(()=>fail('live.failed'),ms);}
  // Only a non-empty draft in the new-chat composer can prepare a connection.
  // An ephemeral thread carries no selection, user prompt or turn. Keep the
  // conversation choice mutable until Send, including a late change to a fork.
  function prepareDraft(){
    if(prepareTimer||preparing||prepared||!connected||!ready||pending||review||
       expanded||chats.value||!prompt.value.trim())return;
    prepareTimer=window.setTimeout(()=>{
      prepareTimer=0;
      if(!connected||!ready||pending||review||disposed||expanded||chats.value||
         !prompt.value.trim()||!host.valid()||!current())return;
      preparing=true;command('start',{threadId:''});
    },140);
  }
  function sendQueued(id:string){
    if(!pending||!ready||waiting||!queued||threadId)return;
    if(!host.canCommit()||!host.valid()||!current()){fail('live.stale');return;}
    threadId=id;command('send',{threadId,text:queued,quick:initialQuick});queued='';
  }
  function openTurn(){
    if(preparing)return;
    if(prepared&&!chats.value)sendQueued(prepared);
    else command('start',{threadId:chats.value});
  }
  function filter(){
    chats.replaceChildren(new Option(t('live.new'),''));
    for(const row of rows)if(!projects.value||row.cwd===projects.value){
      const option=new Option(row.title||row.id.slice(0,8),row.id);
      option.title=row.cwd;chats.add(option);
    }
    status.textContent=ready?t('live.local'):t('live.wait');
  }
  const subscribe=()=>bridge.on('live.event',e=>{
    if(disposed||!connected||e.session!==session)return;
    if(!host.valid()||!current()){stale();return;}
    switch(e.kind){
      case 'ready':
        if(ready)return;
        ready=true;arm();
        if(waiting){
          waiting=false;
          if(!pending||!queued||!host.canCommit()){fail('live.stale');return;}
          openTurn();
        }else{status.textContent=t('live.local');loadHistory();prepareDraft();}
        break;
      case 'login':fail('live.login');return;
      case 'unavailable':fail('live.noCli');return;
      case 'list':{
        const old=projects.value,oldId=chats.value;
        for(const row of (e.rows||[]) as Chat[])if(!rows.some(x=>x.id===row.id))rows.push(row);
        cursor=rows.length<300?String(e.cursor||''):'';
        projects.replaceChildren(new Option(t('live.project'),''));
        for(const p of new Set(rows.map(r=>r.cwd).filter(Boolean)))projects.add(new Option(p.split(/[\\/]/).pop()||p,p));
        projects.value=old;filter();chats.value=oldId;
        if(!pending)arm(90000);else status.textContent=t('live.loading');
        break;
      }
      case 'thread':
        if(!ready||threadId||typeof e.threadId!=='string'||!e.threadId||e.threadId===prepared)return;
        if(preparing){
          prepared=e.threadId;preparing=false;
          if(pending)openTurn();
        }else sendQueued(e.threadId);
        break;
      case 'turn':
        if(!pending||!threadId||turnId||typeof e.turnId!=='string'||!e.turnId)return;
        turnId=e.turnId;break;
      case 'usage':
        if(pending&&turnId&&e.turnId===turnId&&e.threadId===threadId&&
           [e.inputTokens,e.cachedInputTokens,e.outputTokens].every(n=>Number.isSafeInteger(n)&&Number(n)>=0))
          usage={input:Number(e.inputTokens),cached:Number(e.cachedInputTokens),output:Number(e.outputTokens)};
        return;
      case 'steered':
        if(!steering)return;
        draft+='\n'+prompt.value;submitted=draft;steering=false;adding=false;prompt.value='';prompt.style.height='';break;
      case 'error':
        if(preparing&&e.request==='thread/start'){
          preparing=false;
          if(!pending)return;
          if(chats.value){openTurn();return;}
        }
        if(e.request==='thread/list'){cursor='';listRequested=false;if(!pending)status.textContent=t('live.unavailable');break;}
        if(e.request==='turn/steer'){steerFailed=true;steering=false;status.textContent=t('live.failed');break;}
        fail(e.request==='thread/fork'?'live.unavailable':e.request==='account/read'?'live.offline':'live.failed');return;
      case 'delta':case 'item':
        if(!pending||stop.disabled||!turnId||turnId!==e.turnId||threadId!==e.threadId)return;
        if(typeof e.item!=='string'||!e.item||typeof (e.kind==='delta'?e.delta:e.text)!=='string'){
          fail('live.failed');return;
        }
        finalized=e.kind==='item'&&(!e.phase||e.phase==='final_answer');
        if(item!==e.item){text='';item=e.item;}
        text=e.kind==='delta'?text+String(e.delta):String(e.text);
        if(text.length>131072){fail('live.failed');return;}
        arm();if(!raf)raf=requestAnimationFrame(paint);return;
      case 'complete':
        if(!pending||!turnId||turnId!==e.turnId||threadId!==e.threadId)return;
        if(e.status!=='completed'||!text||stop.disabled){fail(e.status==='interrupted'||stop.disabled?'live.stopped':e.status==='failed'?'live.failed':'live.empty');return;}
        release();pending=false;review=true;output.readOnly=false;draft='';
        output.value=text;status.textContent=t('live.review');
        auto=!quietMode&&!manual.checked&&finalized&&!steering&&!steerFailed&&!adding&&
           !prompt.value.trim()&&safeDirectEdit(original.toString(),text);
        if(!raf)raf=requestAnimationFrame(paint);
        return;
    }
    controls();
  });
  // Local review never opens an app-server session or reads the clipboard.
  let off:()=>void;
  if(host.local){
    connected=false;review=editing=true;off=()=>{};
    output.placeholder=t('live.pasteHint');
    output.setAttribute('aria-label',output.placeholder);
  }else off=subscribe();
  retry.onclick=()=>{
    if(connected||disposed||review)return;
    if(!current()||!host.valid()){stale();return;}
    session=crypto.randomUUID();connected=true;off=subscribe();
    listRequested=false;rows.length=0;cursor='';projects.replaceChildren(new Option(t('live.project'),''));
    filter();controls();
  if(!host.local){arm();command('connect');}prompt.focus({preventScroll:true});
  };
  function submit(){
    if(!host.valid()||!current()){stale();return;}
    if(send.disabled||!connected||review)return;
    if(pending){steering=true;steerFailed=false;command('steer',{threadId,turnId,text:prompt.value});}
    else{
      submitted=draft=queued=prompt.value;
      initialQuick=quick.checked;
      if(include.checked&&from!==to){
        if(prior.checked&&host.previous)queued+='\n\nPrior request for context only: '+JSON.stringify(host.previous);
        queued+='\n\n<excerpt>\n'+original.toString()+'\n</excerpt>';
      }
      if(new TextEncoder().encode(queued).length>131072){host.notify(t('live.large'));return;}
      pending=true;expanded=false;prompt.value='';prompt.style.height='';status.textContent=t('live.loading');
      waiting=!ready;
      if(!waiting)openTurn();
    }
    arm();controls();
    if(!adding)stop.focus({preventScroll:true});
  }
  function accept(partial:boolean){
    if(!review||disposed||view.compositionStarted||composing||summary&&choices.size===summary.hunks.length)return;
    const slot=current();
    if(!slot||!host.valid()||!original.eq(view.state.doc.slice(slot.from,slot.to))){stale();return;}
    if(!host.canCommit()){host.notify(t('live.stale'));return;}
    const {from,to}=slot;
    const value=partial?output.value.slice(output.selectionStart,output.selectionEnd):output.value;
    if(!value||partial&&from!==to)return;
    if(/[\0\uD800-\uDFFF]/u.test(value)){host.notify(t('live.failed'));return;}
    if(value.length>131072){host.notify(t('live.large'));return;}
    const restoreFocus=root.contains(document.activeElement);
    close();
    if(value!==original.toString()){
      const tx=commit(view.state,following?slot:{...slot,preserveSelection:true},value,submitted,usage);
      if(!tx||!host.valid()||!host.canCommit()){host.notify(t('live.stale'));return;}
      view.dispatch(tx);
      const end=from+view.state.toText(value).length;
      if(view.state.doc===tx.newDoc){
        view.dispatch({effects:settled.of({from,to:end})});
        const mark=view.state.field(layer);
        window.setTimeout(()=>{
          if(view.dom.isConnected&&view.state.field(layer,false)===mark)
            view.dispatch({effects:place.of(null)});
        },1050);
      }
    }
    if(restoreFocus&&document.activeElement===document.body)view.focus();
  }
  const observer=new ResizeObserver(()=>view.requestMeasure());
  projects.onchange=()=>{filter();controls();};chats.onchange=()=>{status.textContent=t(chats.value?'live.fork':'live.local');controls();};
  more.onclick=()=>{command('list',{cursor});more.hidden=true;};
  get('.lw-x').onclick=reject.onclick=()=>{close();view.focus();};
  stop.onclick=()=>{
    if(!pending||!turnId){fail('live.stopped');return;}
    command('stop',{threadId,turnId});stop.disabled=true;arm(6000);controls();project();
  };
  send.onclick=submit;
  function fitPrompt(){
    prompt.style.height='auto';
    prompt.style.height=Math.min(76,prompt.scrollHeight)+'px';
  }
  prompt.oninput=()=>{if(connected&&ready&&!pending){arm();prepareDraft();}fitPrompt();controls();};
  output.oninput=()=>{
    text=output.value;
    if(text.length>131072){output.setCustomValidity(t('live.large'));keep.disabled=true;diff.hidden=true;part.hidden=true;edit.hidden=true;return;}
    output.setCustomValidity('');controls();
  };output.onselect=controls;
  output.onkeyup=controls;output.onmouseup=controls;
  keep.onclick=()=>accept(false);part.onmousedown=e=>e.preventDefault();part.onclick=()=>accept(true);
  root.addEventListener('keydown',ev=>{
    ev.stopPropagation();if(ev.isComposing||ev.keyCode===229)return;
    if(review&&(ev.ctrlKey||ev.metaKey)&&ev.key==='Enter'){
      ev.preventDefault();if(!keep.disabled)accept(false);return;
    }
    if(summary&&(ev.key==='ArrowLeft'||ev.key==='ArrowRight')){
      ev.preventDefault();compareAt(index+(ev.key==='ArrowLeft'?-1:1));return;
    }
    if(ev.key==='Escape'){
      ev.preventDefault();
      if(summary){summary=undefined;controls();diff.focus();}
      else if(editing){edit.click();edit.focus();}
      else if(expanded){expanded=false;controls();prompt.focus();}
      else if(adding&&!prompt.value){adding=false;controls();stop.focus();}
      else {close();view.focus();}
    }
    else if(ev.target===prompt&&ev.key==='Enter'&&!ev.shiftKey){ev.preventDefault();submit();}
  });
  const widget=new Suggestion(root,stale,detach);
  const signal=listeners.signal;
  for(const name of ['pointerdown','wheel','touchstart','keydown']){
    view.scrollDOM.addEventListener(name,e=>{
      if(!root.contains(e.target as Node)||name==='wheel')detach();
    },{signal,capture:true,passive:true});
  }
  view.dom.addEventListener('compositionstart',e=>{
    composing=true;
    if(!root.contains(e.target as Node))detach();
  },{signal,capture:true});
  view.dom.addEventListener('compositionend',()=>{
    composing=false;
    if(!raf)raf=requestAnimationFrame(paint);
  },{signal,capture:true});
  if(!view.state.field(layer,false))view.dispatch({effects:StateEffect.appendConfig.of([layer,receipt])});
  view.dispatch({effects:[place.of({widget,from,to,preserveSelection:view.state.selection.ranges.length>1}),EditorView.scrollIntoView(to,{y:'nearest'})]});
  observer.observe(root);
  projects.replaceChildren(new Option(t('live.project'),''));
  filter();controls();
  if(!host.local){arm();command('connect');}
  requestAnimationFrame(()=>{if(!disposed&&following&&!pending)(host.local?output:prompt).focus({preventScroll:true});});
  return Object.assign(close,{resume,quiet});
}
