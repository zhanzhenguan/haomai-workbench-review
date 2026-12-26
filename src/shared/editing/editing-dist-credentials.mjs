const credentialFile = /^(?:\.env(?:\..+)?|\.netrc|\.npmrc|\.pypirc|\.git-credentials|credentials?(?:\..+)?|secrets?(?:\..+)?|auth\.json|id_(?:rsa|ed25519|ecdsa|dsa)(?:\..+)?|.*\.(?:pem|key|pfx|p12|kdbx))$/iu;
/** @param {string} path */
export const privatePath = path => path.split('/').some(part => credentialFile.test(part) ||
  /^\.(?:git|ssh|aws|codex)$/iu.test(part));

// Match recognizable credentials without ever returning matched text.
// 11-27：第三方库（urllib3）里的文档示例和变量赋值被误拦。网址里的 <占位> 和 username:password 这种示例不算；
// "PASSWORD = obj.attr" 这种把变量赋给变量的写法不算。真写死的钥匙和密码照样拦。好麦 protocol.ts 的 privatePackText 要同步。
const credential = /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\b(?:sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{24,}|AKIA[A-Z0-9]{16}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b|(?:https?|socks5h?):\/\/(?!(?:user(?:name)?|login|name|u):(?:pass(?:word)?|pwd|secret|p)@)[^:@\s/<>]{1,100}:[^@\s/<>]{1,100}@/iu;
const assignment = /\b(?:OPENAI_API_KEY|A2E_API_KEY|EDITING_DIST_KEY|SESSION_SECRET|COS_SECRET_KEY|AWS_SECRET_ACCESS_KEY|ACCESS_TOKEN|REFRESH_TOKEN|API_KEY|CLIENT_SECRET|PASSWORD)["']?\s*[:=]\s*(?:["'][A-Za-z0-9_./+=-]{16,}|(?![A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)+(?=["'\s,;)]|$))[A-Za-z0-9_./+=-]{16,})(?=["'\s,;]|$)/iu;
/** @param {string} text */
export function credentialIn(text) {
  return credential.test(text) || assignment.test(text);
}

/** @param {AsyncIterable<Buffer>} stream */
export async function inspectContent(stream) {
  let tail = '';
  for await (const chunk of stream) {
    const text = tail + chunk.toString('latin1');
    if (credentialIn(text)) return true;
    tail = text.slice(-512);
  }
  return false;
}
