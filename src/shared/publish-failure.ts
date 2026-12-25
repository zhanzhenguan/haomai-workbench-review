export const FULL_VIDEO_CHANGED_MESSAGE = '这条视频文件改过了，重新从文件夹加一次再发';

export function publishNeedsReimport(message: unknown) {
  return message === FULL_VIDEO_CHANGED_MESSAGE;
}
