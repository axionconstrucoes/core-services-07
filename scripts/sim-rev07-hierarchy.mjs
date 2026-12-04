// REV.07 frente E — hierarquia com a configuração real de produção WEG (ids abreviados). Puro, sem I/O.
import { register } from "node:module";
register("./ts-module-resolver.mjs", import.meta.url);
const { resolveEscalationDestination: r } = await import("../apps/web/lib/sla/resolve-escalation-destination");
const REY = "REY", CAR = "CARLOS", JAI = "JAIME";
// areas reais: [responsável, esc1, board]
const AREAS = {
  ADMINISTRATIVO: [CAR, null, REY], ESG_SSMA: [CAR, REY, REY], PLANEJAMENTO: [JAI, null, REY], ENGENHARIA: ["ENG", null, REY], COMERCIAL: ["COM", null, REY],
  DIRETORIA: [REY, null, null], FINANCEIRO: [REY, null, null], JURIDICO: [REY, null, null], ORCAMENTO: [REY, null, null], QUALIDADE: [REY, null, null],
};
let bad = 0;
for (const [area, [resp, e1, board]] of Object.entries(AREAS)) {
  const s = { responsibleDirectUserId: resp, escalation1UserId: e1, boardUserId: board };
  const n2 = r("ESCALAO_1", s), n3 = r("DIRETORIA", s);
  const circular = n2.userId === resp;
  const semDestino = n3.userId === null;
  const dup = n2.userId === n3.userId;
  if (circular || semDestino) bad++;
  console.log(`${area.padEnd(15)} resp=${resp} | Nível2 -> ${n2.level}:${n2.userId} | Diretoria -> ${n3.userId}${circular ? "  [CIRCULAR: gestor = responsável]" : ""}${semDestino ? "  [SEM DESTINATÁRIO]" : ""}${dup && !circular ? "  (Nível2 = Diretoria: e-mail duplicado ao mesmo destinatário)" : ""}`);
}
console.log(`\nÁreas com falha de hierarquia: ${bad}/${Object.keys(AREAS).length}`);
