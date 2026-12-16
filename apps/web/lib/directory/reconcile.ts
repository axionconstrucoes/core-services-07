// R24 / A16 — reconciliação do diretório corporativo (dados SINTÉTICOS por enquanto; nenhuma chamada à Directory API, nenhum escopo Google).
// Regras: não duplica contas; não concede acesso; marca suspensos sem excluir; checkbox só SELECIONA; pré-cadastro e habilitação são passos explícitos e separados.
export interface DirectoryUser { directoryId: string; email: string; name: string; department?: string | null; title?: string | null; suspended: boolean }
export interface ExistingProfile { id: string; email: string; directoryId?: string | null }
export type DirectoryState = "ENCONTRADO_NO_DIRETORIO" | "PRE_CADASTRADO" | "HABILITADO_NO_ACC" | "VINCULADO_A_PROJETO" | "AUTORIZADO_PARA_FUNCAO";
export type IdentityConflictKind = "MESMO_EMAIL_DIRECTORY_ID_DIFERENTE" | "MESMO_DIRECTORY_ID_EMAIL_DIFERENTE" | "PERFIL_AMBIGUO";
export interface IdentityConflict { kind: IdentityConflictKind; email: string; directoryIds: string[]; detail: string }
export interface DirectoryRow extends DirectoryUser { matchedProfileId: string | null; state: DirectoryState; selected: false; suspendedInDirectory: boolean; domainOk: boolean; accessGranted: false; conflict: IdentityConflict | null }
export interface ReconcileReport { rows: DirectoryRow[]; conflicts: IdentityConflict[]; duplicatesMerged: number; outsideDomain: number; suspended: number; matched: number; orphanProfiles: string[] }

export const normEmail = (e: string) => e.trim().toLowerCase();
export function reconcileDirectory(input: { users: DirectoryUser[]; profiles: ExistingProfile[]; domain: string; preRegistered?: Set<string>; projectLinked?: Set<string>; roleAuthorized?: Set<string> }): ReconcileReport {
  // 1) Duplicata EXATA (mesmo directoryId e mesmo e-mail) funde; divergência de identidade vira CONFLITO explícito (nunca fusão silenciosa).
  const conflicts: IdentityConflict[] = []; let merged = 0;
  const idToEmails = new Map<string, Set<string>>(); const emailToIds = new Map<string, Set<string>>();
  for (const u of input.users) {
    const e = normEmail(u.email); const id = u.directoryId || e;
    (idToEmails.get(id) ?? idToEmails.set(id, new Set()).get(id)!).add(e); (emailToIds.get(e) ?? emailToIds.set(e, new Set()).get(e)!).add(id);
  }
  const conflictByEmail = new Map<string, IdentityConflict>();
  for (const [id, emails] of idToEmails) if (emails.size > 1) for (const e of emails) { const c: IdentityConflict = { kind: "MESMO_DIRECTORY_ID_EMAIL_DIFERENTE", email: e, directoryIds: [id], detail: `O diretório ${id} aparece com e-mails diferentes (${[...emails].join(", ")}): possível troca de e-mail/alias; revisão humana antes de pré-cadastrar.` }; conflictByEmail.set(e, c); }
  for (const [e, ids] of emailToIds) if (ids.size > 1) conflictByEmail.set(e, { kind: "MESMO_EMAIL_DIRECTORY_ID_DIFERENTE", email: e, directoryIds: [...ids].sort(), detail: `O e-mail ${e} está associado a ${ids.size} identidades de diretório (${[...ids].sort().join(", ")}): não é possível escolher uma; revisão humana.` });
  const seen = new Set<string>(); const uniq: DirectoryUser[] = [];
  for (const u of input.users) { const e = normEmail(u.email); const key = `${u.directoryId || e}|${e}`; if (seen.has(key)) { merged++; continue; } seen.add(key); uniq.push({ ...u, email: e }); }
  // 2) Perfis do ACC
  const profByEmail = new Map<string, ExistingProfile[]>(); for (const p of input.profiles) { const e = normEmail(p.email); (profByEmail.get(e) ?? profByEmail.set(e, []).get(e)!).push(p); }
  const profByDir = new Map(input.profiles.filter((p) => p.directoryId).map((p) => [p.directoryId as string, p]));
  const dom = "@" + input.domain.toLowerCase(); let outside = 0, susp = 0, matched = 0; const used = new Set<string>(); const rows: DirectoryRow[] = [];
  const rowsSeenEmail = new Set<string>();
  for (const u of uniq) {
    const domainOk = u.email.endsWith(dom); if (!domainOk) outside++; if (u.suspended) susp++;
    const byEmail = profByEmail.get(u.email) ?? []; let conflict = conflictByEmail.get(u.email) ?? null;
    if (!conflict && byEmail.length > 1) conflict = { kind: "PERFIL_AMBIGUO", email: u.email, directoryIds: [u.directoryId], detail: `Há ${byEmail.length} perfis do ACC com o e-mail ${u.email}; não se escolhe um automaticamente.` };
    const prof = conflict ? null : (profByDir.get(u.directoryId) ?? byEmail[0] ?? null); if (prof) { matched++; used.add(prof.id); }
    const id = prof?.id ?? u.email;
    const state: DirectoryState = input.roleAuthorized?.has(id) ? "AUTORIZADO_PARA_FUNCAO" : input.projectLinked?.has(id) ? "VINCULADO_A_PROJETO" : prof ? "HABILITADO_NO_ACC" : input.preRegistered?.has(u.email) ? "PRE_CADASTRADO" : "ENCONTRADO_NO_DIRETORIO";
    if (conflict && !rowsSeenEmail.has(u.email)) conflicts.push(conflict); rowsSeenEmail.add(u.email);
    rows.push({ ...u, matchedProfileId: prof?.id ?? null, state, selected: false, suspendedInDirectory: u.suspended, domainOk, accessGranted: false, conflict });
  }
  // Mesmo e-mail em duas linhas (identidades distintas) permanece em duas linhas COM conflito — nenhuma é escolhida.
  return { rows, conflicts, duplicatesMerged: merged, outsideDomain: outside, suspended: susp, matched, orphanProfiles: input.profiles.filter((p) => !used.has(p.id)).map((p) => p.id) };
}
/** Seleção por checkbox: devolve apenas o que PODE ser pré-cadastrado (no domínio, não suspenso, sem perfil). Nunca concede acesso nem papel. */
export function planPreRegistration(rows: DirectoryRow[], selectedEmails: string[]): { toPreRegister: DirectoryRow[]; skipped: { email: string; reason: string }[]; grantsAccess: false } {
  const sel = new Set(selectedEmails.map(normEmail)); const out: DirectoryRow[] = []; const skipped: { email: string; reason: string }[] = [];
  for (const r of rows) {
    if (!sel.has(r.email)) continue;
    if (!r.domainOk) skipped.push({ email: r.email, reason: "fora do domínio corporativo" });
    else if (r.suspendedInDirectory) skipped.push({ email: r.email, reason: "conta suspensa no diretório" });
    else if (r.conflict) skipped.push({ email: r.email, reason: `conflito de identidade (${r.conflict.kind})` });
    else if (r.matchedProfileId) skipped.push({ email: r.email, reason: "já possui perfil no ACC (sem duplicar)" });
    else out.push(r);
  }
  return { toPreRegister: out, skipped, grantsAccess: false };
}
/** Desligamento: saída de PROJETO revoga só aquele vínculo; saída da EMPRESA bloqueia o ACC e preserva histórico/evidências; nunca exclui nem toca em contas Google. */
export function offboardingPlan(kind: "SAIDA_PROJETO" | "SAIDA_EMPRESA", projectId?: string): { actions: string[]; forbidden: string[] } {
  const forbidden = ["excluir conta Google", "excluir evidências/histórico", "excluir perfil do ACC"];
  return kind === "SAIDA_PROJETO"
    ? { actions: [`revogar vínculo apenas do projeto ${projectId ?? "(informado)"}`, "preservar demais vínculos", "transferir responsabilidades pendentes", "interromper alertas indevidos"], forbidden }
    : { actions: ["bloquear acesso ao ACC", "preservar histórico", "registrar responsabilidades pendentes", "coordenar com TI"], forbidden };
}
