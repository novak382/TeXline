import type { PaperNode, ContentOptions } from '../../src/features/paperMap/types';
declare const MAP_TEXT: Record<string,Record<string,string>>;
export function tr(lang:string, key:string, vars?:{line:number}) {
  return MAP_TEXT[lang][key].replace('__LINE__',String(vars?.line));
}
export function mountObjectContent(host:HTMLElement,node:PaperNode & {math?:string},options:ContentOptions) {
  if (node.math) {
    // MathML is generated from the bundled fixture only.
    host.innerHTML = node.math;
    host.style.fontSize = Math.min(26,(options.width??200)/(node.startLine===137 ? 13.2 : 10))+'px';
  } else if(node.filePath!=='spectral.tex'){
    window.TeXlinePapers?.media(host,node,options);
  } else {
    host.textContent = node.title;
  }
}
