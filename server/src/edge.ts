// Supabase Edge Function 入口（函数名称：api）
import { makeApp } from './app.ts';
const app = makeApp('/api');
(globalThis as any).Deno.serve((req: Request) => app.fetch(req));
