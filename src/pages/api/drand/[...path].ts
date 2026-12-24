import type { APIRoute } from 'astro';
import { DRAND_CHAIN, DRAND_RELAY_HEADER } from '../../../lib/timelock';
import { DRAND_RELAYS, fromDrand } from '../../../server/drand';

export const prerender = false;

export const GET: APIRoute = async ({ params, url }) => {
  const [chain, kind, round, ...rest] = (params.path ?? '').split('/');
  const from = url.searchParams.get('from') ?? '0';
  if (chain !== DRAND_CHAIN.chainHash || kind !== 'public' || !/^[1-9][0-9]{0,14}$/.test(round ?? '') || rest.length || !/^[0-9]$/.test(from) || Number(from) > DRAND_RELAYS.length) {
    return new Response('Invalid drand path', { status: 400 });
  }
  const headers = { 'Cache-Control': 'no-store' };
  const answer = await fromDrand(Number(round), Number(from));
  if (!answer) return new Response('No drand relay answered', { status: 502, headers });
  if (answer.status !== 200) return new Response('', { status: answer.status, headers });
  return new Response(answer.body, { status: 200, headers: { ...headers, 'Content-Type': 'application/json', [DRAND_RELAY_HEADER]: String(answer.relay) } });
};
