<#
.SYNOPSIS
  تشغيل بيئة التجربة المحلية للمنصة (مشروع Docker باسم istihqaq-local) بأمر واحد.

.DESCRIPTION
  1) يتحقق من أن محرك Docker يعمل ومعه Compose v2 (Docker Desktop أو Docker Engine أو بديل متوافق).
  2) يبني التطبيق ويشغّل: قاعدة MySQL، والمنصة، ومساعد التجربة (بديل الرسائل).
  3) ينتظر حتى تصبح المنصة جاهزة (healthy).
  4) يجهّز البيانات التجريبية: حسابات الموظفين، والمعيار المنشور، وطلبات في مراحل مختلفة.
  5) يطبع روابط الكمبيوتر وروابط الهاتف على شبكة Wi-Fi نفسها.

  للتجربة المحلية فقط. القيم السرية في docker-compose.local.yml تجريبية ومعلنة، ولا تُستخدم في أي خادم حقيقي.
  الدليل الكامل: README.md

.PARAMETER Port
  منفذ المنصة على هذا الجهاز (الافتراضي 3000). استخدمه إن كان 3000 مشغولًا.

.PARAMETER HelperPort
  منفذ مساعد التجربة (الافتراضي 4999).

.PARAMETER NoSeed
  لا يشغّل تجهيز البيانات التجريبية (مفيد عند إعادة التشغيل مع الحفاظ على ما جربته).

.PARAMETER Open
  يفتح صفحة مساعد التجربة في المتصفح بعد الانتهاء.

.PARAMETER TimeoutSeconds
  أقصى مدة لانتظار جاهزية المنصة (الافتراضي 300 ثانية).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\local-up.ps1 -Open

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\local-up.ps1 -Port 3100 -HelperPort 5099

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\local-up.ps1 -NoSeed

.NOTES
  رموز الخروج:
    0  نجح التشغيل
    1  Docker غير مثبت أو غير مشغّل
    2  مدخلات غير صحيحة أو منفذ مشغول
    3  فشل البناء أو التشغيل (docker compose up)
    4  المنصة لم تصبح جاهزة خلال المهلة
    5  فشل تجهيز البيانات التجريبية
#>
[CmdletBinding()]
param(
  [int]$Port = 3000,
  [int]$HelperPort = 4999,
  [switch]$NoSeed,
  [switch]$Open,
  [int]$TimeoutSeconds = 300
)

# الأوامر الخارجية (docker) تكتب تقدمها في stderr؛ نعتمد على رمز الخروج لا على stderr.
$ErrorActionPreference = 'Continue'

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$ComposeFile = Join-Path $ProjectRoot 'docker-compose.local.yml'
$GuidePath = 'README.md'
$FirewallRuleName = 'Istihqaq Local Trial'

function Write-Step([string]$Text) { Write-Host ''; Write-Host "==> $Text" -ForegroundColor Cyan }
function Write-Ok([string]$Text) { Write-Host "  [تم] $Text" -ForegroundColor Green }
function Write-Note([string]$Text) { Write-Host "  $Text" }
function Write-Warn2([string]$Text) { Write-Host "  [تنبيه] $Text" -ForegroundColor Yellow }
function Write-Fail([string]$Text) { Write-Host "  [خطأ] $Text" -ForegroundColor Red }

function Invoke-Compose {
  param([string[]]$Arguments)
  $all = @('compose', '-f', $ComposeFile) + $Arguments
  & docker @all | Out-Host
  return $LASTEXITCODE
}

function Test-PrivateIPv4([string]$Address) {
  if ($Address -match '^10\.') { return $true }
  if ($Address -match '^192\.168\.') { return $true }
  if ($Address -match '^172\.(1[6-9]|2[0-9]|3[0-1])\.') { return $true }
  return $false
}

function Get-LanAddresses {
  # نتجاهل الواجهات الافتراضية (WSL وDocker وHyper-V وVPN) لأن الهاتف لا يصل إليها.
  $skip = 'vEthernet|WSL|Docker|Hyper-V|VirtualBox|VMware|Loopback|Bluetooth|Tailscale|ZeroTier|VPN|TAP-'
  $found = @()
  $usedCmdlet = $false
  try {
    $items = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop
    $usedCmdlet = $true
    foreach ($item in $items) {
      if ($item.InterfaceAlias -match $skip) { continue }
      if ([string]$item.AddressState -ne 'Preferred') { continue }
      if (Test-PrivateIPv4 $item.IPAddress) {
        $found += New-Object PSObject -Property @{ Address = $item.IPAddress; Interface = $item.InterfaceAlias }
      }
    }
  } catch {
    $usedCmdlet = $false
  }
  if (-not $usedCmdlet) {
    try {
      foreach ($addr in [System.Net.Dns]::GetHostAddresses([System.Net.Dns]::GetHostName())) {
        if ($addr.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork) { continue }
        $text = $addr.IPAddressToString
        if (Test-PrivateIPv4 $text) { $found += New-Object PSObject -Property @{ Address = $text; Interface = '' } }
      }
    } catch { }
  }
  return @($found | Sort-Object -Property Address -Unique)
}

function Test-PortBusy([int]$PortNumber) {
  $busy = $false
  try {
    $listening = Get-NetTCPConnection -State Listen -LocalPort $PortNumber -ErrorAction Stop
    if ($listening) { $busy = $true }
  } catch { }
  if (-not $busy) {
    $listener = $null
    try {
      $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Any, $PortNumber)
      $listener.Start()
    } catch {
      $busy = $true
    } finally {
      if ($listener) { try { $listener.Stop() } catch { } }
    }
  }
  return $busy
}

function Get-AppContainerState {
  $id = & docker compose -f $ComposeFile ps -q app 2>$null | Select-Object -First 1
  if (-not $id) { return $null }
  $raw = & docker inspect -f '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}' $id 2>$null
  if (-not $raw) { return $null }
  $parts = ([string]$raw).Trim().Split('|')
  return New-Object PSObject -Property @{ Id = $id; Status = $parts[0]; Health = $(if ($parts.Length -gt 1) { $parts[1] } else { '' }) }
}

function Invoke-Main {
  Write-Host 'بيئة التجربة المحلية — للتجربة على هذا الجهاز وشبكة المنزل فقط، وليست للإنتاج.' -ForegroundColor Cyan

  if ($Port -lt 1 -or $Port -gt 65535 -or $HelperPort -lt 1 -or $HelperPort -gt 65535) {
    Write-Fail 'رقم المنفذ يجب أن يكون بين 1 و65535.'
    return 2
  }
  if ($TimeoutSeconds -lt 30) {
    Write-Fail 'مهلة الانتظار يجب ألا تقل عن 30 ثانية.'
    return 2
  }
  if ($Port -eq $HelperPort) {
    Write-Fail "منفذ المنصة ($Port) ومنفذ المساعد ($HelperPort) يجب أن يختلفا."
    return 2
  }
  if (-not (Test-Path -LiteralPath $ComposeFile)) {
    Write-Fail "لم أجد الملف $ComposeFile. شغّل السكربت من نسخة المشروع الكاملة."
    return 2
  }

  # 1) Docker
  Write-Step 'التحقق من Docker'
  if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Write-Fail 'لم أجد الأمر docker على هذا الجهاز. ثبّت Docker Desktop (أو Docker Engine مع Compose v2) ثم أعد المحاولة.'
    return 1
  }
  & docker info --format '{{.ServerVersion}}' 2>$null | Out-Null
  if ($LASTEXITCODE -ne 0) {
    Write-Fail 'لا أصل إلى محرك Docker: إما أنه غير مشغّل أو أن مستخدمك لا يملك صلاحية الوصول إليه. شغّله (مثل فتح Docker Desktop وانتظار Engine running) ثم أعد هذا الأمر.'
    return 1
  }
  & docker compose version 2>$null | Out-Null
  if ($LASTEXITCODE -ne 0) {
    Write-Fail 'الأمر "docker compose" (Compose v2) غير متاح. ثبّته أو حدّث Docker إلى إصدار حديث.'
    return 1
  }
  Write-Ok 'Docker يعمل.'

  # 2) المنافذ
  $env:LOCAL_APP_PORT = [string]$Port
  $env:LOCAL_HELPER_PORT = [string]$HelperPort
  $current = Get-AppContainerState
  $alreadyRunning = ($null -ne $current) -and ($current.Status -eq 'running')
  if (-not $alreadyRunning) {
    Write-Step 'التحقق من المنافذ'
    $portProblem = $false
    if (Test-PortBusy $Port) {
      Write-Fail "المنفذ $Port مشغول ببرنامج آخر. جرّب: .\scripts\local-up.ps1 -Port 3100"
      $portProblem = $true
    }
    if (Test-PortBusy $HelperPort) {
      Write-Fail "المنفذ $HelperPort مشغول ببرنامج آخر. جرّب: .\scripts\local-up.ps1 -HelperPort 5099"
      $portProblem = $true
    }
    if ($portProblem) { return 2 }
    Write-Ok "المنفذان $Port و$HelperPort متاحان."
  }

  # 3) البناء والتشغيل
  Write-Step 'بناء المنصة وتشغيلها (أول مرة قد تستغرق عدة دقائق)'
  $code = Invoke-Compose @('up', '-d', '--build')
  if ($code -ne 0) {
    Write-Fail "فشل البناء أو التشغيل (رمز $code). راجع الرسائل أعلاه، أو السجلات بالأمر:"
    Write-Note '    docker compose -f docker-compose.local.yml logs --tail 100'
    return 3
  }
  Write-Ok 'الحاويات تعمل.'

  # 4) انتظار الجاهزية
  Write-Step "انتظار جاهزية المنصة (حتى $TimeoutSeconds ثانية)"
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  $healthy = $false
  $lastShown = ''
  while ((Get-Date) -lt $deadline) {
    $state = Get-AppContainerState
    if ($null -ne $state) {
      if ($state.Health -eq 'healthy') { $healthy = $true; break }
      if ($state.Status -eq 'exited' -or $state.Status -eq 'dead') {
        Write-Fail "توقفت حاوية المنصة (الحالة: $($state.Status))."
        break
      }
      $label = "$($state.Status)/$($state.Health)"
      if ($label -ne $lastShown) { Write-Note "الحالة الآن: $label"; $lastShown = $label }
    }
    Start-Sleep -Seconds 3
  }
  if (-not $healthy) {
    Write-Fail 'لم تصبح المنصة جاهزة. اعرض آخر السجلات بالأمر:'
    Write-Note '    docker compose -f docker-compose.local.yml logs app --tail 100'
    Write-Note 'وإن ظهرت أخطاء قاعدة البيانات فجرّب إعادة الضبط: powershell -ExecutionPolicy Bypass -File .\scripts\local-down.ps1 -Reset ثم شغّل هذا الأمر من جديد.'
    return 4
  }
  Write-Ok 'المنصة جاهزة.'

  # 5) البيانات التجريبية
  if ($NoSeed) {
    Write-Step 'تخطي تجهيز البيانات التجريبية (-NoSeed)'
  } else {
    Write-Step 'تجهيز البيانات التجريبية (حسابات الموظفين، والمعيار، والطلبات)'
    if (-not (Test-Path -LiteralPath (Join-Path $ProjectRoot 'scripts/seed-local.ts'))) {
      Write-Fail 'لم أجد scripts/seed-local.ts، فلا يمكن تجهيز البيانات التجريبية.'
      return 5
    }
    $code = Invoke-Compose @('--profile', 'seed', 'build', 'seed')
    if ($code -eq 0) { $code = Invoke-Compose @('--profile', 'seed', 'run', '--rm', 'seed') }
    if ($code -ne 0) {
      Write-Fail "فشل تجهيز البيانات (رمز $code). المنصة تعمل، لكن الحسابات والطلبات التجريبية قد تكون ناقصة."
      Write-Note 'أعد المحاولة بالأمر: docker compose -f docker-compose.local.yml --profile seed run --rm seed'
      return 5
    }
    Write-Ok 'جُهّزت البيانات التجريبية.'
  }

  # 6) فحص سريع للمساعد
  try {
    $helperState = Invoke-RestMethod -Uri "http://localhost:$HelperPort/api/state" -TimeoutSec 5 -ErrorAction Stop
    $staffCount = @($helperState.staff).Count
    if ($staffCount -gt 0) { Write-Ok "مساعد التجربة يعمل، وفيه $staffCount من حسابات الموظفين." }
    else { Write-Warn2 'مساعد التجربة يعمل، لكن لا تظهر فيه حسابات موظفين بعد (هل شُغّل تجهيز البيانات؟).' }
  } catch {
    Write-Warn2 "لم يرد مساعد التجربة على http://localhost:$HelperPort بعد. اعرض سجله: docker compose -f docker-compose.local.yml logs helper"
  }

  # 7) الروابط
  Write-Step 'الروابط'
  Write-Host ''
  Write-Host '  من هذا الكمبيوتر:' -ForegroundColor White
  Write-Host "    المنصة:          http://localhost:$Port" -ForegroundColor Green
  Write-Host "    مساعد التجربة:   http://localhost:$HelperPort   (رموز التحقق وحسابات الموظفين)" -ForegroundColor Green
  Write-Host ''
  $lan = @()
  if ($env:LOCAL_BIND_ADDRESS -eq '0.0.0.0') { $lan = @(Get-LanAddresses) }
  else { Write-Note 'للتجربة من الهاتف على الشبكة نفسها: اضبط $env:LOCAL_BIND_ADDRESS = ''0.0.0.0'' ثم أعد التشغيل (على شبكة منزلية موثوقة فقط).' }
  if ($lan.Count -gt 0) {
    Write-Host '  من الهاتف (على شبكة Wi-Fi نفسها):' -ForegroundColor White
    foreach ($entry in $lan) {
      $suffix = ''
      if ($entry.Interface) { $suffix = "   [$($entry.Interface)]" }
      Write-Host "    المنصة:          http://$($entry.Address):$Port$suffix" -ForegroundColor Green
      Write-Host "    مساعد التجربة:   http://$($entry.Address):$HelperPort" -ForegroundColor Green
    }
    if ($lan.Count -gt 1) { Write-Note 'ظهر أكثر من عنوان: استخدم عنوان واجهة Wi-Fi (أو Ethernet) المتصلة بشبكة المنزل.' }
  } elseif ($env:LOCAL_BIND_ADDRESS -eq '0.0.0.0') {
    Write-Warn2 'لم أجد عنوان شبكة محليًا لهذا الجهاز. تأكد من اتصاله بشبكة Wi-Fi المنزل لتجربة الهاتف.'
  }

  $rule = $null
  try { $rule = Get-NetFirewallRule -DisplayName $FirewallRuleName -ErrorAction Stop } catch { $rule = $null }
  if ($null -eq $rule -and $env:LOCAL_BIND_ADDRESS -eq '0.0.0.0') {
    Write-Note ''
    Write-Note "إن لم تفتح الروابط من الهاتف: اسمح للمنفذين $Port و$HelperPort في جدار حماية Windows (الشبكة الخاصة فقط)."
    Write-Note 'الأمر الجاهز (في PowerShell كمسؤول):'
    Write-Note "New-NetFirewallRule -DisplayName '$FirewallRuleName' -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port,$HelperPort -Profile Private"
  }

  Write-Host ''
  Write-Note 'دخول الموظف: البريد وكلمة المرور ورمز المصادقة الحالي كلها في صفحة مساعد التجربة.'
  Write-Note 'دخول المتقدم: رقم الجوال، ثم رمز التحقق الذي يظهر في صفحة مساعد التجربة.'
  Write-Note 'الإيقاف:      powershell -ExecutionPolicy Bypass -File .\scripts\local-down.ps1'
  Write-Note 'إعادة الضبط:  powershell -ExecutionPolicy Bypass -File .\scripts\local-down.ps1 -Reset'
  Write-Note "الدليل الكامل: $GuidePath"
  Write-Note "English: the app is at http://localhost:$Port, and the helper at http://localhost:$HelperPort shows every demo sign-in and code."

  if ($Open) {
    try { Start-Process "http://localhost:$HelperPort/" } catch { Write-Warn2 'تعذر فتح المتصفح تلقائيًا؛ افتح الرابط يدويًا.' }
  }
  return 0
}

$previousEncoding = $null
try { $previousEncoding = [Console]::OutputEncoding; [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
$exitCode = 1
try {
  $exitCode = Invoke-Main | Select-Object -Last 1
} finally {
  if ($null -ne $previousEncoding) { try { [Console]::OutputEncoding = $previousEncoding } catch { } }
}
exit $exitCode
