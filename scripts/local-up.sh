#!/usr/bin/env bash
# تشغيل بيئة التجربة المحلية (مشروع Docker باسم istihqaq-local) من Git Bash أو macOS أو Linux.
# للتجربة المحلية فقط، وليست للإنتاج. الدليل: README.md
#
#   bash scripts/local-up.sh [--port 3000] [--helper-port 4999] [--no-seed] [--open] [--timeout 300]
#
# رموز الخروج: 0 نجاح، 1 Docker غير متاح، 2 مدخلات خاطئة أو منفذ مشغول، 3 فشل البناء/التشغيل،
#              4 المنصة لم تصبح جاهزة، 5 فشل تجهيز البيانات.
# الإيقاف: docker compose -f docker-compose.local.yml --profile seed down --remove-orphans
# إعادة الضبط (تحذف بيانات التجربة فقط): أضف -v إلى أمر الإيقاف.
set -u

PORT=3000
HELPER_PORT=4999
SEED=1
OPEN=0
TIMEOUT=300

while [ $# -gt 0 ]; do
  case "$1" in
    --port) PORT="${2:-}"; shift; [ $# -gt 0 ] && shift ;;
    --helper-port) HELPER_PORT="${2:-}"; shift; [ $# -gt 0 ] && shift ;;
    --no-seed) SEED=0; shift ;;
    --open) OPEN=1; shift ;;
    --timeout) TIMEOUT="${2:-}"; shift; [ $# -gt 0 ] && shift ;;
    -h|--help) sed -n '2,11p' "$0"; exit 0 ;;
    *) echo "  [خطأ] خيار غير معروف: $1"; exit 2 ;;
  esac
done

is_port() { case "$1" in ''|*[!0-9]*) return 1 ;; esac; [ "$1" -ge 1 ] && [ "$1" -le 65535 ]; }
if ! is_port "$PORT" || ! is_port "$HELPER_PORT"; then echo "  [خطأ] رقم المنفذ يجب أن يكون بين 1 و65535."; exit 2; fi
if [ "$PORT" = "$HELPER_PORT" ]; then echo "  [خطأ] منفذ المنصة ومنفذ المساعد يجب أن يختلفا."; exit 2; fi
case "$TIMEOUT" in ''|*[!0-9]*) echo "  [خطأ] المهلة رقم بالثواني."; exit 2 ;; esac

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
COMPOSE_FILE="$ROOT/docker-compose.local.yml"
export LOCAL_APP_PORT="$PORT" LOCAL_HELPER_PORT="$HELPER_PORT"
compose() { docker compose -f "$COMPOSE_FILE" "$@"; }

echo "==> التحقق من Docker"
# أي محرك متوافق يكفي: Docker Engine مع إضافة Compose v2 (Linux)، أو Docker Desktop، أو بديل يوفّر الأمر "docker compose".
if ! command -v docker >/dev/null 2>&1; then echo "  [خطأ] لم أجد الأمر docker. ثبّت Docker Engine مع Compose v2 (أو Docker Desktop) ثم أعد المحاولة."; exit 1; fi
if ! docker info --format '{{.ServerVersion}}' >/dev/null 2>&1; then
  echo "  [خطأ] لا أصل إلى محرك Docker: إما أنه غير مشغّل، أو أن مستخدمك لا يملك صلاحية الوصول إليه."
  echo "         شغّل المحرك (على Linux مثلًا: sudo systemctl start docker، أو افتح Docker Desktop) ثم أعد الأمر."
  exit 1
fi
if ! docker compose version >/dev/null 2>&1; then echo "  [خطأ] الأمر \"docker compose\" (Compose v2) غير متاح. ثبّت إضافة Compose v2 ثم أعد المحاولة."; exit 1; fi
echo "  [تم] Docker يعمل: $(docker compose version --short 2>/dev/null | sed 's/^/Compose /')"

# المنفذ المشغول يُكتشف هنا برسالة واضحة، إلا إن كانت المنصة نفسها تعمل عليه من تشغيل سابق.
port_busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") >/dev/null 2>&1; }
running_id="$(compose ps -q --status running app 2>/dev/null | head -n1)"
if [ -z "$running_id" ]; then
  if port_busy "$PORT"; then echo "  [خطأ] المنفذ $PORT مشغول ببرنامج آخر. اختر غيره: bash scripts/local-up.sh --port 3100"; exit 2; fi
  if port_busy "$HELPER_PORT"; then echo "  [خطأ] المنفذ $HELPER_PORT مشغول ببرنامج آخر. اختر غيره: bash scripts/local-up.sh --helper-port 5099"; exit 2; fi
fi

echo "==> بناء المنصة وتشغيلها (أول مرة قد تستغرق عدة دقائق)"
if ! compose up -d --build; then
  echo "  [خطأ] فشل البناء أو التشغيل. السجلات: docker compose -f docker-compose.local.yml logs --tail 100"
  exit 3
fi

echo "==> انتظار جاهزية المنصة (حتى ${TIMEOUT} ثانية)"
deadline=$(( $(date +%s) + TIMEOUT ))
healthy=0
while [ "$(date +%s)" -lt "$deadline" ]; do
  id="$(compose ps -q app 2>/dev/null | head -n1)"
  if [ -n "$id" ]; then
    health="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$id" 2>/dev/null)"
    status="$(docker inspect -f '{{.State.Status}}' "$id" 2>/dev/null)"
    [ "$health" = "healthy" ] && { healthy=1; break; }
    case "$status" in exited|dead) echo "  [خطأ] توقفت حاوية المنصة ($status)."; break ;; esac
  fi
  sleep 3
done
if [ "$healthy" -ne 1 ]; then
  echo "  [خطأ] لم تصبح المنصة جاهزة. السجلات: docker compose -f docker-compose.local.yml logs app --tail 100"
  exit 4
fi
echo "  [تم] المنصة جاهزة."

if [ "$SEED" -eq 1 ]; then
  echo "==> تجهيز البيانات التجريبية"
  if ! compose --profile seed build seed || ! compose --profile seed run --rm seed; then
    echo "  [خطأ] فشل تجهيز البيانات. أعد المحاولة: docker compose -f docker-compose.local.yml --profile seed run --rm seed"
    exit 5
  fi
fi

lan_ips() {
  { hostname -I 2>/dev/null | tr ' ' '\n'
    for i in en0 en1; do ipconfig getifaddr "$i" 2>/dev/null; done
    ipconfig.exe 2>/dev/null | tr -d '\r' | grep -E 'IPv4' | sed -E 's/.*: *//'
  } | grep -E '^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[0-1])\.)' | sort -u
}

echo ""
echo "  من هذا الجهاز:  المنصة http://localhost:$PORT   المساعد http://localhost:$HELPER_PORT"
ips=""
if [ "${LOCAL_BIND_ADDRESS:-127.0.0.1}" = "0.0.0.0" ]; then ips="$(lan_ips)"; else
  echo "  للتجربة من الهاتف على الشبكة نفسها: أعد التشغيل بـ LOCAL_BIND_ADDRESS=0.0.0.0 (على شبكة منزلية موثوقة فقط)."
fi
if [ -n "$ips" ]; then
  echo "  من الهاتف على Wi-Fi نفسها (اختر عنوان شبكة المنزل؛ تجاهل عناوين WSL/Docker إن ظهرت):"
  for ip in $ips; do echo "    المنصة http://$ip:$PORT   المساعد http://$ip:$HELPER_PORT"; done
fi
echo "  الدليل: README.md"
echo "  English: the app is at http://localhost:$PORT, and the helper at http://localhost:$HELPER_PORT shows every demo sign-in and code."

if [ "$OPEN" -eq 1 ]; then
  url="http://localhost:$HELPER_PORT/"
  (command -v xdg-open >/dev/null && xdg-open "$url") || (command -v open >/dev/null && open "$url") || (command -v cmd.exe >/dev/null && cmd.exe /c start "" "$url") || true
fi
exit 0
