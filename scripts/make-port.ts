export function makePort(value = process.env.HAOMAI_MAKE_PORT) {
  const port = Number(value || 18326);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('做片测试端口不合适，请换一个');
  return port;
}
