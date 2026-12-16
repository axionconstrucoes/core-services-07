// Substituto das Server Actions de exigências/validação de seguros na fixture de navegador: NUNCA chama banco/Supabase; só registra as chamadas em window.__calls.
type W = { __calls?: Array<Record<string, unknown>> };
const log = (op: string, fd: FormData) => { ((window as unknown as W).__calls ??= []).push({ op, ...Object.fromEntries([...fd.entries()].map(([k, v]) => [k, String(v)])) }); };
export async function saveInsuranceRequirementAction(fd: FormData) { log("salvar", fd); }
export async function confirmInsuranceRequirementAction(fd: FormData) { log("confirmar", fd); }
export async function revokeInsuranceRequirementAction(fd: FormData) { log("revogar", fd); }
export async function validateInsurancePolicyAction(fd: FormData) { log("validar", fd); }
export async function revokeInsurancePolicyValidationAction(fd: FormData) { log("revogar-validacao", fd); }
