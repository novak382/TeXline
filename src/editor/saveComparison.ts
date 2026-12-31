import type {Text} from '@codemirror/state';

// For one uninterrupted chain of CM transactions, all changes lie between
// an unchanged prefix and suffix. Take the minimum at both ends so this
// remains true even across inserts, deletes, mapped ranges and undo.
export class SaveComparison {
  private doc?:WeakRef<Text>;
  private saved?:WeakRef<Text>;
  private prefix=0;
  private suffix=0;
  private result?:boolean;

  observe(before:Text, next:Text, saved:Text|null, first:number, end:number):void {
    if (!saved || typeof WeakRef !== 'function') return;
    const chain=this.saved?.deref()===saved && this.doc?.deref()===before;
    const clean=before===saved || (chain && this.result===false);
    const tail=next.length-end;
    this.prefix=clean ? first : chain ? Math.min(first,this.prefix) : 0;
    this.suffix=clean ? tail : chain ? Math.min(tail,this.suffix) : 0;
    this.result=undefined;
    this.doc=new WeakRef(next);
    if(!chain)this.saved=new WeakRef(saved);
  }

  dirty(doc:Text, saved:Text|null):boolean {
    if(!saved)return true;
    if(doc===saved)return false;
    if(doc.length!==saved.length||doc.lines!==saved.lines)return true;
    if(typeof WeakRef!=='function')return !doc.eq(saved);
    if(this.doc?.deref()!==doc||this.saved?.deref()!==saved){
      // Restored tab or asynchronous save of a different revision.
      this.doc=new WeakRef(doc);this.saved=new WeakRef(saved);
      this.prefix=this.suffix=0;
      this.result=undefined;
    }
    if(this.result!==undefined)return this.result;
    const end=doc.length-this.suffix;
    // Never compare a hash or sample, and never flatten a large document.
    this.result=end>=this.prefix && end-this.prefix<=4096
      ? doc.sliceString(this.prefix,end)!==saved.sliceString(this.prefix,end)
      : !doc.eq(saved);
    return this.result;
  }
}
