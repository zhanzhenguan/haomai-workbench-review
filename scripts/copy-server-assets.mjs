import {cpSync,existsSync,mkdirSync,rmSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const source=resolve(root,'src','server','assets','hm-agent');
const target=resolve(root,'dist','server','assets','hm-agent');

if(!existsSync(source)){
  throw new Error(`缺少监工静态资产目录: ${source}`);
}

rmSync(target,{recursive:true,force:true});
mkdirSync(dirname(target),{recursive:true});
cpSync(source,target,{
  recursive:true,
  filter:(src)=>{
    const normalized=src.replaceAll('\\','/');
    if(normalized.includes('/__pycache__')||normalized.endsWith('.pyc')||normalized.endsWith('.pyo'))return false;
    if(normalized.endsWith('/install-config.json')||normalized.endsWith('/config.json')||normalized.endsWith('/.gitattributes'))return false;
    return true;
  },
});
console.log(`已复制剪辑监工静态资产至 ${target}`);
