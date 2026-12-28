<#
.SYNOPSIS
  إيقاف بيئة التجربة المحلية (مشروع Docker باسم istihqaq-local)، مع خيار حذف بياناتها التجريبية.

.DESCRIPTION
  بلا خيارات: يوقف حاويات بيئة التجربة ويزيلها، وتبقى البيانات (قاعدة البيانات، والملفات المرفوعة،
  وحسابات المساعد) محفوظة، فتعود كما هي عند التشغيل التالي.

  مع -Reset: يحذف أيضًا مجلدات بيانات بيئة التجربة فقط:
    istihqaq-local_mysql_data    قاعدة البيانات التجريبية
    istihqaq-local_app_data      المستندات المرفوعة في التجربة
    istihqaq-local_helper_state  حسابات الموظفين التجريبية التي يعرضها المساعد
  ولا يمس أي مشروع Docker آخر على الجهاز. يطلب تأكيدًا صريحًا إلا مع -Force.

.PARAMETER Reset
  يحذف بيانات بيئة التجربة المحلية للبدء من الصفر (بعد التأكيد).

.PARAMETER Force
  مع -Reset: يتخطى سؤال التأكيد.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\local-down.ps1

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\local-down.ps1 -Reset

.NOTES
  رموز الخروج:
    0  تم
    1  Docker غير مثبت أو غير مشغّل
    2  أُلغيت إعادة الضبط (لم يُحذف شيء)
    3  فشل أمر docker compose down
#>
[CmdletBinding()]
param(
  [switch]$Reset,
  [switch]$Force
)

$ErrorActionPreference = 'Continue'

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$ComposeFile = Join-Path $ProjectRoot 'docker-compose.local.yml'

function Write-Ok([string]$Text) { Write-Host "  [تم] $Text" -ForegroundColor Green }
function Write-Note([string]$Text) { Write-Host "  $Text" }
function Write-Fail([string]$Text) { Write-Host "  [خطأ] $Text" -ForegroundColor Red }

function Invoke-Main {
  if (-not (Test-Path -LiteralPath $ComposeFile)) {
    Write-Fail "لم أجد الملف $ComposeFile."
    return 3
  }
  if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Write-Fail 'لم أجد Docker على هذا الجهاز.'
    return 1
  }
  & docker info --format '{{.ServerVersion}}' 2>$null | Out-Null
  if ($LASTEXITCODE -ne 0) {
    Write-Fail 'لا أصل إلى محرك Docker (غير مشغّل أو بلا صلاحية). شغّله أولًا ثم أعد الأمر.'
    return 1
  }

  $arguments = @('compose', '-f', $ComposeFile, '--profile', 'seed', 'down', '--remove-orphans')

  if ($Reset) {
    Write-Host ''
    Write-Host 'إعادة ضبط بيئة التجربة المحلية' -ForegroundColor Yellow
    Write-Note 'سيُحذف نهائيًا كل ما جربته في بيئة التجربة المحلية (مشروع istihqaq-local) فقط:'
    Write-Note '  - قاعدة البيانات التجريبية: الطلبات والقرارات والمعايير وحسابات الدخول (istihqaq-local_mysql_data)'
    Write-Note '  - المستندات المرفوعة في التجربة (istihqaq-local_app_data)'
    Write-Note '  - حسابات الموظفين التي يعرضها مساعد التجربة (istihqaq-local_helper_state)'
    Write-Note 'لا يمس هذا أي مشروع Docker آخر، ولا ملفات المشروع، ولا أي خادم حقيقي.'
    Write-Note 'بعدها شغّل .\scripts\local-up.ps1 لتبدأ من بيانات تجريبية جديدة.'
    if (-not $Force) {
      $answer = ''
      try { $answer = Read-Host 'للتأكيد اكتب yes (أو نعم)، أو اضغط Enter للإلغاء' } catch { $answer = '' }
      $normalized = ([string]$answer).Trim().ToLowerInvariant()
      if (-not ($normalized -eq 'yes' -or $normalized -eq 'y' -or $normalized -eq 'نعم')) {
        Write-Note 'أُلغيت إعادة الضبط. لم يُحذف شيء، ولم تُوقف البيئة.'
        return 2
      }
    }
    $arguments += '-v'
  }

  & docker @arguments | Out-Host
  $code = $LASTEXITCODE
  if ($code -ne 0) {
    Write-Fail "فشل الإيقاف (رمز $code). راجع الرسائل أعلاه."
    return 3
  }
  if ($Reset) {
    Write-Ok 'أُوقفت بيئة التجربة وحُذفت بياناتها التجريبية.'
  } else {
    Write-Ok 'أُوقفت بيئة التجربة. بياناتك التجريبية محفوظة وتعود عند التشغيل التالي.'
  }
  Write-Note 'ملاحظة: صور Docker المبنية تبقى لتسريع التشغيل التالي. لحذفها: docker image rm istihqaq-local-app istihqaq-local-tools'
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
