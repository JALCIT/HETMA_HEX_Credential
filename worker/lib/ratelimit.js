import { now } from './util.js';

/** True when the user has used up the bucket; otherwise records a hit. */
export async function rateLimited(env, userId, bucket, max, windowMs) {
  const since = new Date(Date.now() - windowMs).toISOString();
  const row = await env.DB.prepare('select count(*) as n from rate_limit_hits where user_id = ? and bucket = ? and at > ?').bind(userId, bucket, since).first();
  if (row.n >= max) return true;
  await env.DB.prepare('insert into rate_limit_hits (user_id, bucket, at) values (?, ?, ?)').bind(userId, bucket, now()).run();
  return false;
}
