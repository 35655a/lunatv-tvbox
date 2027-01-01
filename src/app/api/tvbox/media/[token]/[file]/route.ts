import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { getAvailableApiSites } from '@/lib/config';
import { lookupMediaTicket, relayTVBoxMedia } from '@/lib/tvbox-media';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const auth = getAuthInfoFromCookie(request);
  if (!auth?.username) return new NextResponse(null, { status: 401 });
  const parts = request.nextUrl.pathname.split('/');
  const token = parts[parts.length - 2];
  const ticket = lookupMediaTicket(token, auth.username);
  if (!ticket) return new NextResponse(null, { status: 403 });
  const sources = await getAvailableApiSites(auth.username);
  if (!sources.some(source => source.key === ticket.source))
    return new NextResponse(null, { status: 403 });
  return relayTVBoxMedia(ticket, request.headers.get('range'), request.signal);
}
