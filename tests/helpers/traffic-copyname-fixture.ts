export function trafficCopynameFixture() {
  const groups = Array.from({length: 21}, (_, index) => {
    const sourceStem = `林小满财经-隔离测试原片${index + 1}`;
    const sameFilename = index < 2;
    const copies = (index < 16 ? [1, 2] : [1]).map(version => {
      const hex = (0xd7506f80 + index * 2 + version).toString(16);
      const generic = index % 3 === 2 && version === 2;
      const title = sameFilename ? `${sourceStem}-去重-1`
        : generic ? `林小满财经-流量视频-去重-${hex}`
        : index % 3 === 1 ? `${sourceStem}-去重-${version === 1 ? '2' : hex}`
        : `${sourceStem}-去重-${version}`;
      return {
        id: `${index + 1}-${version}`, title, sourceStem, version,
        folderName: sameFilename ? `成品目录${version}` : title,
        fromBridge: sameFilename || generic,
        sourceId: sameFilename ? sourceStem : undefined,
        locked: index >= 2 && index < 15 && version === 1,
      };
    });
    return {sourceStem, sameFilename, copies};
  });
  const sheet = [0, 1].flatMap(offset => groups.map(({sourceStem, sameFilename, copies}, index) => ({
    sourceStem,
    path: `${sameFilename ? `E:/成品目录${offset + 1}/` : ''}${sourceStem}-去重-1.mp4`,
    copy: copies[offset],
    description: `表里第 ${offset * groups.length + index + 1} 行的描述`,
  })));
  return {copies: groups.flatMap(group => group.copies), sheet};
}
