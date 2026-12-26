/** Source line numbers survive selecting a range; do not renumber the excerpt. */
export function firstQuoteLine<T extends {sourceLine:number;text:string}>(lines:readonly T[]):T|undefined{
 return lines.find(line=>/[\d零〇一二两三四五六七八九十百千万亿点几半.]+\s*(?:元|块(?!儿)|折)|[¥￥]|到手|价格|原价|现价|多少钱|[几两二三四五六七八九一十百\d]+位数|打折|折扣|优惠|活动价|一瓶的价/u.test(line.text));
}
