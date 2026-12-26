import type {FastifyReply} from 'fastify';

export const immutableCover = 'private, max-age=31536000, immutable';
// Keep authenticated browser/Electron caches separate across logins and devices.
export function coverCache(reply:FastifyReply,policy=immutableCover){
  return reply.header('Cache-Control',policy).header('Vary','Cookie, Authorization, X-Device-Id');
}
export function missingCover(reply:FastifyReply){
  coverCache(reply,'private, max-age=300');
}
