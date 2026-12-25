// 真原文为12列；11列缺末尾空列的形状也保留。第23行在产品后多一个空格子。
export function publishColumnsFixture(account: string, columns: 11 | 12 = 12) {
  const line = (index: number) => ['11.6', '陆远舟', '诺特兰德叶黄素',
    'weixinstoresubhs/6000000014947532', '素材名', '剪辑', '✅',
    '同事片' + String(index).padStart(2, '0'), '同事描述第' + index + '条', account, '11.8',
    ...(columns === 12 ? [''] : [])];
  const good = Array.from({length: 40}, (_, i) => line(i + 1));
  const bad = line(41);
  bad.splice(3, 0, '');
  const data = [...good.slice(0, 22), bad, ...good.slice(22)];
  return {good, bad, data, text: data.map(cells => cells.join('\t')).join('\n')};
}

// 只读核对林知夏 11.12发布目录所得的15个视频名；其他表格列为本机合成。
export function liuHongmeiPublishFixture() {
  const pairs = [
    ['11.12诺特兰德益生菌', '11.12 诺特兰德益生菌', '11.12 诺特兰德益生菌.mp4'],
    ['11.12凡士林倍护膏', '11.12凡士林倍护膏', '11.12凡士林倍护膏.mp4'],
    ['11.12凡士林倍护膏2', '11.12凡士林倍护膏2', '11.12凡士林倍护膏2.mp4'],
    ['11.12牛友约牛肉丸', '11.12牛友约牛肉丸', '11.12牛友约牛肉丸.mp4'],
    ['11.12牛友约牛肉丸2', '11.12牛友约牛肉丸2', '11.12牛友约牛肉丸2.mp4'],
    ['11.12牛肉丸去重', '11.12牛肉丸去重', 'e50ff04cd200c98375aacb8515e7371e-去重-1.mp4'],
    ['11.12牛肉丸混剪', '11.12牛肉丸混剪', 'e50ff04cd200c98375aacb8515e7371e-混剪-1.mp4'],
    ['11.12药知堂枇杷秋梨膏', '11.12药知堂枇杷秋梨膏', '11.12药知堂枇杷秋梨膏.mp4'],
    ['11.12药知堂枇杷秋梨膏2', '11.12药知堂枇杷秋梨膏2', '11.12药知堂枇杷秋梨膏2.mp4'],
    ['11.12药知堂西洋参黄芪膏', '11.12药知堂西洋参黄芪膏', '11.12药知堂西洋参黄芪膏.mp4'],
    ['11.12药知堂西洋参黄芪膏2', '11.12药知堂西洋参黄芪膏2', '11.12药知堂西洋参黄芪膏2.mp4'],
    ['11.12药知堂西洋参黄芪膏3', '11.12药知堂西洋参黄芪膏3', '11.12药知堂西洋参黄芪膏3.mp4'],
    ['11.12诺特兰德骨胶原', '11.12诺特兰德骨胶原', '11.12诺特兰德骨胶原.mp4'],
    ['11.12诺特兰德骨胶原2', '11.12诺特兰德骨胶原2', '11.12诺特兰德骨胶原2.mp4'],
    ['11.12诺特兰德骨胶原3', '11.12诺特兰德骨胶原3', '11.12诺特兰德骨胶原3.mp4'],
  ];
  const accounts = [{id: 'liu-test-account', name: '本机合成发布号', ownerId: 'self'}];
  const rows = pairs.map(([, folderName, file], index) => ({id: 'liu-' + index, file, folderName, product: ''}));
  const header = ['视频名称', '发布标题', '账号', '发布日期'];
  const data = pairs.map(([name], index) => [name, '本机合成描述' + (index + 1), accounts[0].name, '11.12']);
  return {pairs, rows, accounts, text: [header, ...data].map(row => row.join('\t')).join('\r\n')};
}
