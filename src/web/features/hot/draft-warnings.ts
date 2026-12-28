type Checks={chars:number;referenceChars:number;lengthOk:boolean;productOk:boolean;bannedWords:string[]};
export function draftWarnings(check?:Checks):string {
  if(!check)return '';
  const notes:string[]=[];
  if(!check.lengthOk)notes.push(check.chars>check.referenceChars?`比原文长了不少（原文 ${check.referenceChars} 字，这篇 ${check.chars} 字）`:'比原文短了不少');
  if(!check.productOk)notes.push('没写到产品名');
  if(check.bannedWords.length)notes.push('有不能说的词：'+check.bannedWords.join('、'));
  return notes.join('；');
}
