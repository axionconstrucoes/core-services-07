// R25 / A16 — carrega o espelho do diretório (SELECT sob RLS) e o reconcilia com perfis/membros. Falha NUNCA vira "diretório vazio": status explícito.
import { isModuleUnavailable } from "../insurance-ui/errors";
import { reconcileDirectory, type DirectoryUser, type ExistingProfile, type ReconcileReport } from "./reconcile";

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface DirectoryClientLike { from(table: string): any }
/* eslint-enable @typescript-eslint/no-explicit-any */
export type DirectoryLoadStatus = "OK" | "VAZIO" | "INDISPONIVEL" | "ERRO";
export interface DirectoryLoad { status: DirectoryLoadStatus; message: string; report: ReconcileReport | null; lastSyncAt: string | null; source: string | null }

interface Row { directory_id: string; primary_email: string; full_name: string; department: string | null; job_title: string | null; suspended: boolean; source: string; last_seen_at: string }

export async function loadDirectory(client: DirectoryClientLike, opts: { domain: string; profiles: ExistingProfile[]; projectLinked?: Set<string>; preRegistered?: Set<string> }): Promise<DirectoryLoad> {
  const none = (status: DirectoryLoadStatus, message: string): DirectoryLoad => ({ status, message, report: null, lastSyncAt: null, source: null });
  try {
    const res = await client.from("workspace_directory_users").select("directory_id, primary_email, full_name, department, job_title, suspended, source, last_seen_at").order("primary_email", { ascending: true }).limit(2000);
    if (res.error) return isModuleUnavailable(res.error) ? none("INDISPONIVEL", "O diretório corporativo ainda não está disponível neste banco (migration pendente). Nada foi importado.") : none("ERRO", "Falha ao carregar o diretório; a lista vazia NÃO significa ausência de colaboradores.");
    const rows = (res.data ?? []) as Row[];
    if (rows.length === 0) return none("VAZIO", "O diretório ainda não foi sincronizado (nenhum colaborador carregado). A sincronização com o Google Workspace depende de autorização específica.");
    const users: DirectoryUser[] = rows.map((r) => ({ directoryId: r.directory_id, email: r.primary_email, name: r.full_name, department: r.department, title: r.job_title, suspended: r.suspended }));
    const report = reconcileDirectory({ users, profiles: opts.profiles, domain: opts.domain, projectLinked: opts.projectLinked, preRegistered: opts.preRegistered });
    const lastSyncAt = rows.reduce((m, r) => (r.last_seen_at > m ? r.last_seen_at : m), rows[0].last_seen_at);
    return { status: "OK", message: `${report.rows.length} colaborador(es) no diretório local; ${report.conflicts.length} conflito(s) de identidade.`, report, lastSyncAt, source: rows[0].source };
  } catch {
    return none("ERRO", "Falha ao carregar o diretório; a lista vazia NÃO significa ausência de colaboradores.");
  }
}
