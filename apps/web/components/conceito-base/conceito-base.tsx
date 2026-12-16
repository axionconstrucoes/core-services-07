"use client";
// CONCEITO BASE — apresentação dos seis pilares sob a estrutura superior do ACC. Componente ISOLADO (para voltar à apresentação anterior basta remover o uso).
// Usa os tokens/cores do HUD (bg herdado; nenhum azul novo) e o logotipo oficial existente (sem redesenho). Texto 100% em português.
import Link from "next/link";
import { useId, useState } from "react";
import { ariaLabelFor, barState, CONCEITO_PILLARS, CRIT_VISUAL, LOGO_SRC, PROCESS_TEXT, type ConceitoPillarState } from "./conceito-base-model";

const METAL = "linear-gradient(90deg,#6b7280 0%,#e5e7eb 22%,#9ca3af 48%,#f3f4f6 70%,#6b7280 100%)";

export function ConceitoBase({ states }: { states: ConceitoPillarState[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const uid = useId();
  return (
    <section aria-label="Conceito Base: inteligência contratual" data-testid="conceito-base" className="rounded-lg border border-border bg-card p-4 sm:p-6">
      <style>{`
        @keyframes cb-slide{0%{transform:translateX(-100%)}100%{transform:translateX(250%)}}
        .cb-bar-ind{animation:cb-slide 1.6s ease-in-out infinite}
        @media (prefers-reduced-motion: reduce){.cb-bar-ind{animation:none;width:100%!important;opacity:.55}}
      `}</style>
      {/* Estrutura superior única que une os seis pilares */}
      <div className="mx-auto flex max-w-5xl flex-col items-center">
        <div className="flex w-full flex-col items-center gap-2 rounded-t-md px-4 pb-3 pt-4" style={{ background: METAL }} data-testid="cb-estrutura-superior">
          <div className="flex items-center gap-3">
            {/* Logotipo OFICIAL existente, sem redesenho nem filtro. A versão BRANCA não existe no projeto: usa-se o arquivo institucional sobre chip claro até o proprietário fornecer o branco (trocar apenas LOGO_SRC no modelo). */}
            <span className="inline-flex h-11 w-11 items-center justify-center overflow-hidden rounded-md" style={{ background: "#ffffff" }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={LOGO_SRC} alt="ACC" width={40} height={40} data-testid="cb-logo" />
            </span>
            <h2 className="text-lg font-bold tracking-wide text-[#0b1629] sm:text-2xl">INTELIGÊNCIA CONTRATUAL</h2>
          </div>
        </div>
        <div className="h-2 w-full" style={{ background: METAL }} aria-hidden />
        <ul className="grid w-full grid-cols-2 gap-x-3 gap-y-6 px-1 pt-4 sm:grid-cols-3 lg:grid-cols-6" data-testid="cb-pilares">
          {CONCEITO_PILLARS.map((p) => {
            const s = states.find((x) => x.id === p.id)!;
            const v = CRIT_VISUAL[s.criticality]; const b = barState(s); const tipId = `${uid}-${p.id}`; const shown = open === p.id;
            return (
              <li key={p.id} className="relative flex flex-col items-center" data-testid={`cb-pilar-${p.id}`}
                  onMouseEnter={() => setOpen(p.id)} onMouseLeave={() => setOpen((o) => (o === p.id ? null : o))}>
                <Link href={s.href} aria-label={ariaLabelFor(p.label, s)} aria-describedby={tipId} data-criticality={s.criticality}
                      onFocus={() => setOpen(p.id)} onBlur={() => setOpen((o) => (o === p.id ? null : o))}
                      onClick={() => setOpen(p.id)} onKeyDown={(e) => { if (e.key === "Escape") setOpen(null); }}
                      className="group flex w-full flex-col items-center gap-2 rounded-md p-1 outline-none focus-visible:ring-2 focus-visible:ring-[#3d8fe0]">
                  {/* Pilar arquitetônico: capitel, fuste e base metálicos; o selo de criticidade usa cor + símbolo + texto */}
                  <svg viewBox="0 0 100 190" className="h-36 w-16 sm:h-44 sm:w-20" role="img" aria-hidden>
                    <defs>
                      <linearGradient id={`${uid}-g-${p.id}`} x1="0" x2="1"><stop offset="0" stopColor="#6b7280" /><stop offset=".3" stopColor="#f3f4f6" /><stop offset=".6" stopColor="#9ca3af" /><stop offset="1" stopColor="#4b5563" /></linearGradient>
                    </defs>
                    <rect x="8" y="2" width="84" height="14" rx="2" fill={`url(#${uid}-g-${p.id})`} />
                    <rect x="16" y="16" width="68" height="8" fill={`url(#${uid}-g-${p.id})`} />
                    <rect x="24" y="24" width="52" height="132" fill={`url(#${uid}-g-${p.id})`} />
                    {[36, 50, 64].map((x) => <line key={x} x1={x} x2={x} y1="28" y2="152" stroke="#4b5563" strokeOpacity=".35" strokeWidth="1.5" />)}
                    <rect x="16" y="156" width="68" height="8" fill={`url(#${uid}-g-${p.id})`} />
                    <rect x="8" y="164" width="84" height="14" rx="2" fill={`url(#${uid}-g-${p.id})`} />
                    <circle cx="50" cy="90" r="17" fill={v.fill} stroke="#0b1629" strokeWidth="3" />
                    <text x="50" y="97" textAnchor="middle" fontSize="22" fontWeight="700" fill="#0b1629">{v.glyph}</text>
                  </svg>
                  <span className="flex min-h-[2.25rem] items-center text-center text-xs font-semibold leading-tight text-foreground sm:text-sm">{p.label}</span>
                  <span className={`text-[11px] font-medium ${v.text}`} data-testid={`cb-crit-${p.id}`}>{v.label}</span>
                </Link>
                {/* Barra individual: anima só com processamento ativo; indeterminada sem percentual mensurável; concluído/falha estáticos */}
                <div className="mt-1 h-1.5 w-full overflow-hidden rounded bg-black/30" role="progressbar" aria-label={`Processamento de ${p.label}`}
                     {...(b.mode === "DETERMINADA" ? { "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": b.pct ?? 0 } : {})}
                     aria-valuetext={PROCESS_TEXT[b.mode] || "sem processamento em andamento"} data-testid={`cb-barra-${p.id}`} data-mode={b.mode}
                     style={b.mode === "FALHA" ? { outline: "1px solid #ef4444" } : undefined}>
                  {b.mode === "INDETERMINADA" && <div className="cb-bar-ind h-full w-2/5 rounded bg-[#3d8fe0]" data-testid={`cb-anim-${p.id}`} />}
                  {b.mode === "DETERMINADA" && <div className="h-full rounded bg-[#3d8fe0]" style={{ width: `${b.pct}%` }} />}
                  {b.mode === "CONCLUIDA" && <div className="h-full w-full rounded bg-[#9ca3af]" />}
                  {b.mode === "FALHA" && <div className="h-full w-full rounded bg-[#ef4444]" />}
                  {b.mode === "AGUARDANDO" && <div className="h-full w-full rounded" style={{ border: "1px dashed #eab308", background: "transparent" }} />}
                  {b.mode === "NAO_COMPROVADO" && <div className="h-full w-full rounded" style={{ background: "repeating-linear-gradient(135deg,#6b7280 0 4px,#374151 4px 8px)" }} />}
                </div>
                <span className="mt-1 min-h-[1rem] text-center text-[10px] text-muted-foreground" data-testid={`cb-proc-${p.id}`}>{PROCESS_TEXT[b.mode]}{s.detail ? ` — ${s.detail}` : ""}</span>
                <div id={tipId} role="tooltip" data-testid={`cb-tip-${p.id}`} hidden={!shown}
                     className="absolute top-full z-20 mt-2 w-60 rounded-md border border-border bg-popover p-3 text-xs text-popover-foreground shadow-lg">{p.hover}</div>
              </li>
            );
          })}
        </ul>
      </div>
      <p className="mt-6 text-center text-xs text-muted-foreground">Cor e símbolo indicam a criticidade; a barra azul indica apenas processamento efetivo. PRAZO | CUSTO | SEGURANÇA | QUALIDADE | SEGUROS | PROCEDIMENTOS DE ENTREGA.</p>
    </section>
  );
}
