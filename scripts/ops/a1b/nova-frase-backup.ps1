# A1b / P0 - cria a NOVA frase-senha dos backups (chave-cripto-nova.dpapi). NUNCA imprime, passa em argumento, registra ou versiona a frase.
# Nao toca em chave-cripto.dpapi (a atual), nao acessa producao, nao grava em texto. Nao sobrescreve (recusa se a nova ja existir).
# Fluxo (execute voce mesmo, em janela PowerShell normal):
#   powershell -NoProfile -STA -ExecutionPolicy Bypass -File nova-frase-backup.ps1 -Fase Gerar
#   1) gera 48 alfanumericos (CSPRNG) -> grava chave-cripto-nova.dpapi (DPAPI, mesma ACL da atual) -> valida a decifragem;
#   2) copia para a area de transferencia (fora do historico Win+V e da nuvem) por ate -JanelaSegundos;
#   3) voce cola em um COFRE EXTERNO (gerenciador de senhas e/ou papel em local fisico seguro, FORA deste computador);
#   4) digite CONFIRMO apos guardar; a area de transferencia e limpa. Sem CONFIRMO a nova frase continua gravada, mas NAO conta como custodiada.
#   -Fase Abortar  remove chave-cripto-nova.dpapi (so a nova) e limpa a area de transferencia.
param(
  [Parameter(Mandatory = $true)][ValidateSet("Gerar", "Abortar")][string]$Fase,
  [string]$Pasta = (Join-Path $env:USERPROFILE ".acc-backup"),
  [int]$JanelaSegundos = 180,
  [switch]$SemInteracao   # so para testes automatizados (sem area de transferencia nem leitura do teclado)
)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms
if (-not $SemInteracao -and [Threading.Thread]::CurrentThread.ApartmentState -ne "STA") { throw "Execute com 'powershell -STA'." }
$atual = Join-Path $Pasta "chave-cripto.dpapi"; $novo = Join-Path $Pasta "chave-cripto-nova.dpapi"
$ALFA = [char[]]"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
function Limpar-Clipboard { try { [Windows.Forms.Clipboard]::Clear() } catch {}; try { cmd /c "echo off | clip" | Out-Null } catch {} }
function Copiar-Seguro([string]$t) {
  $d = New-Object Windows.Forms.DataObject; $d.SetData([Windows.Forms.DataFormats]::UnicodeText, $t)
  $d.SetData("CanIncludeInClipboardHistory", (New-Object IO.MemoryStream (, [byte[]](0, 0, 0, 0))))
  $d.SetData("CanUploadToCloudClipboard", (New-Object IO.MemoryStream (, [byte[]](0, 0, 0, 0))))
  $d.SetData("ExcludeClipboardContentFromMonitorProcessing", (New-Object IO.MemoryStream (, [byte[]](1, 0, 0, 0))))
  [Windows.Forms.Clipboard]::SetDataObject($d, $true)
}
function Ler-Dpapi([string]$arq) {
  $s = Get-Content -LiteralPath $arq | ConvertTo-SecureString; $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
}
function Nova-Frase {
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { while ($true) { $o = New-Object Text.StringBuilder; $b = New-Object byte[] 1
      while ($o.Length -lt 48) { $rng.GetBytes($b); if ($b[0] -lt 248) { [void]$o.Append($ALFA[$b[0] % 62]) } }
      $s = $o.ToString(); if ($s -cmatch "[A-Z]" -and $s -cmatch "[a-z]" -and $s -cmatch "[0-9]") { return $s } } } finally { $rng.Dispose() }
}
if ($Fase -eq "Abortar") { if (Test-Path -LiteralPath $novo) { Remove-Item -LiteralPath $novo -Force }; if (-not $SemInteracao) { Limpar-Clipboard }; Write-Host "Nova frase removida (a atual nao foi tocada)."; exit 0 }
if (-not (Test-Path -LiteralPath $atual)) { throw "chave-cripto.dpapi (atual) nao encontrada; nada a substituir." }
if (Test-Path -LiteralPath $novo) { throw "chave-cripto-nova.dpapi ja existe; recusado (use -Fase Abortar para descartar)." }
$f = Nova-Frase
try {
  ConvertTo-SecureString $f -AsPlainText -Force | ConvertFrom-SecureString | Set-Content -LiteralPath $novo -Encoding ASCII
  try { Get-Acl -LiteralPath $atual | Set-Acl -LiteralPath $novo } catch { Write-Host "AVISO: nao foi possivel copiar a ACL da atual; confira a permissao da nova." }
  $v = Ler-Dpapi $novo
  if ($v.Length -ne 48 -or $v -cne $f) { Remove-Item -LiteralPath $novo -Force; throw "Validacao da decifragem falhou; temporario removido." }
  if ((Ler-Dpapi $atual) -ceq $v) { Remove-Item -LiteralPath $novo -Force; throw "Nova frase igual a atual (impossivel); removida." }
  if ($SemInteracao) { Write-Host "OK (teste): nova frase gravada e validada (48 caracteres)."; exit 0 }
  Copiar-Seguro $f
  Write-Host "Nova frase gravada e VALIDADA (48 caracteres). Ela esta na area de transferencia por ate $JanelaSegundos s."
  Write-Host "Cole-a agora em um COFRE EXTERNO (gerenciador de senhas e/ou papel em local fisico seguro, fora deste computador). Nao cole em chat, e-mail, arquivo ou terminal."
  $t0 = Get-Date; $r = Read-Host "Digite CONFIRMO depois de guardar (ou ENTER para sair sem confirmar)"
  Limpar-Clipboard
  if ($r -ceq "CONFIRMO") { Write-Host "Custodia declarada por voce em $((Get-Date).ToUniversalTime().ToString('s'))Z. Avise o Claude; a frase nunca foi exibida." }
  else { Write-Host "Sem CONFIRMO: a nova frase continua gravada, mas a custodia NAO esta confirmada. Rode -Fase Abortar para descartar." }
} finally { $f = $null; if (-not $SemInteracao) { Limpar-Clipboard } }
