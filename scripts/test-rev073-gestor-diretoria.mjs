// REV.07.3 §9 — Gestor = Diretoria: efeito das alternativas A (duas mensagens, padrão aprovado) e B (suprime a equivalente). Código real do resolvedor.
import { register } from "node:module";
import { writeFileSync } from "node:fs";
register("./ts-module-resolver.mjs", import.meta.url);
const { resolveEscalationDestination: r } = await import("../apps/web/lib/sla/resolve-escalation-destination");
const REY = "REY", CAR = "CARLOS";
const area = { responsibleDirectUserId: CAR, escalation1UserId: REY, boardUserId: REY }; // ESG_SSMA real
const res = [];
const ck = (id, title, ok, exp, obt) => res.push({ id, group: "L", title, rule: "REV.07.3 §9", source: "prompt", level: "UNITÁRIO", env: "isolado", status: ok ? "APROVADO" : "REPROVADO", expected: exp, obtained: obt, durationMs: 0 });
const emails = (opts, reasons = ["NO_ACKNOWLEDGMENT"]) => { // sequência completa: Responsável -> Gestor -> Diretoria
  const n2 = r("ESCALAO_1", area, { actionResponsibleUserId: CAR, currentLevel: "RESPONSAVEL", reason: reasons[0], ...opts });
  const n3 = r("DIRETORIA", area, { actionResponsibleUserId: CAR, currentLevel: "ESCALAO_1", reason: reasons[1] ?? reasons[0], ...opts });
  return { to: [n2.userId, n3.userId].filter(Boolean), n2, n3 };
};
const A = emails({}), B = emails({ suppressEquivalentRecipient: true });
ck("ESC-18A", "Alternativa A (padrão aprovado): Gestor e Diretoria = mesma pessoa recebem 2 mensagens com rótulos distintos", A.to.length === 2, "2 e-mails (Nível 2 e Nível 3)", `${A.to.length} e-mail(s): ${JSON.stringify(A.to)}`);
ck("ESC-18B", "Alternativa B (recomendada): suprime a 2ª mensagem equivalente; escalonamento e auditoria preservados", B.to.length === 1 && B.n3.level === "DIRETORIA" && B.n3.sameRecipientAsPreviousLevel === true, "1 e-mail; nível DIRETORIA registrado; sameRecipient=true", `${B.to.length} e-mail(s); n3=${JSON.stringify(B.n3)}`);
const Bw = emails({ suppressEquivalentRecipient: true }, ["NO_ACKNOWLEDGMENT", "CONTRACTUAL_DEADLINE_MISSED"]);
ck("ESC-18C", "Alternativa B preserva agravamento real (prazo contratual perdido continua notificando a Diretoria)", Bw.to.length === 2, "2 e-mails", `${Bw.to.length} e-mail(s)`);
const Bj = r("DIRETORIA", area, { actionResponsibleUserId: CAR, currentLevel: "RESPONSAVEL", suppressEquivalentRecipient: true, reason: "CONTRACTUAL_DEADLINE_MISSED" });
ck("ESC-18D", "Salto direto Responsável→Diretoria nunca é suprimido (Gestor ainda não foi notificado)", Bj.userId === REY, "notifica REY", JSON.stringify(Bj));
const other = { responsibleDirectUserId: "JAIME", escalation1UserId: "GEST", boardUserId: REY };
const O = r("DIRETORIA", other, { actionResponsibleUserId: "JAIME", currentLevel: "ESCALAO_1", suppressEquivalentRecipient: true });
ck("ESC-18E", "Alternativa B não afeta áreas com Gestor ≠ Diretoria", O.userId === REY && !O.sameRecipientAsPreviousLevel, "notifica Diretoria", JSON.stringify(O));
for (const x of res.filter((y) => y.status !== "APROVADO")) console.log("FAIL", x.id, x.obtained);
console.log(`Gestor=Diretoria A×B: ${res.filter((x) => x.status === "APROVADO").length}/${res.length} aprovados`);
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(res, null, 2));
