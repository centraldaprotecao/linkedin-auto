"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import type { BlastSource } from "@/lib/emailBlast";
import { createBlast, previewBlast, sampleAiEmail, type BlastInput, type BlastPreview } from "../actions";

type SourceKind = BlastSource["kind"];

const DEFAULT_STEPS = [
  { day: 3, text: "[NOME], tudo bem? Escrevi há alguns dias e queria saber se faz sentido conversarmos. Posso te mandar mais detalhes?" },
  { day: 7, text: "[NOME], para não ficar insistindo: se não for o momento, sem problema. Se quiser retomar depois, é só responder este e-mail." },
];

// Novo disparo: nome e oferta, primeiro e-mail (do assistente ou seu), retomadas, quem recebe, prévia e criar.
export function BlastForm({ tags, campaigns }: { tags: string[]; campaigns: { id: string; name: string }[] }) {
  const [name, setName] = useState("");
  const [offer, setOffer] = useState("");
  const [aiFirst, setAiFirst] = useState(true);
  const [first, setFirst] = useState("[Bom dia], [NOME]. ");
  const [steps, setSteps] = useState(DEFAULT_STEPS);
  const [kind, setKind] = useState<SourceKind>(tags.length ? "tag" : campaigns.length ? "campaign" : "none");
  const [tag, setTag] = useState(tags[0] ?? "");
  const [campaignId, setCampaignId] = useState(campaigns[0]?.id ?? "");
  const [preview, setPreview] = useState<BlastPreview | null>(null);
  const [aiSample, setAiSample] = useState<{ text?: string; error?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const source: BlastSource = kind === "tag" ? { kind, tag } : kind === "campaign" ? { kind, campaignId } : { kind: "none" };
  const input: BlastInput = { name, offer, source, first: aiFirst ? null : first, steps };
  // Qualquer mudança invalida a prévia: o botão de criar só aparece depois de ver a prévia atual.
  const touch = () => {
    setPreview(null);
    setAiSample(null);
    setError(null);
  };
  const setStep = (i: number, patch: Partial<(typeof steps)[number]>) => {
    setSteps((s) => s.map((st, j) => (j === i ? { ...st, ...patch } : st)));
    touch();
  };

  return (
    <div className="stack" style={{ gap: 20, maxWidth: 760 }}>
      <section className="panel stack" style={{ gap: 10 }}>
        <h2 className="panel-h">1. O disparo</h2>
        <label className="label" htmlFor="b-name">Nome (só para você)</label>
        <input id="b-name" className="field" maxLength={60} value={name} onChange={(e) => (setName(e.target.value), touch())} placeholder="Ex.: Médicos de Sorocaba — dezembro" />
        <label className="label" htmlFor="b-offer">O que você oferece e para quem</label>
        <textarea id="b-offer" className="field" rows={4} maxLength={4000} value={offer} onChange={(e) => (setOffer(e.target.value), touch())} placeholder="Ex.: planejamento de proteção para médicos recém-formados; reunião de 20 minutos sem compromisso." />
        <p className="hint">O assistente usa este texto para escrever o primeiro e-mail (se você deixar) e para responder quem responder.</p>
      </section>

      <section className="panel stack" style={{ gap: 10 }}>
        <h2 className="panel-h">2. Primeiro e-mail</h2>
        <div className="seg" style={{ flexWrap: "wrap", alignSelf: "flex-start" }} role="group" aria-label="Quem escreve o primeiro e-mail">
          <button type="button" aria-pressed={aiFirst} onClick={() => (setAiFirst(true), touch())}>
            O assistente escreve para cada pessoa
          </button>
          <button type="button" aria-pressed={!aiFirst} onClick={() => (setAiFirst(false), touch())}>
            Eu escrevo
          </button>
        </div>
        {aiFirst ? (
          <p className="hint">Um e-mail curto para cada pessoa, a partir da oferta, sem link e sem preço. Veja um exemplo na prévia.</p>
        ) : (
          <>
            <textarea className="field" rows={6} maxLength={2000} value={first} onChange={(e) => (setFirst(e.target.value), touch())} aria-label="Texto do primeiro e-mail" />
            <p className="hint">Sem link no primeiro e-mail (ajuda a não cair no spam). Campos preenchidos sozinhos: [NOME], [SOBRENOME], [EMPRESA] e [Bom dia].</p>
          </>
        )}
        <p className="hint">Assunto: &ldquo;Tudo bem, [NOME]?&rdquo;, curto e pessoal, como um e-mail escrito à mão.</p>
      </section>

      <section className="panel stack" style={{ gap: 10 }}>
        <h2 className="panel-h">3. Retomadas (para quem não responder)</h2>
        {steps.length === 0 && <p className="hint">Sem retomadas: o assistente acompanha quem não responder do jeito padrão da conta, só por e-mail.</p>}
        {steps.map((st, i) => (
          <div key={i} className="stack" style={{ gap: 6 }}>
            <div className="row" style={{ gap: 8, alignItems: "center" }}>
              <label className="label" htmlFor={`b-day-${i}`} style={{ margin: 0 }}>
                Retomada {i + 1}: dia
              </label>
              <input
                id={`b-day-${i}`}
                className="field"
                style={{ width: 80 }}
                type="number"
                min={1}
                max={120}
                value={st.day}
                onChange={(e) => setStep(i, { day: Number(e.target.value) })}
              />
              <span className="hint">depois do primeiro e-mail</span>
              <button type="button" className="btn-text" onClick={() => (setSteps((s) => s.filter((_, j) => j !== i)), touch())}>
                Tirar
              </button>
            </div>
            <textarea className="field" rows={3} maxLength={2000} value={st.text} onChange={(e) => setStep(i, { text: e.target.value })} aria-label={`Texto da retomada ${i + 1}`} />
          </div>
        ))}
        {steps.length < 4 && (
          <button
            type="button"
            className="btn-line btn-sm"
            style={{ alignSelf: "flex-start" }}
            onClick={() => (setSteps((s) => [...s, { day: (s.at(-1)?.day ?? 0) + 4, text: "" }]), touch())}
          >
            Acrescentar retomada
          </button>
        )}
      </section>

      <section className="panel stack" style={{ gap: 10 }}>
        <h2 className="panel-h">4. Quem recebe</h2>
        <div className="seg" style={{ flexWrap: "wrap", alignSelf: "flex-start" }} role="group" aria-label="De onde vêm as pessoas">
          {tags.length > 0 && (
            <button type="button" aria-pressed={kind === "tag"} onClick={() => (setKind("tag"), touch())}>
              Por etiqueta
            </button>
          )}
          {campaigns.length > 0 && (
            <button type="button" aria-pressed={kind === "campaign"} onClick={() => (setKind("campaign"), touch())}>
              De uma campanha
            </button>
          )}
          <button type="button" aria-pressed={kind === "none"} onClick={() => (setKind("none"), touch())}>
            Vou importar uma planilha
          </button>
        </div>
        {kind === "tag" && (
          <select className="field" value={tag} onChange={(e) => (setTag(e.target.value), touch())} aria-label="Etiqueta">
            {tags.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        )}
        {kind === "campaign" && (
          <select className="field" value={campaignId} onChange={(e) => (setCampaignId(e.target.value), touch())} aria-label="Campanha">
            {campaigns.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        )}
        {kind === "none" ? (
          <p className="hint">Depois de criar o disparo, você vai para a importação de planilha com ele já escolhido.</p>
        ) : (
          <p className="hint">Entram só contatos com e-mail que ainda não receberam nenhuma mensagem e não pediram para sair. Eles passam para este disparo.</p>
        )}
      </section>

      <section className="panel stack" style={{ gap: 10 }}>
        <h2 className="panel-h">5. Prévia</h2>
        <button
          type="button"
          className="btn-line"
          style={{ alignSelf: "flex-start" }}
          disabled={pending}
          onClick={() =>
            start(async () => {
              setError(null);
              setAiSample(null);
              setPreview(await previewBlast(input));
            })
          }
        >
          {pending && !preview ? "Montando…" : "Ver prévia"}
        </button>
        {preview && (
          <div className="stack" style={{ gap: 10 }}>
            <p>
              <b>{kind === "none" ? "Ninguém por enquanto" : `${preview.count} ${preview.count === 1 ? "pessoa recebe" : "pessoas recebem"}`}</b>
              {kind === "none" && ": as pessoas entram pela planilha."}
            </p>
            {preview.sample && (
              <>
                <p className="hint">
                  Exemplo para {preview.sample.name} ({preview.sample.email}) · assunto: &ldquo;{preview.subject}&rdquo;
                </p>
                {aiFirst ? (
                  <div className="stack" style={{ gap: 6 }}>
                    <button
                      type="button"
                      className="btn-line btn-sm"
                      style={{ alignSelf: "flex-start" }}
                      disabled={pending}
                      onClick={() => start(async () => setAiSample(await sampleAiEmail(input)))}
                    >
                      {pending ? "Escrevendo…" : "Ver um exemplo do assistente"}
                    </button>
                    {aiSample?.text && <pre className="card" style={{ whiteSpace: "pre-wrap", fontFamily: "inherit", margin: 0 }}>{aiSample.text}</pre>}
                    {aiSample?.error && <p className="note note-warn" role="alert">{aiSample.error}</p>}
                  </div>
                ) : (
                  <pre className="card" style={{ whiteSpace: "pre-wrap", fontFamily: "inherit", margin: 0 }}>{preview.first}</pre>
                )}
                {preview.steps?.map((s, i) => (
                  <div key={i}>
                    <p className="t-label">Retomada {i + 1} · dia {s.day}</p>
                    <pre className="card" style={{ whiteSpace: "pre-wrap", fontFamily: "inherit", margin: 0 }}>{s.text}</pre>
                  </div>
                ))}
                {preview.needsAi && <p className="hint">Faltou algum dado desta pessoa para um campo: no envio, o assistente ajusta só esse trecho.</p>}
              </>
            )}
            {kind !== "none" && preview.count === 0 && <p className="note note-warn">Ninguém dessa lista pode receber: sem e-mail, já contatado ou pediu para sair.</p>}
            {(kind === "none" || preview.count > 0) && (
              <button
                type="button"
                className="btn-solid"
                style={{ alignSelf: "flex-start" }}
                disabled={pending}
                onClick={() =>
                  start(async () => {
                    const r = await createBlast(input);
                    if (r?.error) setError(r.error);
                  })
                }
              >
                {pending ? "Criando…" : kind === "none" ? "Criar disparo e importar planilha" : `Criar disparo para ${preview.count} ${preview.count === 1 ? "pessoa" : "pessoas"}`}
              </button>
            )}
          </div>
        )}
        {error && <p className="note note-warn" role="alert">{error}</p>}
      </section>

      <Link href="/email" className="btn-text" style={{ alignSelf: "flex-start" }}>
        Cancelar
      </Link>
    </div>
  );
}
