// 11-04: each group keeps its own shared-drive folder (the one that holds 「剪辑协作」).
// 好麦 reads it from /api/workspace config.libraryRoot, so a new computer no longer needs the old 好麦's setting.
export const LIBRARY_ROOT_MAX = 400;
export const LIBRARY_ROOT_HINT =
  '填网络路径，比如 \\\\192.168.1.10\\share\\demo\\新好麦共享库。组里每台好麦交给剪辑时，都放进这个文件夹里的「剪辑协作」。';

// \\host\share[\…]; \\.\ and \\?\ device paths are not shared folders.
const unc = /^\\\\(?!\.+\\)[^\\/:*?"<>|]+\\[^\\/:*?"<>|]+(?:\\.*)?$/u;
const drive = /^[A-Za-z]:\\/u;

/** Trimmed value plus the plain-words problem ('' when it can be saved). An empty value clears the setting. */
export function checkLibraryRoot(input: string): { value: string; problem: string } {
  const value = input.trim();
  if (!value) return { value, problem: '' };
  if (/[\r\n]/u.test(value)) return { value, problem: '路径里不能有换行' };
  if (value.length > LIBRARY_ROOT_MAX) return { value, problem: `路径太长了，最多 ${LIBRARY_ROOT_MAX} 个字` };
  if (/[\u0000-\u001f\u007f]/u.test(value)) return { value, problem: '路径里有看不见的字符，重新复制一次' };
  if (!unc.test(value) && !drive.test(value))
    return { value, problem: '要填完整的路径：网络路径以 \\\\ 开头，比如 \\\\192.168.1.10\\共享文件夹\\…；或者带盘符，比如 Z:\\…' };
  if (value.split(/[\\/]/u).some(part => part === '..')) return { value, problem: '路径里不能有“..”' };
  // After the leading \\ or X: nothing Windows forbids in a folder name may appear.
  if (/[:*?"<>|]/u.test(value.slice(2))) return { value, problem: '路径里有不能用的符号（: * ? " < > |）' };
  return { value, problem: '' };
}
