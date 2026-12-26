import {z} from 'zod';
import {checkLibraryRoot,LIBRARY_ROOT_MAX} from '../workspace/library-root.js';
import {privatePath} from './editing-dist-credentials.mjs';

// 12-01：剪辑页“本组设置”。组长只填素材在哪、开几个窗口，整份组配置由服务器按默认值拼出来。
export const SETUP_WINDOWS_MAX=8;
export const SETUP_WINDOWS_DEFAULT=4;

/** 去掉首尾空格和引号（资源管理器“复制文件地址”会带引号），斜杠统一成反斜杠。 */
export function cleanSetupPath(input:string){
  return input.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/gu,'').trim().replaceAll('/','\\');
}

/** 空串不算问题，要不要必填由调用方决定。 */
export function setupPathProblem(input:string){
  if(/[\r\n]/u.test(input))return '路径里不能有换行';
  if(/[\u0000-\u001f\u007f]/u.test(input))return '路径里有看不见的字符，重新复制一次';
  const value=cleanSetupPath(input);
  const {problem}=checkLibraryRoot(value);
  if(problem)return problem;
  const parts=value.split('\\');
  if(parts.some(part=>part.trimEnd()==='..'))return '路径里不能有“..”';
  const windowsPath=parts.map(part=>part.replace(/[ .]+$/u,'')).join('/');
  if(privatePath(windowsPath))return '这个路径像是放钥匙或密码的地方，换一个文件夹';
  return '';
}

const pathField=(label:string)=>z.string().max(LIBRARY_ROOT_MAX+20)
  .superRefine((value,ctx)=>{
    const problem=setupPathProblem(value);
    if(problem)ctx.addIssue({code:'custom',message:label+'：'+problem});
  }).transform(cleanSetupPath);

export const editingSetupInput=z.object({
  productLibrary:pathField('产品素材库').refine(value=>value.length>0,'产品素材库要填'),
  networkLibraries:z.array(pathField('网络素材库')).max(8).transform(list=>[...new Set(list.filter(Boolean))]),
  productDirMap:pathField('产品对照表').nullish().transform(value=>value||null),
  maxWindows:z.number().int().min(1).max(SETUP_WINDOWS_MAX),
}).strict();
export type EditingSetupInput=z.input<typeof editingSetupInput>;

export type EditingSetup={
  /** 本组共享盘（管理页“各组共享盘”填的），好麦交剪辑放在它下面的“剪辑协作”。 */
  libraryRoot:string;
  configured:boolean;
  productLibrary:string;
  networkLibraries:string[];
  productDirMap:string;
  maxWindows:number;
};
export type EditingSetupSaved=EditingSetup&{configVersion:number};
