import {providerCredentialsRequest} from '@/lib/settings/provider-credentials';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function GET(request:Request){return providerCredentialsRequest(request,'deepseek');}
export async function POST(request:Request){return providerCredentialsRequest(request,'deepseek');}
