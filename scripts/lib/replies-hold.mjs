// Contenção SELETIVA da fase `replies` (job 13 do pg_cron / workflow weekly-schedule-email-ingestion).
//
// O job 13 despacha o workflow com phase=replies SEM project_id: processa todos os projetos habilitados. Para conter só o
// piloto sem parar os demais projetos, a lista ACC_REPLIES_HOLD_PROJECT_IDS (ids separados por vírgula) retira esses
// projetos da fase `replies` — tanto das respostas de risco quanto das respostas por token. Efeito: a caixa deixa de ser
// lida para o projeto retido; nada é descartado (as mensagens continuam na caixa e são processadas quando o projeto for
// liberado, dentro do limite de leitura por janela de tempo).
//
// Falha fechada: valor presente porém inválido (ex.: um id que não é UUID) retém TODOS os projetos listados mal formados
// como "inválidos" e sinaliza `invalid`, para que o operador veja o erro em vez de perder a contenção em silêncio.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseRepliesHold(raw) {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return { held: new Set(), invalid: [] };
  const held = new Set();
  const invalid = [];
  for (const part of text.split(",")) {
    const id = part.trim().toLowerCase();
    if (!id) continue;
    if (UUID.test(id)) held.add(id);
    else invalid.push(part.trim());
  }
  return { held, invalid };
}

/** Separa os projetos que seguem na fase dos retidos. `getId` extrai o id do projeto de cada item. */
export function applyRepliesHold(items, hold, getId = (item) => item.projectId) {
  const active = [];
  const held = [];
  for (const item of items) {
    const id = String(getId(item) ?? "").toLowerCase();
    (hold.held.has(id) ? held : active).push(item);
  }
  return { active, held };
}
