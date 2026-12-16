// Classificador dos erros do pg_restore (AUD-R25-65): tolera SOMENTE limitações conhecidas do PG vanilla em relação ao Supabase,
// com padrões ANCORADOS (mensagem inteira) e restritos a extensões/schemas/papéis GERENCIADOS pela plataforma.
// Qualquer outra mensagem (inclusive "already exists", erro de tabela/FK/política/função do ACC ou do REA) é INESPERADA e reprova a restauração.
const EXT = "pg_cron|pg_net|supabase_vault|pgsodium|pg_graphql|pgjwt|supabase_wrappers|wrappers|pg_stat_statements|pg_tle|plv8|pgaudit";
const SCH = "cron|net|vault|pgsodium|pgsodium_masks|graphql|graphql_public|realtime|supabase_functions|extensions|_realtime|_analytics|pgbouncer";
const ROLES = "supabase_[a-z_]+|authenticator|anon|authenticated|service_role|dashboard_user|pgbouncer|pgsodium_[a-z_]+|cli_login_postgres";
const P = "^pg_restore: error: could not execute query: ERROR:  ";
export const CLASSES = [
  ["extensao_gerenciada_indisponivel", new RegExp(`${P}extension "(${EXT})" (is not available|does not exist)$`)],
  ["schema_gerenciado_ausente", new RegExp(`${P}schema "(${SCH})" does not exist$`)],
  ["objeto_de_schema_gerenciado_ausente", new RegExp(`${P}(relation|function|sequence|type|table) "?(${SCH})\\.[A-Za-z0-9_]+"?(\\([^)]*\\))? does not exist$`)],
  ["papel_gerenciado_ausente", new RegExp(`${P}role "(${ROLES})" does not exist$`)],
];
export function classify(lines) {
  const classes = {}, inesperados = [], porLinha = [];
  for (const l of lines) { const k = CLASSES.find(([, re]) => re.test(l)); porLinha.push(k ? k[0] : "INESPERADO"); if (k) classes[k[0]] = (classes[k[0]] ?? 0) + 1; else inesperados.push(l.slice(0, 220)); }
  return { classes, inesperados, porLinha };
}
