import {assignmentRequest} from '@/lib/settings/task-assignments-server';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export function GET(request:Request) { return assignmentRequest(request); }
export function POST(request:Request) { return assignmentRequest(request); }
