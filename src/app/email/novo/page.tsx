import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { knownTags } from "@/lib/emailBlast";
import { emailLeftToday } from "@/lib/mailboxes";
import { MobileHeader } from "@/components/MobileHeader";
import { BlastForm } from "./BlastForm";

export const dynamic = "force-dynamic";

export default async function NewBlastPage() {
  const settings = await prisma.settings.findUniqueOrThrow({ where: { id: "singleton" } });
  const [tags, campaigns, left] = await Promise.all([
    knownTags(),
    prisma.campaign.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    emailLeftToday(settings),
  ]);
  return (
    <main className="page page-wide" style={{ "--c": "var(--a-mail)" } as React.CSSProperties}>
      <MobileHeader />
      <Link href="/email" className="backlink">
        ← E-mail
      </Link>
      <header className="area-head">
        <div className="grow">
          <h1 className="area-title">
            <i className="area-sq" aria-hidden="true" />
            Novo disparo
          </h1>
          <p className="area-sub">
            Um primeiro e-mail para cada pessoa e, se ela não responder, as retomadas. O envio se espalha pelos dias dentro do limite das caixas (hoje ainda cabem {left}).
          </p>
        </div>
      </header>
      <BlastForm tags={tags} campaigns={campaigns} />
    </main>
  );
}
