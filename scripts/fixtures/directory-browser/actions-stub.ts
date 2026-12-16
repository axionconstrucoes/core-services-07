// Substituto das Server Actions do painel do diretório na fixture de navegador: NUNCA chama banco/Supabase; só registra as chamadas em window.__calls.
type W = { __calls?: Array<Record<string, unknown>> };
const calls = () => ((window as unknown as W).__calls ??= []);
export async function preRegisterDirectorySelectionAction(_prev: unknown, formData: FormData) {
  const emails = formData.getAll("email").map(String);
  calls().push({ op: "preparar", emails, permission: String(formData.get("permission")), area: String(formData.get("area")) });
  return { error: null, success: true, items: emails.map((email) => ({ email, outcome: "PREPARADO" as const, reason: null })) };
}
export async function confirmStagedPreRegistrationAction(formData: FormData) { calls().push({ op: "confirmar", stagedId: String(formData.get("stagedId")) }); }
export async function cancelStagedPreRegistrationAction(formData: FormData) { calls().push({ op: "cancelar", stagedId: String(formData.get("stagedId")) }); }
