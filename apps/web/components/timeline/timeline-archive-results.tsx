"use client";

import Link from "next/link";
import { useState } from "react";
import { countByKind, paginate } from "@/lib/timeline-search/archive-listing";
import { FeatureInfo } from "@/components/shared/feature-info";
import type { TimelineArchiveHit } from "@/app/[projectId]/timeline/timeline-search-actions";

function formatHitDate(value: string): string {
  if (!value) return "Data não disponível";

  const dateOnly = value.slice(0, 10);
  const [year, month, day] = dateOnly.split("-");

  if (year && month && day) {
    return `${day}/${month}/${year}`;
  }

  return value;
}

const kindLabels: Record<TimelineArchiveHit["kind"], string> = {
  EMAIL: "E-mail",
  ANEXO_EMAIL: "Anexo de e-mail",
  DOCUMENTO: "Documento",
  TEXTO_DOCUMENTO: "Conteúdo de documento",
  CONSTRUMANAGER: "Construmanager",
  DIARIO_OBRA: "Diário de Obra",
  RELATORIO_SEMANAL: "Relatório Semanal",
  EVENTO: "Evento",
  ANOTACAO: "Anotação",
};

export function TimelineArchiveResults({
  hits,
  listing = false,
}: {
  hits: TimelineArchiveHit[];
  listing?: boolean;
}) {
  const [pageState, setPageState] = useState({ ref: hits, page: 1 });
  // Nova lista de resultados volta à página 1 (sem useEffect).
  const page = pageState.ref === hits ? pageState.page : 1;
  const slice = paginate(hits, page);

  if (hits.length === 0) {
    return (
      <div className="rounded-md border border-border p-6 text-center text-sm text-muted-foreground">
        {listing
          ? "Nenhum item do acervo para os filtros selecionados."
          : "Nenhum item do acervo contém a palavra ou expressão pesquisada."}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-1 text-sm font-semibold">
        <span>
          {listing ? "Acervo documental" : "Timeline temática"} — {hits.length}{" "}
          {listing ? (hits.length === 1 ? "item" : "itens") : hits.length === 1 ? "ocorrência" : "ocorrências"}
        </span>
        <FeatureInfo helpId="planejamento.timeline.resultados-acervo" />
      </div>

      <p className="text-xs text-muted-foreground" data-testid="acervo-contagem-categoria">
        {Object.entries(countByKind(hits))
          .map(([kind, n]) => `${kindLabels[kind as TimelineArchiveHit["kind"]] ?? kind}: ${n}`)
          .join(" · ")}
      </p>

      <ol className="flex flex-col border-l border-border pl-6">
        {slice.items.map((hit) => (
          <li
            key={hit.id}
            className="relative pb-5 last:pb-0"
          >
            <span className="absolute -left-[29px] top-2 size-2.5 rounded-full border-2 border-background bg-primary" />

            <Link
              href={hit.href}
              className="block rounded-md border border-border bg-card p-3 transition-colors hover:bg-accent/50"
            >
              <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span>{formatHitDate(hit.date)}</span>
                <span>·</span>
                <span>{kindLabels[hit.kind]}</span>
                <span>·</span>
                <span>{hit.sourceType}</span>
                <span>·</span>
                <span>{hit.matchedIn}</span>
              </div>

              <p className="text-sm font-semibold">
                {hit.title}
              </p>

              {hit.detail ? (
                <p className="mt-1 text-sm text-muted-foreground">
                  {hit.detail}
                </p>
              ) : null}
            </Link>
          </li>
        ))}
      </ol>

      {slice.totalPages > 1 ? (
        <nav className="flex items-center gap-3 text-sm" aria-label="Paginação do acervo" data-testid="acervo-paginacao">
          <button type="button" disabled={slice.page <= 1} onClick={() => setPageState({ ref: hits, page: slice.page - 1 })} className="rounded-md border border-border px-2 py-1 disabled:opacity-40">
            Anterior
          </button>
          <span>
            Página {slice.page} de {slice.totalPages} · {slice.total} itens
          </span>
          <button type="button" disabled={slice.page >= slice.totalPages} onClick={() => setPageState({ ref: hits, page: slice.page + 1 })} className="rounded-md border border-border px-2 py-1 disabled:opacity-40">
            Próxima
          </button>
        </nav>
      ) : null}
    </div>
  );
}
