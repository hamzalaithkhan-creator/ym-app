import { mayViewFundraising } from '@/lib/fundraising/access'
import { handleFundraisingApi } from '@/lib/fundraising/bridge'
import { fundraisingConfig } from '@/lib/fundraising/config'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

interface RouteContext {
  params: Promise<{ operation: string[] }>
}

async function handler(request: Request, { params }: RouteContext) {
  if (!await mayViewFundraising()) {
    return Response.json({ ok: false, message: 'Sign in to YM to view fundraising.' }, {
      status: 401,
      headers: { 'Cache-Control': 'no-store' },
    })
  }
  return handleFundraisingApi(request, (await params).operation, fundraisingConfig())
}

export { handler as GET, handler as POST }
