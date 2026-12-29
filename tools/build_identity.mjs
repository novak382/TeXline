// Only build inputs. No Git path, user name, dates or manuscript content in the app.
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export function sourceIdentity(root){
  const files=[];
  function collect(name){
    const abs=path.join(root,name);
    const st=fs.lstatSync(abs);
    if(st.isSymbolicLink())throw Error('Redirected build input '+name);
    if(st.isDirectory()){
      for(const child of fs.readdirSync(abs))collect(name+'/'+child);
    }else if(st.isFile()){
      if(!/\.(?:ts|css|html|json|mjs|py|inc|h|cpp|manifest|rc|ico|dll|svg|woff2|ttf|pfb|bcmap|txt)$|\/LICENSE(?:_FOXIT|_LIBERATION)?$/i.test(name))
        throw Error('Unexpected build input '+name);
      files.push(name);
    }else throw Error('Not a regular file '+name);
  }
  for(const key of ['package.json','package-lock.json','tsconfig.json','vite.config.ts','index.html','reader.html',
     'src','public','native','tools/build_identity.mjs','tools/sync_version.py','tools/sync_themes.py','build_native.py'])collect(key);
  const sha=createHash('sha256');
  for(const key of files.sort()){
    const digest=createHash('sha256').update(fs.readFileSync(path.join(root,key))).digest('hex');
    sha.update(key+'\0'+digest+'\n');
  }
  return {sha256:sha.digest('hex'),files};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  console.log(JSON.stringify(sourceIdentity(path.resolve(path.dirname(process.argv[1]),'..'))));
}
