import { resolvePrithaRoot } from '@/lib/pritha-paths';
import { familyMemoryResponse } from '../../../../../../scripts/family-memory/host.mjs';

export const dynamic = 'force-dynamic';
export function POST(request: Request) {
  return familyMemoryResponse(request, { root: resolvePrithaRoot() });
}
