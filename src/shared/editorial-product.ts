// Legacy UI labels describe an unknown product; they are never product names.
export function editorialProduct(value:unknown):string {
  const name=typeof value==='string'?value.trim():'';
  return ['原文里的产品','自选产品','别处的爆款'].includes(name)?'':name;
}
export function submitProduct(value:unknown):string {
  const name=editorialProduct(value);
  return name.startsWith('待识别-')?'':name;
}
