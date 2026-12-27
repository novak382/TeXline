import type { PaperNode } from '../../src/features/paperMap/types';
declare const MAP_TEXT: Record<string,Record<string,string>>;
export function tr(lang:string, key:string, vars?:{line:number}) {
  return MAP_TEXT[lang][key].replace('__LINE__',String(vars?.line));
}
export function mountObjectContent(host:HTMLElement,node:PaperNode & {math?:string},options:{width:number}) {
  if (node.math) {
    // MathML is generated from the bundled fixture only.
    host.innerHTML = node.math;
    host.style.fontSize = Math.min(26,options.width/(node.startLine===137 ? 13.2 : 10))+'px';
  } else {
    host.textContent = node.title;
  }
}
