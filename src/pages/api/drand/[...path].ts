import type { APIRoute } from 'astro';
import { fromDrand } from '../../../server/drand';

export const prerender = false;

export const GET: APIRoute = async ({ params }) => {
  if (!/^(?:[a-f0-9]{64}\/)?(?:info|public\/(?:latest|[1-9][0-9]{0,15}))$/.test(params.path ?? '')) return new Response('Invalid drand path', { status: 400 });
  const answer = await fromDrand(params.path ?? '');
  if (!answer) return new Response('No drand relay answered', { status: 502, headers: { 'Cache-Control': 'no-store' } });
  return new Response(answer.body, { status: answer.status, headers: { 'Content-Type': 'application/json', 'Cache-Control': answer.cacheControl } });
};
