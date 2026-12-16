# Recuperação de ACC_NEXT_ACTION.md (A55, REV.05)

**Fato:** em 14/12/2026 03:39 (R25 REV.04) o arquivo `ACC_NEXT_ACTION.md` do Segundo Cérebro foi sobrescrito sem backup prévio.

**Recuperação exata:** a transcrição da sessão (`3d1fb322…jsonl`, gravação das 13/12 22:08:42, ferramenta Bash, heredoc) preserva o texto integral gravado imediatamente antes da sobrescrita (versão R22 REV.01, 781 caracteres). Foi extraído por script, sem edição, e arquivado em `ACC_NEXT_ACTION_R22_REV01_ORIGINAL_RECUPERADO.md` (cópia também no vault, `06-LOGS-EXECUCAO/arquivo/`). Esse texto SUBSTITUI a ressalva "texto integral não recuperado" para o marco R22 REV.01.

**Preservado sem alteração:** `ACC_NEXT_ACTION_R22_a_R25REV02.md` (reconstrução parcial anterior, mantida como evidência do que foi feito) e as versões históricas `ACC_NEXT_ACTION_ate_R13/R14/R15/R16/R17.md`.

**Lacunas irrecuperáveis registradas:** o `ACC_NEXT_ACTION.md` NÃO foi reescrito entre R23 e R25 REV.02 (o conteúdo R23/R25 REV.02 vivia apenas nos logs de rodada), portanto não há versões intermediárias a recuperar. Nenhuma fonte externa (Git, OneDrive, lixeira do Obsidian, cópias) contém o arquivo: o vault não é repositório Git e não há `.trash`. Versões anteriores a R14 foram arquivadas pelas rodadas R14–R17 (ver arquivos acima).

**Causa e correção:** escrita direta por redirecionamento. Corrigido com `scripts/lib/append-only-archive.mjs` (backup com hash antes de substituir, escrita atômica, verificação) e teste `scripts/test-r25-rev05-historico.mjs`.
