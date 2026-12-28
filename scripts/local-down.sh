#!/usr/bin/env bash
# إيقاف بيئة التجربة المحلية (مشروع Docker باسم istihqaq-local) من Linux أو macOS أو Git Bash. نظير scripts/local-down.ps1.
#
#   bash scripts/local-down.sh [--reset [--force]]
#
# بلا خيارات: يوقف حاويات بيئة التجربة ويزيلها، وتبقى بياناتها (قاعدة البيانات والملفات المرفوعة وحسابات المساعد).
# --reset: يحذف أيضًا مجلدات بيانات هذه البيئة وحدها (istihqaq-local_*) بعد تأكيد صريح، و--force يتخطى التأكيد.
# لا يمس أي مشروع Docker آخر على الجهاز.
#
# رموز الخروج: 0 تم، 1 Docker غير متاح، 2 أُلغيت إعادة الضبط أو خيار خاطئ، 3 فشل docker compose down.
set -u

RESET=0
FORCE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --reset) RESET=1; shift ;;
    --force) FORCE=1; shift ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) echo "  [خطأ] خيار غير معروف: $1"; exit 2 ;;
  esac
done

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
COMPOSE_FILE="$ROOT/docker-compose.local.yml"

if ! command -v docker >/dev/null 2>&1 || ! docker info --format '{{.ServerVersion}}' >/dev/null 2>&1; then
  echo "  [خطأ] لا أصل إلى محرك Docker (غير مثبت، أو غير مشغّل، أو بلا صلاحية). شغّله ثم أعد الأمر."
  exit 1
fi

args=(compose -f "$COMPOSE_FILE" --profile seed down --remove-orphans)
if [ "$RESET" -eq 1 ]; then
  if [ "$FORCE" -ne 1 ]; then
    echo "سيُحذف كل ما في بيئة التجربة المحلية: قاعدة البيانات، والملفات المرفوعة، وحسابات المساعد."
    printf "اكتب نعم أو yes للمتابعة: "
    read -r answer
    case "$answer" in نعم|yes|YES|Yes) ;; *) echo "  أُلغيت إعادة الضبط، ولم يُحذف شيء."; exit 2 ;; esac
  fi
  args+=(-v)
fi

echo "==> إيقاف بيئة التجربة المحلية"
if ! docker "${args[@]}"; then echo "  [خطأ] فشل أمر docker compose down."; exit 3; fi
if [ "$RESET" -eq 1 ]; then echo "  [تم] أُوقفت البيئة وحُذفت بياناتها التجريبية."; else echo "  [تم] أُوقفت البيئة، وبياناتها محفوظة للتشغيل التالي."; fi
