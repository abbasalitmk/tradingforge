import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/** Which deploy is running; `scripts/stamp-build.sh` writes both values at every deploy. */
export function GET() {
  return NextResponse.json({ number: process.env.TF_BUILD_NUMBER ?? null, at: process.env.TF_BUILD_AT ?? null });
}
