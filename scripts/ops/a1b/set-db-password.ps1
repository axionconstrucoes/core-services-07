# A1b - geracao sincronizada da senha PostgreSQL (origem unica para o painel Supabase e para o DPAPI).
# NUNCA imprime, grava em texto, passa em argumento ou registra a senha (nem hash). Nao conecta a nada; nao redefine senha no Supabase.
#
# Fases (cada uma e uma execucao separada; o proprietario entra com a confirmacao humana no meio):
#   -Fase Assistido  (RECOMENDADO) fluxo unico e interativo: gera, copia, espera voce colar, limpa a area de transferencia, pede a confirmacao
#                   "ACEITO" do painel, promove, roda check-prereqs.mjs e conta os 5 minutos de propagacao. Em erro/cancelamento limpa a area
#                   de transferencia; se o painel aceitou e a promocao falhar, o temporario e PRESERVADO.
#   -Fase Gerar     gera 32 alfanumericos (CSPRNG), grava em db-senha.novo.dpapi (DPAPI), valida decifragem, copia para a area de
#                   transferencia (excluida do historico e da nuvem) e a limpa sozinho ao fim da janela.
#   -Fase Copiar    recopia a senha do arquivo temporario (se a janela expirou antes de colar no painel).
#   -Fase Promover  -PainelAceitou  so apos o painel aceitar: guarda o DPAPI anterior, promove o temporario para db-senha.dpapi,
#                   limpa a area de transferencia e registra o horario UTC (para a espera de >= 5 min).
#   -Fase Abortar   descarta o temporario e limpa a area de transferencia (db-senha.dpapi nao e tocado).
# Execute com:  powershell -NoProfile -STA -ExecutionPolicy Bypass -File set-db-password.ps1 -Fase Gerar
param(
  [Parameter(Mandatory = $true)][ValidateSet("Assistido", "Gerar", "Copiar", "Promover", "Abortar")][string]$Fase,
  [string]$Pasta = (Join-Path $env:USERPROFILE ".acc-backup"),
  [int]$JanelaSegundos = 180,
  [switch]$PainelAceitou,
  [int]$EsperaSegundos = 300,
  [switch]$PularCheckPrereqs,            # so para testes
  [switch]$IgnorarVerificacaoHistorico   # so para testes automatizados
)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms
if ([Threading.Thread]::CurrentThread.ApartmentState -ne "STA") { throw "Execute com 'powershell -STA' (a area de transferencia exige STA)." }
$atual = Join-Path $Pasta "db-senha.dpapi"; $novo = Join-Path $Pasta "db-senha.novo.dpapi"; $marca = Join-Path $Pasta ".senha-promovida-utc"
$ALFA = [char[]]"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"

function Limpar-Clipboard { try { [Windows.Forms.Clipboard]::Clear() } catch {} ; try { cmd /c "echo off | clip" | Out-Null } catch {} }
function Copiar-Seguro([string]$texto) {
  $d = New-Object Windows.Forms.DataObject
  $d.SetData([Windows.Forms.DataFormats]::UnicodeText, $texto)
  # formatos documentados: fora do historico (Win+V) e da area de transferencia na nuvem
  $zero = New-Object IO.MemoryStream (, [byte[]](0, 0, 0, 0))
  $d.SetData("CanIncludeInClipboardHistory", $zero); $d.SetData("CanUploadToCloudClipboard", (New-Object IO.MemoryStream (, [byte[]](0, 0, 0, 0))))
  $d.SetData("ExcludeClipboardContentFromMonitorProcessing", (New-Object IO.MemoryStream (, [byte[]](1, 0, 0, 0))))
  [Windows.Forms.Clipboard]::SetDataObject($d, $true)
}
function Ler-Dpapi([string]$arq) {
  $s = Get-Content -LiteralPath $arq | ConvertTo-SecureString
  $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
}
function Nova-Senha {
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  try {
    while ($true) {
      $out = New-Object Text.StringBuilder; $buf = New-Object byte[] 1
      while ($out.Length -lt 32) { $rng.GetBytes($buf); if ($buf[0] -lt 248) { [void]$out.Append($ALFA[$buf[0] % 62]) } }  # 248 = 62*4: sem vies
      $s = $out.ToString()
      if ($s -cmatch "[A-Z]" -and $s -cmatch "[a-z]" -and $s -cmatch "[0-9]") { return $s }
    }
  } finally { $rng.Dispose() }
}
function Historico-Ativo {
  $v = (Get-ItemProperty "HKCU:\Software\Microsoft\Clipboard" -ErrorAction SilentlyContinue).EnableClipboardHistory
  return ($v -eq 1)
}
function Validar-Temp {
  if (-not (Test-Path -LiteralPath $novo)) { throw "db-senha.novo.dpapi nao existe." }
  $p = Ler-Dpapi $novo
  if ($p.Length -ne 32 -or $p -cnotmatch "^[A-Za-z0-9]{32}$") { throw "Arquivo temporario invalido (comprimento/formato)." }
  return $p
}

function Promover-Temp {
  $p = Validar-Temp; $p = $null
  $stamp = (Get-Date).ToUniversalTime().ToString("yyyyMMddTHHmmssZ")
  try {
    if (Test-Path -LiteralPath $atual) { Copy-Item -LiteralPath $atual -Destination (Join-Path $Pasta "db-senha.anterior-$stamp.dpapi") -ErrorAction Stop }
    if (Test-Path -LiteralPath $atual) { Set-Acl -LiteralPath $novo -AclObject (Get-Acl -LiteralPath $atual) }
    Move-Item -LiteralPath $novo -Destination $atual -Force -ErrorAction Stop
  } catch {
    Limpar-Clipboard
    throw "A PROMOCAO FALHOU, mas o painel ja aceitou a nova senha. O temporario db-senha.novo.dpapi foi PRESERVADO (nao o apague). Corrija a causa e rode -Fase Promover -PainelAceitou. Causa: $($_.Exception.Message)"
  }
  Limpar-Clipboard
  (Get-Date).ToUniversalTime().ToString("o") | Set-Content -LiteralPath $marca -Encoding ASCII
  return $stamp
}

switch ($Fase) {
  "Assistido" {
    if (-not (Test-Path -LiteralPath $Pasta)) { throw "Pasta inexistente: $Pasta" }
    if (Test-Path -LiteralPath $novo) { throw "Ja existe db-senha.novo.dpapi (use -Fase Copiar/Promover para reaproveitar ou -Fase Abortar para descartar)." }
    if ((Historico-Ativo) -and -not $IgnorarVerificacaoHistorico) { throw "O historico da area de transferencia do Windows esta ATIVO. Desative em Configuracoes > Sistema > Area de Transferencia (Historico e Sincronizacao entre dispositivos) e rode de novo." }
    "1) Abra o painel Supabase > Database > Settings > Reset database password (campo de senha a vista; NAO salve ainda)."
    [void](Read-Host "Pronto? ENTER para gerar a senha e copia-la")
    $pw = Nova-Senha
    try {
      $pw | ConvertTo-SecureString -AsPlainText -Force | ConvertFrom-SecureString | Set-Content -LiteralPath $novo -Encoding ASCII
      if (Test-Path -LiteralPath $atual) { Set-Acl -LiteralPath $novo -AclObject (Get-Acl -LiteralPath $atual) }
      $leitura = Ler-Dpapi $novo
      if ($leitura -cne $pw -or $leitura.Length -ne 32) { Remove-Item -LiteralPath $novo -Force; throw "Falha na validacao local da gravacao/decifragem; temporario removido." }
      $leitura = $null
      "2) Gravada e validada em db-senha.novo.dpapi (32 caracteres). Copiada para a area de transferencia: COLE no painel (Ctrl+V) e salve."
      Copiar-Seguro $pw; $pw = $null
      [void](Read-Host "Depois de COLAR no painel, pressione ENTER (a area de transferencia sera limpa agora)")
    } finally { $pw = $null; Limpar-Clipboard }
    "Area de transferencia limpa."
    $r = (Read-Host "O painel ACEITOU a nova senha? Digite ACEITO, CANCELAR ou ENTER para decidir depois").Trim().ToUpper()
    if ($r -eq "CANCELAR") { Remove-Item -LiteralPath $novo -Force; "Cancelado: temporario descartado; db-senha.dpapi inalterado."; return }
    if ($r -ne "ACEITO") { "Pendente: temporario PRESERVADO. Quando o painel aceitar: -Fase Promover -PainelAceitou (ou -Fase Copiar para recopiar)."; return }
    $stamp = Promover-Temp
    "3) Promovido. Anterior preservado: db-senha.anterior-$stamp.dpapi (nao reverte a senha no Supabase)."
    if (-not $PularCheckPrereqs) {
      $node = Get-Command node -ErrorAction SilentlyContinue
      if ($node) { "4) check-prereqs.mjs:"; & $node.Source (Join-Path $PSScriptRoot "check-prereqs.mjs") } else { "4) node nao encontrado no PATH: rode node scripts\ops\a1b\check-prereqs.mjs." }
    }
    $ate = (Get-Date).ToUniversalTime().AddSeconds($EsperaSegundos)
    "5) Propagacao ao Session Pooler: aguarde ate $($ate.ToString('HH:mm:ss')) UTC ($EsperaSegundos s)."
    Start-Sleep -Seconds $EsperaSegundos
    "6) Espera concluida. PROXIMA AUTORIZACAO (a conceder ao Claude): UMA tentativa de SELECT 1 com TLS verify-full. Nao rode mais nada contra o banco."
  }
  "Gerar" {
    if (-not (Test-Path -LiteralPath $Pasta)) { throw "Pasta inexistente: $Pasta" }
    if (Test-Path -LiteralPath $novo) { throw "Ja existe db-senha.novo.dpapi (use -Fase Copiar para reaproveitar ou -Fase Abortar para descartar)." }
    if ((Historico-Ativo) -and -not $IgnorarVerificacaoHistorico) {
      throw "O historico da area de transferencia do Windows esta ATIVO. Desative em Configuracoes > Sistema > Area de Transferencia (Historico e Sincronizacao entre dispositivos = Desativado) e rode de novo."
    }
    $pw = Nova-Senha
    $pw | ConvertTo-SecureString -AsPlainText -Force | ConvertFrom-SecureString | Set-Content -LiteralPath $novo -Encoding ASCII
    if (Test-Path -LiteralPath $atual) { Set-Acl -LiteralPath $novo -AclObject (Get-Acl -LiteralPath $atual) }   # mesmas protecoes de acesso
    $leitura = Ler-Dpapi $novo
    if ($leitura -cne $pw -or $leitura.Length -ne 32) { Remove-Item -LiteralPath $novo -Force; throw "Falha na validacao local da gravacao/decifragem; temporario removido." }
    try { Copiar-Seguro $pw } catch { Limpar-Clipboard; throw }
    $pw = $null; $leitura = $null
    "OK: senha de 32 caracteres gerada, gravada em db-senha.novo.dpapi (validada) e copiada para a area de transferencia."
    "COLE-A AGORA no painel Supabase (Database > Settings > Reset database password). A area de transferencia sera limpa em $JanelaSegundos s."
    try { Start-Sleep -Seconds $JanelaSegundos } finally { Limpar-Clipboard }
    "Area de transferencia limpa. Se o painel ainda nao aceitou: -Fase Copiar. Se aceitou: -Fase Promover -PainelAceitou."
  }
  "Copiar" {
    if ((Historico-Ativo) -and -not $IgnorarVerificacaoHistorico) { throw "Historico da area de transferencia ATIVO; desative antes." }
    $pw = Validar-Temp; Copiar-Seguro $pw; $pw = $null
    "Copiada. Limpeza automatica em $JanelaSegundos s."
    try { Start-Sleep -Seconds $JanelaSegundos } finally { Limpar-Clipboard }; "Area de transferencia limpa."
  }
  "Promover" {
    if (-not $PainelAceitou) { throw "Confirmacao humana ausente: passe -PainelAceitou SOMENTE depois que o painel Supabase aceitou a redefinicao." }
    $stamp = Promover-Temp
    "OK: db-senha.dpapi promovido (anterior preservado como db-senha.anterior-$stamp.dpapi). Area de transferencia limpa."
    "Proximo: node scripts/ops/a1b/check-prereqs.mjs; aguardar >= 5 min; pedir autorizacao para UM select 1."
  }
  "Abortar" {
    if (Test-Path -LiteralPath $novo) { Remove-Item -LiteralPath $novo -Force }
    Limpar-Clipboard
    "Temporario descartado e area de transferencia limpa. db-senha.dpapi nao foi alterado."
  }
}
