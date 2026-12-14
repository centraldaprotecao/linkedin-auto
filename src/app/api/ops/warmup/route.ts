import { NextResponse } from "next/server";
import { opsRun } from "@/lib/ops";
import { addPartner, listWarmup, removePartner } from "@/lib/warmupAdmin";

// Testar a conta parceira (envio e leitura) pode levar alguns segundos.
export const maxDuration = 60;

// Contas parceiras do aquecimento de UM cliente (?client=) e o resumo da semana. Chamado só pelo backoffice (ver lib/ops.ts).
export const GET = (request: Request) => opsRun(request, async () => NextResponse.json(await listWarmup()));
export const POST = (request: Request) =>
  opsRun(request, async () => {
    const body = (await request.json().catch(() => null)) as { action?: string; id?: string; address?: string; password?: string } | null;
    if (body?.action === "add") return NextResponse.json(await addPartner(body));
    if (body?.action === "remove" && body.id) return NextResponse.json(await removePartner(String(body.id)));
    return NextResponse.json({ error: "Pedido inválido." }, { status: 400 });
  });
